#!/bin/bash
# Checks that the backups still serve the live database after a restore that was not kept (2026-12-24 audit): a
# cancelled restore leaves nothing of its history in either repository, what is written after the cancel is in the
# next restore, a restore to a moment the backups never reach can be cancelled or started again, and obur checks the
# backups by itself after a cancel and a finish.
#
# The restored database gets a new timeline, which later restores would follow once it is archived, so each part
# compares the timelines in the repositories before and after. A folder stands in for the off-site store.
# Usage: deploy/obur/restore-again-test.sh <image>
set -euo pipefail
image=${1:?usage: restore-again-test.sh <image>}
name=obur-restore-again-$$
data=$(mktemp -d)
cleanup() {
	docker rm -f "$name" >/dev/null 2>&1 || true
	docker run --rm -v "$data:/d" --entrypoint bash "$image" -c 'rm -rf /d/*' >/dev/null 2>&1 || true
	rm -rf "$data"
}
trap cleanup EXIT
logs() { docker logs "$name" 2>&1 || true; }
fail() {
	echo "restore again test failed: $*" >&2
	docker exec "$name" cat /data/status/backup.json >&2 || true
	logs | grep -v '^Applied' | tail -40 >&2
	exit 1
}
sql() { docker exec "$name" gosu postgres psql -X -q -t -A -v ON_ERROR_STOP=1 -h /var/run/postgresql -U obur_admin -d obur -c "$1"; }
status() { docker exec "$name" jq -c "$1" /data/status/backup.json; }
step() { docker exec "$name" bash -c 'jq -r .step /data/status/restore.json 2>/dev/null || echo none'; }
page() {
	docker exec "$name" node -e "fetch('http://127.0.0.1:3000/login').then((r) => console.log(r.status), () => console.log('none'))" 2>/dev/null || echo none
}
wait_page() {
	local want=$1 got=''
	for _ in $(seq 150); do
		got=$(page)
		[[ $got == "$want" ]] && return 0
		sleep 1
	done
	fail "$2 (the sign-in page answered $got, not $want)"
}
restore() { docker exec "$name" obur restore "$@" 2>&1; }
add() { sql "insert into users (id, display_name, role) values (gen_random_uuid(), '$1', 'member')" >/dev/null; }
has() { [[ $(sql "select count(*) from users where display_name = '$1'") == 1 ]]; }
# Closes the WAL file and waits until PostgreSQL has archived it.
archived() {
	local segment
	sql "select pg_create_restore_point('test')" >/dev/null
	segment=$(sql 'select pg_walfile_name(pg_switch_wal())')
	for _ in $(seq 60); do
		[[ $(sql "select coalesce(last_archived_wal, '') >= '$segment' from pg_stat_archiver") == t ]] && return 0
		sleep 1
	done
	fail "WAL file $segment was not archived"
}
# The timelines each repository knows, besides the first.
timelines() { docker exec "$name" bash -c 'cd /data && find backups offsite -type f -name "0*.history*" | sort'; }
# The restored database has ended its replay and tried to archive.
restored_and_writing() {
	wait_page 503 "not saying 'being restored' $1"
	for _ in $(seq 120); do
		[[ $(sql 'select pg_is_in_recovery()' 2>/dev/null) == f ]] && break
		sleep 1
	done
	sql "select pg_create_restore_point('test')" >/dev/null
	sql 'select pg_switch_wal()' >/dev/null
	for _ in $(seq 60); do
		[[ $(sql 'select archived_count + failed_count > 1 from pg_stat_archiver') == t ]] && return 0
		sleep 1
	done
	fail "the restored database never tried to archive $1"
}
# The scheduler's own check after a finish or a cancel ($1: the time before it), of both repositories.
checked_by_itself() {
	for _ in $(seq 90); do
		[[ $(status "[.lastRestoreCheck, .lastOffsiteRestoreCheck] | map(.ok and .at >= \"$1\") | all") == true ]] && return 0
		sleep 1
	done
	fail "no passed restore check by itself $2"
}
restore_check() {
	local out
	out=$(docker exec "$name" obur backup restore-check 2>&1) || fail "restore check $1: $out"
	[[ $(status '[.lastRestoreCheck.ok, .lastOffsiteRestoreCheck.ok]') == '[true,true]' ]] || fail "restore check results $1"
}

