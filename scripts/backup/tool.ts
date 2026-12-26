// Backups for the obur database with pgBackRest (docs/design.md, "Data safety, backups and restore"). The container
// runs it as `obur-backup`, as the postgres user.
//
// Repository 1 is local and always present; repository 2 is the optional off-site copy (S3-compatible, e.g. Cloudflare
// R2), configured through PGBACKREST_REPO2_* variables. Both are encrypted. WAL is archived continuously by PostgreSQL's
// archive_command (archive.ts). Results are written to the status file so the admin page can show them, including a
// plain warning when there is no off-site copy.
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { archivePush, archiveStatus, clearGap, queueStatus, sendWaiting } from './archive.ts';
import { afterBackup, backupDue, type BackupType, checkDue, scheduledType } from './plan.ts';
import { claimLocalRepository, offsiteBackups, prepareRepositories } from './repositories.ts';
import { afterRestoreCheck, restoreCheck } from './restore-check.ts';
import {
	CHECK_DUE,
	databaseReady,
	LOCAL_FULL_NEEDED,
	log,
	OFFSITE_FULL_NEEDED,
	OFFSITE_RETRY_SECONDS,
	offsiteConfigured,
	pgbackrest,
	readStatus,
	reason,
	restoring,
	run,
	settings,
	sleep,
	TICK_SECONDS,
	touch,
	updateStatus,
	utc
} from './system.ts';

const USAGE = `usage: obur-backup <command>
  run                   a backup now (full on the weekly full day or when none exists, otherwise differential)
  pre-upgrade           a quick incremental backup before an upgrade, to the local repository only
  full                  a full backup now (after a restore, which starts a new history)
  full-local            a full backup, for the end of a restore, which must not wait for the off-site store: when that
                        one is away, it gets its full backup with the next nightly backup
  info                  list backups
  offsite-backups       whether the off-site copy holds backups: yes, no or unreachable
  restore-check         archive the current position, restore backup + WAL into a throwaway cluster, and verify it
                        reached that position and every table reads
  scheduler             the nightly backup and weekly restore check (started by the container)
  send-waiting          try to send the WAL that waits for the off-site store
  upgrade-result <from> <to> ok|failed
                        record how a PostgreSQL major upgrade went (scripts/pg-upgrade.ts)
  wait-restore-check    wait while a restore check runs (before a restore stops the database)
  restore <args>        pgBackRest's restore, once no restore check runs; none starts until it ends
  archive-push <file>   archive one WAL file (PostgreSQL's archive_command, through pgbackrest-obur, since pgBackRest
                        requires its name in the command)`;

type Repo = '1' | '2';
interface BackupOptions {
	/** Only these repositories; the others keep their result from the backup before. */
	only?: Repo[];
	/** Never waits for the off-site store (the backup before an upgrade). */
	local?: boolean;
	/** The scheduler's own, which it tries again when it fails. */
	scheduled?: boolean;
	/** The scheduler's nightly backup itself, not its retry. */
	nightly?: boolean;
}

/**
 * A backup to every repository. Succeeds when every repository it tried took the backup: an earlier failure of one it did
 * not try never fails it (2026-11-22 audit, A02: a recorded off-site failure kept a finished restore closed). Each
 * repository's own last result is kept in `copies`, for the admin page.
 */
async function backup(type: BackupType, options: BackupOptions = {}): Promise<boolean> {
	const { local = false, nightly = false } = options;
	const repos: Repo[] = local ? ['1'] : (options.only ?? (offsiteConfigured ? ['1', '2'] : ['1']));
	const before = readStatus().lastBackup;
	// An off-site copy that is not tried keeps its earlier result, and a failed nightly backup's retry stays due
	// (2026-11-25 audit: this replaced both, so a failed off-site copy left the admin warning until the next night).
	const keeps = !!options.only || (local && offsiteConfigured);
	const earlier = keeps ? (before?.repos ?? {}) : {};
	const scheduled = local ? keeps && before?.scheduled === true : !!options.scheduled;
	const at = utc();
	if (!(await prepareRepositories())) {
		log('the local backup repository could not be set up; no backup was taken');
		const failed = {
			at,
			type: 'none',
			tried: { '1': false },
			earlier: {},
			scheduled,
			nightly
		} as const;
		await updateStatus((status) => afterBackup(status, failed));
		return false;
	}
	const tried: Record<string, boolean> = {};
	for (const repo of repos) {
		tried[repo] = await backupTo(repo, type, local);
		if (!tried[repo]) log(`backup to repository ${repo} failed`);
	}
	await updateStatus((status) =>
		afterBackup(status, { at, type, tried, earlier, scheduled, nightly })
	);
	await archiveStatus();
	await queueStatus();
	return Object.values(tried).every(Boolean);
}

async function backupTo(repo: Repo, type: BackupType, local: boolean): Promise<boolean> {
	// The off-site backup needs its WAL to arrive there, so what waits is sent first; if it cannot be, the store is away
	// and the backup would only time out.
	if (repo === '2' && !(await sendWaiting())) {
		log('the off-site store cannot be reached; WAL is waiting for it');
		return false;
	}
	const fullNeeded = repo === '2' ? OFFSITE_FULL_NEEDED : LOCAL_FULL_NEEDED;
	const now = existsSync(fullNeeded) ? 'full' : type;
	const args = [`--repo=${repo}`, `--type=${now}`, 'backup'];
	if (!(await pgbackrest(local ? 'local' : 'all', args)).ok) return false;
	// A finished off-site backup is complete in itself, whatever was lost before it.
	if (repo === '2') clearGap();
	if (now === 'full') rmSync(fullNeeded, { force: true });
	return true;
}

