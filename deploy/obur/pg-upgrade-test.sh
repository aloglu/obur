#!/bin/bash
# Checks the PostgreSQL major upgrade (scripts/pg-upgrade.ts) from a published image with an older PostgreSQL to one
# with a newer PostgreSQL. The older image makes one installation with records and backups (local and an off-site
# folder); every case below then works on its own copy of it, several at a time:
#
#   whole       the upgrade itself, the backups after it, the old database's removal after a week, then a backup from
#               before the upgrade restored with the new image: cancelled, and finished (upgraded again)
#   away        the off-site store does not answer during the upgrade, and comes back later
#   rollback    back to the older image and a restore there, then the new image again: the later records win
#   full        too little disk space
#   cut-<step>  the container killed at that step, as in a power cut, then started again
#   fail-<step> a failure at that step: obur opens with the older PostgreSQL, keeps new records, and the next start
#               upgrades them too
#
# Usage: deploy/obur/pg-upgrade-test.sh <older image> <new image> [case ...]
set -euo pipefail
old=${1:?usage: pg-upgrade-test.sh <older image> <new image> [case ...]}
new=${2:?usage: pg-upgrade-test.sh <older image> <new image> [case ...]}
shift 2
major() { docker image inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$1" | sed -n 's/^PG_MAJOR=//p'; }
from=$(major "$old") to=$(major "$new")
((from < to)) || {
	echo "nothing to test: $old has PostgreSQL $from and $new has PostgreSQL $to" >&2
	exit 1
}
run=obur-pgup-$$
base=$(mktemp -d)
cleanup() {
	docker ps -aq --filter "name=$run" | xargs -r docker rm -f >/dev/null 2>&1 || true
	docker volume rm "$run-full" >/dev/null 2>&1 || true
	docker run --rm -v "$base:/d" --entrypoint bash "$new" -c 'rm -rf /d/*' >/dev/null 2>&1 || true
	rm -rf "$base"
}
trap cleanup EXIT

# In each case: $name is its container and $dir its folder.
name=$run-template dir=$base/template
logs() { docker logs "$name" 2>&1 || true; }
fail() {
	echo "PostgreSQL upgrade test failed (${name#"$run-"}): $*" >&2
	logs | grep -v '^Applied' | tail -60 >&2
	exit 1
}
sql() { docker exec "$name" gosu postgres psql -X -q -t -A -v ON_ERROR_STOP=1 -h /var/run/postgresql -U obur_admin -d obur -c "$1"; }
status() { docker exec "$name" jq -c "$1" /data/status/backup.json; }
start() {
	local image=$1
	shift
	docker rm -f "$name" >/dev/null 2>&1 || true
	docker run -d --name "$name" -v "$dir/data:/data" -v "$dir/offsite:/offsite" \
		-e PUBLIC_ORIGIN=http://localhost:3194 -e OBUR_BACKUP_PASSPHRASE=pg-upgrade-test \
		-e OBUR_OFFSITE_TYPE=posix -e OBUR_OFFSITE_PATH=/offsite -e OBUR_OFFSITE_RETRY_SECONDS=3 \
		-e OBUR_SCHEDULER_SECONDS=3 -e OBUR_BACKUP_HOUR=0 "$@" "$image" >/dev/null
}
stop() { docker stop -t 120 "$name" >/dev/null; }
until_true() { # <seconds> <what failed> <command ...>
	local end=$((SECONDS + $1)) what=$2
	shift 2
	until "$@"; do
		((SECONDS < end)) || fail "$what"
		sleep 1
	done
}
said() { [[ $(logs) == *"$1"* ]]; }
opened() { [[ $(logs | grep -c 'ready on port 3000') -ge $1 ]]; }
page_is() {
	[[ $(docker exec "$name" node -e "fetch('http://127.0.0.1:3000/login').then((r) => console.log(r.status), () => console.log('none'))" 2>/dev/null) == "$1" ]]
}
open_again() { # <times opened in this container's log>
	until_true 240 "not open" opened "$1"
	until_true 60 "no sign-in page" page_is 200
}
version() { sql "select current_setting('server_version_num')::int / 10000"; }
# Every record written below, as one value.
records() {
	sql "select md5(string_agg(x, '|' order by x)) from (
		select 'u:' || id || ':' || display_name || ':' || role from users where display_name not like 'later%'
		union all select 'w:' || id || ':' || local_date || ':' || kg from weight_entries
		union all select 'a:' || id || ':' || local_date || ':' || ml from water_entries
		union all select 'f:' || id || ':' || owner_id || ':' || name from foods where origin <> 'curated') t(x)"
}
add_later() { sql "insert into users (id, display_name, role) values (gen_random_uuid(), 'later $1', 'member')" >/dev/null; }
has_later() { [[ $(sql "select count(*) from users where display_name = 'later $1'") == 1 ]]; }
folders() { docker exec "$name" bash -c 'cd /data/postgres && ls -d */docker before-* unused-* upgrade 2>/dev/null | sed "s/-[0-9]*-[0-9]*\$//" | sort | tr "\n" " "' || true; }
# The PostgreSQL version of a repository's newest backup: the one a plain restore would bring back.
newest_is() { # <repository> <major>
	[[ $(docker exec "$name" bash -c '. /usr/local/lib/obur/env.sh && obur_env && gosu postgres pgbackrest info --output=json' 2>/dev/null |
		jq -r --argjson r "$1" '.[0] | . as $s | [.backup[] | select(.database["repo-key"] == $r)] | last
			| .database.id as $id | $s.db[] | select(.id == $id and .["repo-key"] == $r) | .version') == "$2" ]]
}
# Open on the new version, with every record, one live database and the older one kept, and backups that restore.
upgraded() {
	[[ $(version) == "$to" ]] || fail "it runs on PostgreSQL $(version)"
	[[ $(records) == "$(<"$base/records")" ]] || fail "the records changed"
	[[ $(folders) == "$to/docker before-$to " ]] || fail "the database folders are: $(folders)"
	[[ $(status '.databaseUpgrade.ok') == true ]] || fail "the status does not say it was upgraded"
	said 'tidying up after it failed' && fail "the upgrade did not end cleanly"
	until_true 60 "the newest local backup is not from PostgreSQL $to" newest_is 1 "$to"
}
backups_restore() {
	local out
	out=$(docker exec "$name" obur backup restore-check 2>&1) || fail "restore check: $out"
	[[ $(status '[.lastRestoreCheck.ok, .lastOffsiteRestoreCheck.ok]') == '[true,true]' ]] || fail "restore check: $out"
}

case_whole() {
	local out label before
	start "$new"
	open_again 1
	upgraded
	newest_is 2 "$to" || fail "the off-site copy has no backup from PostgreSQL $to"
	[[ $(sql "select indisvalid from pg_index where indexrelid = 'foods_search_key_trgm'::regclass" 2>/dev/null || echo t) == t ]] ||
		fail "the search index is not valid"
	backups_restore
	add_later whole

	# Kept while it is younger than a week, removed after it.
	until_true 60 "the new backups were not checked" docker exec "$name" bash -c '[[ ! -f /data/status/restore-check-due ]]'
	docker exec "$name" bash -c "cd /data/postgres && mv before-$to-* before-$to-$(date -d '6 days ago' +%Y%m%d-%H%M%S)"
	sleep 8
	[[ $(folders) == *"before-$to"* ]] || fail "the older database was removed before a week"
	docker exec "$name" bash -c "cd /data/postgres && mv before-$to-* before-$to-$(date -d '8 days ago' +%Y%m%d-%H%M%S)"
	until_true 30 "the older database was not removed after a week" said 'a week has passed'
	[[ $(folders) == "$to/docker " ]] || fail "after a week the folders are: $(folders)"

	# A backup from before the upgrade, with this image: interrupted and cancelled, cancelled, then finished.
	label=$(<"$base/label")
	out=$(docker exec -e OBUR_TEST_INTERRUPT=start-restored-unrecorded "$name" obur restore start --set="$label" \
		--type=immediate --target-action=promote 2>&1) && fail "the restore did not stop"
	[[ $out == *"stopped at start-restored-unrecorded"* ]] || fail "the restore did not stop as asked: $out"
	out=$(docker exec "$name" obur restore cancel 2>&1) || fail "cancel of an interrupted restore: $out"
	open_again 2
	[[ $(version) == "$to" ]] && has_later whole || fail "an interrupted restore of an older backup lost the database"
	before=$(docker exec "$name" bash -c 'cat /data/backups/backup/obur/backup.info | sha256sum')
	out=$(docker exec "$name" obur restore start --set="$label" --type=immediate --target-action=promote 2>&1) ||
		fail "restore start: $out"
	[[ $out == *"from PostgreSQL $from"* ]] || fail "restore start does not name the version: $out"
	until_true 90 "not saying 'being restored'" page_is 503
	[[ $(version) == "$from" ]] || fail "the restored database runs on PostgreSQL $(version)"
	out=$(docker exec "$name" obur restore cancel 2>&1) || fail "restore cancel: $out"
	open_again 3
	[[ $(version) == "$to" ]] && has_later whole || fail "the database from before the restore is not back"
	[[ $(docker exec "$name" bash -c 'cat /data/backups/backup/obur/backup.info | sha256sum') == "$before" ]] ||
		fail "a cancelled restore changed the backups"
	out=$(docker exec "$name" obur restore start --set="$label" --type=immediate --target-action=promote 2>&1) ||
		fail "second restore start: $out"
	until_true 90 "not saying 'being restored' again" page_is 503
	out=$(docker exec "$name" obur restore finish --none 2>&1) || fail "restore finish: $out"
	open_again 4
	has_later whole && fail "the restored database is not the live one"
	upgraded
	backups_restore
	stop
}

case_away() {
	docker run --rm -v "$dir/offsite:/offsite" --entrypoint chmod "$new" 000 /offsite
	start "$new"
	open_again 1
	upgraded
	add_later away
	sql 'select pg_switch_wal()' >/dev/null
	until_true 60 "nothing waits for the off-site store" docker exec "$name" bash -c 'ls /data/offsite-queue/*.gz >/dev/null 2>&1'
	docker exec "$name" chmod 700 /offsite
	docker exec "$name" obur backup now >/dev/null 2>&1 || fail "no backup after the store came back"
	newest_is 2 "$to" || fail "the off-site copy has no backup from PostgreSQL $to"
	until_true 60 "the waiting changes were not sent" docker exec "$name" bash -c '! ls /data/offsite-queue/*.gz >/dev/null 2>&1'
	backups_restore
	stop
}

case_rollback() {
	local out
	start "$new"
	open_again 1
	upgraded
	add_later abandoned
	stop
	start "$old"
	# Its message depends on its age: before 1.0.0-rc.15 it only finds no database of its own.
	until_true 60 "the older obur does not wait for a restore" said 'waiting: the database'
	out=$(docker exec "$name" obur restore start --set="$(<"$base/label")" --type=immediate --target-action=promote 2>&1) ||
		fail "restore with the older obur: $out"
	until_true 90 "not saying 'being restored'" page_is 503
	out=$(docker exec "$name" obur restore finish --none 2>&1) || fail "restore finish with the older obur: $out"
	open_again 1
	[[ $(records) == "$(<"$base/records")" ]] || fail "the older obur did not restore the records"
	add_later kept
	stop
	start "$new"
	open_again 1
	[[ $(version) == "$to" ]] || fail "not upgraded again"
	has_later kept || fail "the records written with the older obur are gone"
	has_later abandoned && fail "the abandoned database is the live one"
	# An obur that knows about upgrades moved the abandoned database aside itself (postgres-before-restore-…).
	[[ $(folders) =~ ^"$to/docker before-$to before-$to "("unused-$to ")?$ ]] || fail "the database folders are: $(folders)"
	docker exec "$name" bash -c 'compgen -G "/data/postgres/unused-*/PG_VERSION" || compgen -G "/data/postgres-before-restore-*/PG_VERSION"' >/dev/null ||
		fail "the abandoned database was not kept"
	backups_restore
	stop
}

case_full() {
	docker volume create --driver local --opt type=tmpfs --opt device=tmpfs --opt o=size=350m "$run-full" >/dev/null
	docker rm -f "$name" >/dev/null 2>&1 || true
	# The installation is copied into the small disk by the container that then runs obur on it.
	docker run -d --name "$name" -v "$dir/data:/from:ro" -v "$run-full:/data" -e PUBLIC_ORIGIN=http://localhost:3194 \
		-e OBUR_BACKUP_PASSPHRASE=pg-upgrade-test --entrypoint bash "$new" \
		-c 'cp -a /from/. /data/ && exec /usr/bin/tini -- obur start' >/dev/null
	open_again 1
	said 'not enough free space' || fail "it did not say why"
	[[ $(version) == "$from" && $(records) == "$(<"$base/records")" ]] || fail "not open as before"
	[[ $(folders) == "$from/docker " ]] || fail "the database folders are: $(folders)"
	[[ $(status '.databaseUpgrade.ok') == false ]] || fail "the status does not say the upgrade failed"
	docker rm -f "$name" >/dev/null
}

case_cut() {
	start "$new" -e OBUR_TEST_INTERRUPT="$1"
	until_true 120 "did not stop at $1" said "(test) stopped at $1"
	docker kill "$name" >/dev/null
	start "$new"
	open_again 1
	upgraded
	backups_restore
	stop
}

case_fail() {
	start "$new" -e OBUR_TEST_FAIL="$1"
	open_again 1
	said "(test) failed at $1" || fail "did not fail at $1"
	[[ $(version) == "$from" && $(records) == "$(<"$base/records")" ]] || fail "not open as before"
	[[ $(folders) == "$from/docker " ]] || fail "the database folders are: $(folders)"
	[[ $(status '.databaseUpgrade.ok') == false ]] || fail "the status does not say the upgrade failed"
	add_later "$1"
	# A plain restore must bring back the live database, not the abandoned conversion.
	until_true 60 "the newest local backup is not from PostgreSQL $from" newest_is 1 "$from"
	backups_restore
	stop
	start "$new"
	open_again 1
	upgraded
	has_later "$1" || fail "a record written after the failure is gone"
	backups_restore
	stop
}

echo "an installation of $old (PostgreSQL $from)"
mkdir -p "$dir/data" "$dir/offsite"
docker run --rm -v "$dir/offsite:/offsite" --entrypoint chown "$old" postgres:postgres /offsite
start "$old"
open_again 1
user=11111111-1111-4111-8111-111111111111
sql "insert into users (id, display_name, role) values ('$user', 'Ada', 'admin');
insert into weight_entries (id, user_id, local_date, zone, kg)
	select gen_random_uuid(), '$user', date '2026-01-01' + n, 'Europe/London', 80 + n / 100.0 from generate_series(1, 300) n;
insert into water_entries (id, user_id, local_date, zone, ml)
	select gen_random_uuid(), '$user', date '2026-01-01' + n, 'Europe/London', 250 from generate_series(1, 300) n;
insert into foods (id, owner_id, name, search_key, basis, origin)
	select gen_random_uuid(), '$user', 'Soup ' || n, 'soup ' || n, '100g', 'manual' from generate_series(1, 300) n;" >/dev/null
records >"$base/records"
until_true 90 "no first backup in both repositories" eval '[[ $(status .lastBackup.repos 2>/dev/null) == "{\"1\":true,\"2\":true}" ]]'
docker exec "$name" obur backup now >/dev/null 2>&1 || fail "backup with the older obur"
docker exec "$name" obur backup info | grep -oE '(full|diff|incr) backup: [0-9A-Z_-]+' | tail -1 | awk '{print $3}' >"$base/label"
stop

cases=("$@")
if ((${#cases[@]} == 0)); then
	cases=(whole away rollback full)
	for step in backed-up copied converted checked new-backed-up; do cases+=("cut-$step" "fail-$step"); done
	cases+=(cut-switched)
fi
at_once=${PG_UPGRADE_TEST_AT_ONCE:-4} failed=0
for item in "${cases[@]}"; do
	while (($(jobs -rp | wc -l) >= at_once)); do wait -n || failed=1; done
	(
		trap - EXIT
		name=$run-$item dir=$base/$item
		docker run --rm -v "$base:/b" --entrypoint cp "$new" -a /b/template "/b/$item"
		case $item in
		cut-*) case_cut "${item#cut-}" ;;
		fail-*) case_fail "${item#fail-}" ;;
		*) "case_$item" ;;
		esac
		docker rm -f "$name" >/dev/null 2>&1 || true
		echo "passed: $item (${SECONDS} s since the start)"
	) &
done
while (($(jobs -rp | wc -l) > 0)); do wait -n || failed=1; done
wait || failed=1
((failed == 0)) || exit 1
echo "PostgreSQL upgrade test passed ($old, PostgreSQL $from → $new, PostgreSQL $to; ${#cases[@]} cases)"
