# Updating obur

An update replaces the program, never your data. Before changing the database, obur takes a backup
by itself, and if the database change fails, nothing is changed and the error is in the log. Do not
update while a restore is not finished.

## Knowing when there is a new version

obur can tell you: as an admin, turn on **More → Server → Updates → Check for new versions**. It
then asks GitHub once a day which versions are published (nothing about you or the other members is
sent) and shows "Version … is available" there, and "Update available" on More. It is off until you
turn it on, and obur never updates itself. You can also watch the repository's releases on GitHub.

## Docker Compose (VPS, Unraid's Compose Manager)

If `.env` sets `OBUR_VERSION`, change it to the new version first, or `pull` fetches the same
version again. (Test releases, such as `1.0.0-beta.8`, always need it: they are never `latest`.)

Then, in the folder with `compose.yaml`:

```bash
docker compose pull
docker compose up -d
```

`docker image prune` afterwards removes the old downloads.

Keep `obur-speech` and `obur-labels` at the same version as obur: `compose.yaml` uses `OBUR_VERSION`
for all three, so `pull` updates them together. An add-on of a different version may not understand
the app.

## Unraid (obur only)

The Docker tab shows **update ready** next to obur: click it.

## TrueNAS

Use the app's **Update**, or **Edit** and **Save** it again.

## Staying on a version

Every release is also published under its number, e.g. `ghcr.io/aloglu/obur:1.0.0`. Set
`OBUR_VERSION=1.0.0` in `.env` (Compose) or change the repository's tag (Unraid, TrueNAS) to stay on
it.

## When an update brings a new PostgreSQL

About once a year, an update also moves the database to a new PostgreSQL version. obur does this by
itself at its first start after the update. You do nothing, but the app stays closed until it is
done: usually less than a minute, longer with a large database.

obur takes a backup, converts a copy of the database, compares every table with the original, and
makes a new full backup. Only then does it open with the converted copy.

- **It needs free space** in the data folder for one more copy of the database (at least 300 MB
  more).
- **If anything fails,** or the server loses power, the database is still as it was. After a
  failure, obur opens with it and works as before. Server → Backups tells an admin, the log says
  why, and obur tries again when it starts next.
- **The database from before** stays in the data folder for a week, as `postgres/before-…`. After
  that, obur deletes it, once a restore check of the new backups has passed.
- **Older backups still work.** obur restores them, and converts them when the restore is finished.

## Going back to an older version

Run the older version's image. If the newer version did not change the database, the older one
starts as usual.

If the newer version changed the database, the older one does not open. Its log says "this obur is
older than its database", and it changes nothing. Then do one of these:

- **Start the newer version again.** Nothing is lost.
- **Restore the backup obur took before the update,** with the older version running. Changes made
  after the update are lost. `docker exec obur obur backup info` lists the backups; the one before
  the update is the last one taken before you updated. Then follow [Restoring](../restore.md) with
  `--set=<its label> --type=immediate --target-action=promote`.

After an update that brought a new PostgreSQL, the older version cannot open the database either.
Its log says "the database here was upgraded to PostgreSQL …" or, before 1.0.0-rc.15, "the database
folder is empty but backups exist". The same two choices apply. With the second one, always give
`--set=<its label>`: the newest backup is from the new PostgreSQL, which the older version cannot
read. If you later update again, obur keeps what you wrote with the older version, and moves the
database you left to `postgres/unused-…` in the data folder. Delete it when you are sure.
