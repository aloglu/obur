# Restore rehearsals

What has been proved about restoring obur, and when. The guide for people who run a server is [`restore.md`](restore.md).

Restores before 2026-11-07 ran on the earlier layout (separate database, web and worker containers) with the same
backup tooling.

| Date | Where | What was proved |
| --- | --- | --- |
| 2026-10-29 | Desktop, a scratch stack with test data | Latest restore after the data folder was destroyed: changes made after the last backup came back; the app stayed closed (503) until `finish`; sessions revoked. A point-in-time restore before an earlier restore needed `--target-timeline=current` (now documented). A restore to the end of a backup brought back an account deleted later, with its entry; `finish` deleted it again and recorded it. The database refused to start empty while backups existed. The restore check passed afterwards. |
| 2026-10-29 | Owner's Unraid, real data | Weekly restore check (backup plus archived WAL into a throwaway copy): recovered past its target, all tables read. A full restore of the live stack has not been rehearsed there. |
| 2026-11-07 | Owner's Unraid, real data (pre-release check) | Restore check from the local repository and from the off-site R2 copy: each restored the latest backup plus archived WAL into a throwaway copy, replayed past the position taken at the start (local B/A606AD30 → B/A7000028; R2 B/A7000E10 → B/A8000028) and read all 47 tables, 20,017 rows. A full restore of the live stack (start and finish) has still only been rehearsed on the desktop. |
| 2026-11-07 | Owner's Unraid, real data (pre-release rehearsal, run by the owner) | Full live-stack restore to the latest moment: a backup at 20:11, then a marker (one glass of water) and a wait past the archive timeout; the live data folder moved aside, `obur-restore start` from the local repository, then the database replayed archived WAL B4–B8 past the backup and switched to timeline 2. The app said "obur is being restored from a backup" until `finish`; after it everyone signed in again with their passkey, the marker was there, and fresh full backups of the new history were taken to both repositories (20:31 local, 20:32 R2). The restore check passed. |
| 2026-12-24 | A new, empty copy of obur in its own folder on the owner's server, real data (rc.13 data, unreleased code after rc.13) | Full restore from the off-site R2 copy alone (`--repo=2`), with a key that could only read. The empty copy refused to start a new database. The restored database ended 57 seconds before `restore start`; it was open again 2 minutes 43 seconds after it (21 seconds to fetch the backup, about 95 to replay the archived changes, the rest `finish`). Every table was read, `pg_amcheck` found no damage, deleted accounts stayed deleted, everyone was signed out, and the restore check of its new local backup passed. The network was cut before `finish`, so nothing could reach the real backups or anyone's phone. Not covered: signing in with a passkey (another address) and bringing back `data/secrets`. |
| 2026-12-26 | A copy of the local backups in its own folder on the owner's server (a VPS, ext4), real data, no network, no off-site settings; rc.14, then the unreleased image on PostgreSQL 19.0 | PostgreSQL major upgrade 18.7 → 19.0. rc.14 restored the latest state (15 seconds); the new image then converted it, closed for about 14 seconds. 49 tables the same row by row; a separate checksum of the 38 app tables (13,783 rows) also the same. `pg_amcheck` found no damage, the restore check of the new backups passed. Then a backup made on 18 the night before was restored with the new image and converted at `finish`: 17 seconds in all, restore check passed. Found and fixed: a marker left by `restore finish` made the upgrade report a failure in tidying up that was none. Not covered: the off-site store, signing in with a passkey, use by people, a real power cut. |

## Versions before 1.0.0

Left out of the guide, because only test releases are affected:

- **Up to 1.0.0-rc.13**, a restored database was archived before `finish`. After a cancel there, a later restore could miss
  what was written after the cancel, or fail. If a restore was cancelled with one of them and a restore check fails since,
  the backups still hold everything: add `--target-timeline=current` to the next restore, and its `finish` puts the
  backups right.
- **Deleted-accounts lists copied before 2026-11-17** may mark some entries `:shared`; `finish` still takes them as they are.
- **Before 1.0.0-rc.6**, an older version opened on a newer database, which could fail or write wrong data.
- **Up to 1.0.0-rc.8**, `obur-speech` read another recording format: it and `obur` must be from the same side of that release.