/** The end of a restore: the off-site copy may wait, the local one may not. */
async function fullLocal(): Promise<boolean> {
	await claimLocalRepository();
	if (!(await backup('full', { only: ['1'] }))) return false;
	if (offsiteConfigured && !(await backup('full', { only: ['2'] }))) {
		touch(OFFSITE_FULL_NEEDED);
		log(
			'the off-site copy could not be backed up now; it gets a full backup with the next nightly backup'
		);
	}
	return true;
}

async function upgradeResult(from: number, to: number, ok: boolean) {
	await updateStatus((status) => ({ ...status, databaseUpgrade: { at: utc(), from, to, ok } }));
	// `obur restore finish` may have made it already, as root, and then this user cannot touch it (rehearsal, 2026-12-26).
	if (ok && !existsSync(CHECK_DUE)) touch(CHECK_DUE);
}

/** One of the scheduler's tasks: a failure is logged, and the others go on. */
async function attempt(task: () => Promise<unknown>) {
	try {
		await task();
	} catch (error) {
		log(reason(error));
	}
}

/** Runs beside the scheduler's other work: a backup or a check can take long. */
async function sendForEver() {
	for (;;) {
		await attempt(sendWaiting);
		await attempt(queueStatus);
		await sleep(OFFSITE_RETRY_SECONDS);
	}
}

async function scheduler() {
	await databaseReady();
	// Not while a restore can still be cancelled: a restored older PostgreSQL would move the repository to its version.
	while (!restoring() && !(await prepareRepositories())) {
		log('waiting to create the backup stanza');
		await sleep(60);
	}
	if (offsiteConfigured) void sendForEver();
	log(
		`scheduler started (backups after ${settings.backupHour}:00, restore check on weekday ${settings.checkDay} and after a restore)`
	);
	const retries = { count: 0 };
	for (;;) {
		// A restored database waits for `obur restore finish`, which backs it up itself once sessions are cleared.
		if (!restoring()) await doWhatIsDue(retries);
		await sleep(TICK_SECONDS);
	}
}

async function doWhatIsDue(retries: { count: number }) {
	const now = new Date();
	const type = scheduledType(now, settings);
	await attempt(async () => {
		const due = backupDue(
			now,
			readStatus(),
			settings,
			retries.count,
			existsSync(LOCAL_FULL_NEEDED)
		);
		if (due?.do === 'nightly') {
			retries.count = 0;
			await backup(type, { scheduled: true, nightly: true });
		} else if (due) {
			retries.count++;
			log(
				`retrying the failed backup to repository ${due.repos.join(' ')} (attempt ${retries.count} of ${settings.retriesPerDay})`
			);
			await backup(type, { only: due.repos as Repo[], scheduled: true });
		}
	});
	await attempt(async () => {
		const asked = existsSync(CHECK_DUE);
		const due = checkDue(now, readStatus(), settings, asked, existsSync(OFFSITE_FULL_NEEDED));
		if (due) await restoreCheck(due);
		// Kept when a new restore began meanwhile, or the container stopped: the check did not run.
		if (asked && !restoring()) rmSync(CHECK_DUE, { force: true });
	});
	// The database from before a PostgreSQL upgrade goes after a week (scripts/pg-upgrade.ts).
	await attempt(async () => {
		if (readdirSync('/data/postgres').some((name) => name.startsWith('before-')))
			await run(process.execPath, ['/app/scripts/pg-upgrade.ts', 'tidy']);
	});
	await attempt(archiveStatus);
	// The scheduler is alive: a status file that stops changing says it is not (2026-11-21 audit, A12).
	await attempt(() =>
		updateStatus((status) => ({
			...status,
			scheduler: { at: utc(), everySeconds: TICK_SECONDS }
		}))
	);
}

/** The exit code of a command. */
async function main([command, ...args]: string[]): Promise<number> {
	const code = (ok: boolean) => (ok ? 0 : 1);
	switch (command) {
		case 'archive-push':
			if (args[0]) return code(await archivePush(args[0]));
			break;
		case 'run':
			return code(await backup(scheduledType(new Date(), settings)));
		// The point to go back to if an upgrade goes wrong: quick, and never stopped by an unreachable off-site store. The
		// nightly backup copies the upgraded database off site as usual.
		case 'pre-upgrade':
			return code(await backup('incr', { local: true }));
		case 'full':
			return code(await backup('full'));
		case 'full-local':
			return code(await fullLocal());
		case 'info':
			return (await pgbackrest('all', ['info'])).code;
		case 'offsite-backups':
			console.log(await offsiteBackups());
			return 0;
		case 'restore-check':
			return code(await restoreCheck());
		case 'send-waiting':
			if (!(await sendWaiting()))
				log('the off-site store cannot be reached; WAL is waiting for it');
			return 0;
		case 'upgrade-result': {
			const [from, to, result] = args;
			if (!Number(from) || !Number(to) || !result) break;
			await upgradeResult(Number(from), Number(to), result === 'ok');
			return 0;
		}
		case 'wait-restore-check':
			return (await afterRestoreCheck(async () => 0)) ?? 1;
		case 'restore':
			return (
				(await afterRestoreCheck(
					async (lock) => (await pgbackrest('all', ['restore', ...args], { lock })).code
				)) ?? 1
			);
		case 'scheduler':
			await scheduler();
	}
	console.error(USAGE);
	return 2;
}

if (import.meta.main) {
	try {
		process.exitCode = await main(process.argv.slice(2));
	} catch (error) {
		log(reason(error));
		process.exitCode = 1;
	}
}
