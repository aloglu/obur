# Restoring obur from a backup

For the person who runs the server. A restore replaces the database with one from the backups.

**Nothing is deleted when you start.** obur moves the current database aside, and
`obur restore cancel` brings it back until you begin the last step. Take your time.

| What happened                                                           | Go to                                                                           |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| The database is damaged, or you want to undo a bad change               | [Restore on the same server](#restore-on-the-same-server)                       |
| The server or its disk is lost, or you move without the old data folder | [Restore on a new server](#restore-on-a-new-server)                             |
| A restore failed, stopped or waits                                      | [When a restore does not go as planned](#when-a-restore-does-not-go-as-planned) |
| Nothing yet                                                             | [Prepare now](#prepare-now)                                                     |

The commands run on the server. `obur` is the container's name; use yours if it differs. In the
container's own console (Unraid, TrueNAS), leave out `docker exec obur`.

## Prepare now

Keep these four things somewhere off the server, such as a password manager:

1. **The backup passphrase** (`OBUR_BACKUP_PASSPHRASE`). Without it, nobody can read any backup.
2. **The off-site settings** (`OBUR_OFFSITE_*`), if you have an off-site copy. You need them if the
   whole server is lost.
3. **The deleted-accounts list.** In obur, open Server → Backups → Deleted accounts and choose
   **Copy list**. Copy it again each time an account is deleted; More → Server says "Copy the
   deleted accounts" until you do. The list holds account codes and dates, never names or diary
   content. A restore can bring a deleted account back, and this list deletes it again.
4. **The secrets file**, `secrets/obur.env` in obur's data folder (only root can read it). It is not
   in the backups, on purpose. It keeps people's own AI keys and their reminders working on a new
   server. Without it everything else still comes back: people add their AI keys again, and turn
   reminders on again in Settings → Reminders. One copy is enough, unless you change those keys.

## Restore on the same server

### 1. Choose the moment

| To go back to                                             | Add to `obur restore start`                                             |
| --------------------------------------------------------- | ----------------------------------------------------------------------- |
| The latest state (normally at most five minutes are lost) | nothing                                                                 |
| A moment before a bad change                              | `--type=time "--target=2026-10-29 21:00:00+03" --target-action=promote` |
| The end of one backup                                     | `--set=<label> --type=immediate --target-action=promote`                |

`docker exec obur obur backup info` lists the backups and their labels. In a time, `+03` is the time
zone: three hours ahead of UTC.

A backup from before an update that brought a new PostgreSQL works too: obur converts it when you
finish the restore.

Two more options, when you need them:

- `--repo=2` restores from the off-site copy.
- `--target-timeline=current` is needed to go back to a moment before an earlier restore. Without
  it, the restore can stop with "requested timeline … is not a child of this server's history".

### 2. Start the restore

```bash
docker exec obur obur restore start
```

obur stops, moves the current database to `postgres-before-restore-<date>` in the data folder,
restores, and starts again. Everyone now sees "obur is being restored from a backup". If a restore
check is running, the restore first waits for it, usually for a few minutes.

It stays closed until the next step. "archive command failed" lines in the log are normal until
then.

### 3. Finish the restore

Give it every entry from your deleted-accounts list, with a space between them:

```bash
docker exec obur obur restore finish 2b7c…e1@2026-10-20 9f41…0a@2026-10-27
```

If the list is empty, use `--none`:

```bash
docker exec obur obur restore finish --none
```

Use the copy you made after the latest deletion: an account that is missing from the list can come
back.

**After this step begins, you cannot cancel.** obur signs everyone out, cancels open invites and
recovery links, deletes the listed accounts again, makes a full backup and opens.

### 4. Check, and tell people

- obur checks the new backups by itself within about ten minutes. Server → Backups shows the result.
  To check at once: `docker exec obur obur backup restore-check`.
- Everyone signs in again with their passkey.
- Entries made after the restored moment are gone, and must be logged again.
- **After going back to an older moment**, passkeys removed since then and old recovery codes work
  again. Ask everyone to open Settings → Security, remove any passkey they had removed before, and
  choose **Create new codes**. This matters most after a lost or stolen phone.

### 5. Clean up

When you are satisfied, delete the `postgres-before-restore-<date>` folder from the data folder.

## Restore on a new server

1. Follow the [install guide](install/README.md) for the new server, but **do not start obur yet**.
   Use the same `PUBLIC_ORIGIN`, `WEBAUTHN_RP_ID`, `OBUR_BACKUP_PASSPHRASE` and `TZ` as before. With
   another address, nobody's passkey works. With an earlier time zone, new backups fail until the
   clock passes the old ones.
2. Give obur the backups:
   - **From the old server's disk:** put the old backups folder where the new one goes
     (`OBUR_BACKUP_DIR`, or `backups` in the data folder).
   - **From the off-site copy:** set the same `OBUR_OFFSITE_*` values as before, and leave the
     backups folder empty.
3. If you have the secrets file, put it at `secrets/obur.env` in the data folder. The folder needs
   mode `700` and the file `600`, both owned by root.
4. Start obur. It finds the backups and waits: the log says "the database folder is empty but
   backups exist", or "… the off-site copy has backups". If it says that the off-site store can't be
   reached, check the `OBUR_OFFSITE_*` values; obur tries again every minute.
5. Continue with [Restore on the same server](#restore-on-the-same-server). From the off-site copy,
   the command is `docker exec obur obur restore start --repo=2`.

## When a restore does not go as planned

You can go back at any time before `finish` begins:

```bash
docker exec obur obur restore cancel
```

The database from before is then back. If there was none, obur waits for a restore again. A
cancelled restore leaves nothing in the backups.

| What you see                                      | What to do                                                                                                          |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `restore start` failed, and obur stays stopped    | Correct the cause that it printed, then run the same command again. Or cancel.                                      |
| "the restored database can't run"                 | Usually the backups never reach the moment you chose. Run `restore start` again with another moment. Or cancel.     |
| "waiting: a restore stopped at …"                 | The command was interrupted. Nothing is lost. Run the same command again. If that was `start`, you can also cancel. |
| `finish` was interrupted                          | Run `finish` again with the same list. Cancel is no longer possible.                                                |
| `finish` says the off-site store can't be reached | obur opens anyway, after the local backup. The off-site copy follows with the next nightly backup.                  |

## Start with an empty database on purpose

obur does not start empty while backups exist, so that a missing folder is never mistaken for a new
installation. To really start again from nothing, move the old backups aside and set
`OBUR_ALLOW_NEW_DATABASE=1` for that one start.

## Rehearse a restore

A rehearsal on a separate copy shows that you have everything you need. Three rules protect the real
obur:

1. **Give the copy an off-site key that can only read** (Cloudflare R2: "Object Read only"), and
   check that a write is refused. `finish` makes a new backup and removes expired ones; with the
   real key, it would do that to your real backups.
2. **Disconnect the copy before `finish`**, so that it sends nobody a reminder. After
   `restore start`, wait until the log says "archive recovery complete", then run
   `docker network disconnect bridge <container>`. With Docker Compose, the network has another
   name: `docker network ls` shows it.
3. **Give the copy its own data folder.** Never point it at the real one.
