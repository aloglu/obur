# Troubleshooting

Start with the log: `docker compose logs obur` (Compose), or the container's **Logs** on Unraid and
TrueNAS. obur's own lines start with `obur:`.

**"set PUBLIC_ORIGIN …" or "set OBUR_BACKUP_PASSPHRASE …", then it stops.** One of the two required
settings is missing. Add it and start again.

**"OBUR_BACKUP_PASSPHRASE is still the example value", then it stops.** The passphrase is the
placeholder from `.env.example` or the install guide, which anyone could read. Choose your own long
phrase, save it in your password manager and start again. If an earlier version already made backups
with the placeholder, those backups can't be read with the new phrase: move the old backup folder
(`/data/backups`) aside and empty the off-site location, and obur starts fresh copies.

**"/data is not a mounted folder, so obur does not start".** The data folder isn't mapped, so
everything would be lost with the container, or a new, empty installation would start beside your
real one. Map your data folder or volume to `/data` (check the path for typos) and start again. Only
for a throwaway test, `OBUR_ALLOW_UNMOUNTED_DATA=1` starts it anyway, with a warning.

**"line … of data/secrets/obur.env is not a setting" or "data/secrets/obur.env has no …", then it
stops.** The secrets file in the data folder was changed or damaged. obur reads only lines like
`NAME=value` there. Put your copy of the file back (see [Restoring](../restore.md)), or correct that
line, and start again. Do not delete the file: people's own AI keys and devices' reminders need it.

**"waiting: the database folder is empty but backups exist".** obur found backups but no database,
so it waits for a restore instead of starting empty and losing your history: see
[Restoring](../restore.md). If you really want a new, empty database, move the backups aside and set
`OBUR_ALLOW_NEW_DATABASE=1` for that start.

**"waiting: the database folder is empty and the off-site copy has backups"**, or **"… the off-site
store can't be reached to look for backups"**. The same, for backups kept only off site: restore
them with `--repo=2` (see [Restoring](../restore.md)), or check the `OBUR_OFFSITE_*` values when the
store can't be reached (obur looks again every minute).

**The passkey prompt never appears, or says the site is not allowed.** The address in the browser
must be exactly `PUBLIC_ORIGIN`, over https. Passkeys created on another address don't work here.

**"Speak can't be reached right now" or "Label reading isn't available right now".** The add-on
isn't running or isn't on obur's private network: `docker compose ps` should list `obur-speech` and
`obur-labels`. Without them, set `SPEECH_URL=` and `LABELS_URL=` (empty) and the buttons disappear.

**"denied" when downloading on Unraid.** Unraid may hold old credentials for GitHub's registry: run
`docker logout ghcr.io` in its terminal and try again.

**Server → Backups shows a failed backup.** The log shows why (`obur-backup:` lines). A full disk is
the usual cause. A failed nightly backup is tried again after an hour, up to three times;
`docker exec obur obur backup now` tries again at once.

**An update failed.** obur stops and the log says which step failed. The database change runs as one
step, so a failure leaves the database as it was. Go back to the previous version
([Updating](updating.md)) and report the log lines.

**"The last update could not upgrade the database" in Server → Backups.** An update brought a new
PostgreSQL, and the database could not be converted. Nothing was changed, and obur works as before.
The log says why (`obur-upgrade:` lines). "Not enough free space" is the usual cause: make room in
the data folder and restart obur, which then tries again. For any other reason, report the log
lines.

**"waiting: the database here was upgraded to PostgreSQL …".** This obur is older than the one that
converted the database. Nothing was changed. Start the newer version again, or see
[Going back to an older version](updating.md#going-back-to-an-older-version).

**"The off-site store can't be reached" in Server → Backups.** The storage holding the off-site copy
has not answered for over an hour (an outage there, changed credentials, or no internet on the
server). Backups on the server itself carry on as usual. Changes made meanwhile wait in
`/data/offsite-queue` and are sent by themselves when the store answers again; nothing needs doing
unless the credentials changed. If the wait outgrows 1 GB (`OBUR_OFFSITE_QUEUE_MAX_MB`), it is
dropped and Server says the off-site copy misses some changes: the next nightly backup that reaches
the store makes it complete again, or run `docker exec obur obur backup now`.

**"the off-site repository could not be set up … is or was the repo encrypted?".** The off-site
location already holds backups made with a different passphrase, usually another installation's (an
earlier server, or a test). Local backups continue. Either give this installation its own folder in
the bucket with `OBUR_OFFSITE_PATH` (for example `/obur-2`), or, if those old backups are no longer
needed, delete them from the bucket, then run `docker exec obur obur backup now`.