mkdir "$data/offsite"
chmod 777 "$data/offsite"
docker run -d --name "$name" --restart unless-stopped -v "$data:/data" -e PUBLIC_ORIGIN=http://localhost:3195 \
	-e OBUR_BACKUP_PASSPHRASE=restore-again-passphrase -e OBUR_OFFSITE_TYPE=posix -e OBUR_OFFSITE_PATH=/data/offsite \
	-e OBUR_OFFSITE_RETRY_SECONDS=3 -e OBUR_SCHEDULER_SECONDS=5 "$image" >/dev/null
wait_page 200 "not ready at first"
for _ in $(seq 60); do
	[[ $(status '.lastBackup.repos' 2>/dev/null) == '{"1":true,"2":true}' ]] && break
	sleep 1
done
[[ $(status '.lastBackup.repos') == '{"1":true,"2":true}' ]] || fail "no first backup in both repositories"

echo "a cancelled restore leaves nothing in the backups, and what is written afterwards is restored"
add before-cancel
archived
before=$(timelines)
out=$(restore start) || fail "start: $out"
restored_and_writing "before the cancel"
# The closed page speaks the person's language (it was always English until 2026-12-25).
[[ $(docker exec "$name" node -e "fetch('http://127.0.0.1:3000/', { headers: { cookie: 'obur_lang=tr' } }).then((r) => r.text()).then(console.log)") == *'<html lang="tr">'*'geri yükleniyor'* ]] ||
	fail "the 'being restored' page is not in Turkish for someone who uses Turkish"
has before-cancel || fail "the restored database misses a row archived before the restore"
since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
out=$(restore cancel) || fail "cancel: $out"
wait_page 200 "not open after the cancel"
checked_by_itself "$since" "after a cancel"
docker exec "$name" test ! -f /data/status/restore-check-due || sleep 6
docker exec "$name" test ! -f /data/status/restore-check-due || fail "the check after a cancel is still marked as due"
[[ $(timelines) == "$before" ]] || fail "the cancelled restore left its history in the backups: $(timelines)"
add after-cancel
archived
restore_check "after a cancel"
out=$(docker exec "$name" obur backup now 2>&1) || fail "backup after the cancel: $out"
add after-backup
archived

echo "a moment the backups never reach: obur waits, and the restore can be started again or cancelled"
moment=$(date -u -d '+1 day' '+%Y-%m-%d %H:%M:%S+00')
for next in cancel start; do
	restore start --type=time "--target=$moment" --target-action=promote >/dev/null || true
	for _ in $(seq 90); do
		[[ $(step 2>/dev/null) == restoring && $(logs | tail -3) == *"waiting: a restore stopped at 'restoring'"* ]] && break
		sleep 1
	done
	[[ $(logs | tail -3) == *"waiting: a restore stopped at 'restoring'"* ]] || fail "obur does not wait after an unreachable moment"
	[[ $(logs) == *"the restored database can't run"* ]] || fail "obur does not say why it waits"
	out=$(restore finish --none) && fail "finish ran on a restore that could not start"
	[[ $out == *'did not complete'* ]] || fail "finish after an unreachable moment: $out"
	if [[ $next == cancel ]]; then
		out=$(restore cancel) || fail "cancel after an unreachable moment: $out"
		wait_page 200 "not open after an unreachable moment was cancelled"
		has after-backup || fail "the database from before is not back after an unreachable moment"
	fi
done
[[ $(timelines) == "$before" ]] || fail "an unreachable moment left its history in the backups: $(timelines)"

echo "the latest restore after both, finished: everything is there and the new history is backed up"
out=$(restore start) || fail "the last start: $out"
restored_and_writing "before the finish"
since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
out=$(restore finish --none) || fail "finish: $out"
wait_page 200 "not open after the finish"
for row in before-cancel after-cancel after-backup; do
	has "$row" || fail "the finished restore misses the row '$row'"
done
[[ $(timelines) != "$before" ]] || fail "the finished restore's history is not in the backups"
checked_by_itself "$since" "after a finish"
add after-finish
archived
restore_check "after a finish"

echo "restore again test passed"
