#!/bin/bash
# Checks that obur's own unprivileged users cannot become root in the container through the data folder (2026-12-26):
# the web app and the worker cannot replace anything in it, whoever owns the folder on the server and also when
# everyone may write there; the secrets file is read, never run; and root follows no link that the database's user
# made. Usage: deploy/obur/privilege-test.sh <image>
set -euo pipefail
image=${1:?usage: privilege-test.sh <image>}
name=obur-privilege-$$
data=$(mktemp -d)
cleanup() {
	docker rm -f "$name" >/dev/null 2>&1 || true
	docker run --rm -v "$data:/d" --entrypoint bash "$image" -c "rm -rf /d/*; chmod 700 /d; chown $(id -u) /d" >/dev/null 2>&1 || true
	rm -rf "$data"
}
trap cleanup EXIT
fail() {
	echo "privilege test failed: $*" >&2
	docker logs "$name" 2>&1 | grep -v '^Applied' | tail -20 >&2
	exit 1
}
as() { docker exec -u "$1" "$name" bash -c "$2" >/dev/null 2>&1; }
root() { docker exec "$name" bash -c "$1"; }
start() {
	docker rm -f "$name" >/dev/null 2>&1 || true
	docker run -d --name "$name" -v "$data:/data" -e PUBLIC_ORIGIN=http://localhost:3190 \
		-e OBUR_BACKUP_PASSPHRASE=privilege-test-passphrase "$image" >/dev/null
	ready 1
}
ready() {
	for _ in $(seq 90); do
		[[ $(docker logs "$name" 2>&1 | grep -c 'ready on port 3000') -ge $1 ]] && return 0
		sleep 1
	done
	fail "not ready"
}
id_of() { docker run --rm --entrypoint id "$image" -u "$1"; }

# Numbers that a person or a NAS's own user could have would give that owner's folder to a program of obur.
for user in node obur-worker obur-ops; do
	number=$(id_of "$user")
	((number > 10000 && number < 60000)) || fail "$user has the user number $number, which a person on the server can have"
done

for owner in 1000 99 568 "$(id_of node)" "$(id_of obur-worker)" "$(id_of postgres)"; do
	docker run --rm -v "$data:/d" --entrypoint bash "$image" -c "chown $owner:$owner /d && chmod 777 /d"
	start
	for user in node obur-worker obur-ops postgres; do
		for folder in secrets status postgres backups; do
			[[ $user == postgres && $folder != secrets ]] && continue
			as "$user" "mv /data/$folder /data/taken" && fail "$user could replace /data/$folder (the data folder belongs to $owner)"
		done
	done
	[[ $(root 'stat -c %U:%a /data/secrets') == root:700 ]] || fail "the secrets folder is $(root 'stat -c %U:%a /data/secrets')"
done

# The secrets file is text: a command in it is refused, and does not run.
root 'cp -p /data/secrets/obur.env /tmp/secrets && echo "touch /tmp/ran" >>/data/secrets/obur.env'
out=$(docker exec "$name" obur backup info 2>&1) && fail "a command in the secrets file was accepted"
[[ $out == *'secrets/obur.env'* ]] || fail "a command in the secrets file: $out"
root 'test ! -e /tmp/ran' || fail "a command in the secrets file ran"
# The same settings written by a careful person, with quotes and a comment, still work.
root "sed -E \"s/^(OBUR_SECRETS_KEY)=(.*)/# a comment\n\n\1='\2'/\" /tmp/secrets >/data/secrets/obur.env"
docker exec "$name" obur backup info >/dev/null 2>&1 || fail "quotes and a comment in the secrets file were refused"
root 'cat /tmp/secrets >/data/secrets/obur.env'

# Links left by the database's user where root works: root must not follow them. A restore that fails at once writes the
# restore's state, sets up the database folder, and is then cancelled.
root 'echo untouched >/etc/obur-proof && chmod 600 /etc/obur-proof && mkdir -p /etc/obur-folder'
for link in status/restore.json.new status/restore-check-due status/restore-check-due.new; do
	as postgres "rm -f /data/$link && ln -s /etc/obur-proof /data/$link" || fail "the test could not make its link"
done
docker exec "$name" obur restore start --set=does-not-exist >/dev/null 2>&1 && fail "a restore of no backup worked"
docker exec "$name" obur restore cancel >/dev/null 2>&1 || fail "the restore could not be cancelled"
ready 2
[[ $(root 'cat /etc/obur-proof; stat -c %U:%a /etc/obur-proof') == $'untouched\nroot:600' ]] ||
	fail "root changed a file through a link: $(root 'ls -l /etc/obur-proof; cat /etc/obur-proof')"
# A database folder that is really a link to a folder of root's, and no backups, so that obur makes a new database there.
major=$(root 'echo $PG_MAJOR')
docker stop -t 60 "$name" >/dev/null
docker run --rm -v "$data:/data" --entrypoint bash "$image" -c "mv /data/postgres/$major /data/postgres/kept && ln -s /data/secrets /data/postgres/$major && mv /data/backups/backup /data/backups/kept"
docker start "$name" >/dev/null
sleep 5
[[ $(docker run --rm -v "$data:/data" --entrypoint stat "$image" -c %U:%a /data/secrets) == root:700 ]] ||
	fail "root gave the secrets folder to the database's user through a link"
# A state naming another folder as the database from before is refused, so nothing of root's is moved.
docker rm -f "$name" >/dev/null
docker run --rm -v "$data:/data" --entrypoint bash "$image" -c "rm /data/postgres/$major && mv /data/backups/kept /data/backups/backup && mv /data/postgres/kept /data/postgres/$major &&
	echo '{\"step\": \"restoring\", \"aside\": \"/data/secrets\"}' >/data/status/restore.json && chown postgres:postgres /data/status/restore.json"
docker run -d --name "$name" -v "$data:/data" -e PUBLIC_ORIGIN=http://localhost:3190 \
	-e OBUR_BACKUP_PASSPHRASE=privilege-test-passphrase "$image" >/dev/null
sleep 5
out=$(docker exec "$name" obur restore cancel 2>&1) && fail "cancel accepted a state that names /data/secrets"
root 'test -f /data/secrets/obur.env && ls -d /data/postgres/*/docker' >/dev/null || fail "a forged state moved or removed a folder"
echo "privilege test passed"
