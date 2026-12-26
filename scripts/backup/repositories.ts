// The backup repositories: made on the first start, moved to a new PostgreSQL version, and never shared by two
// databases.
import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { stamp } from '../pg-upgrade.ts';
import { sendWaiting } from './archive.ts';
import { holdsBackups, parseInfo, type RepositoryInfo } from './plan.ts';
import {
	DATABASE,
	LOCAL_FULL_NEEDED,
	log,
	OFFSITE_FULL_NEEDED,
	offsiteConfigured,
	pgbackrest,
	REPOSITORY,
	sleep,
	sql,
	TEMP,
	touch,
	withLock
} from './system.ts';

type Which = 'local' | 'offsite';

/**
 * Makes the repositories ready; does nothing when they are. pgBackRest acts on every configured repository, so the local
 * one is set up first on its own: an unreachable off-site store never stops local backups.
 *
 * One at a time: the scheduler and the backup before an upgrade both start with this when the container starts, and
 * pgBackRest refuses a second stanza-create while one holds its lock (it held it for seconds while reaching the off-site
 * store, and the upgrade's backup gave up: 1.0.0-beta.6 on a server with R2).
 */
export async function prepareRepositories(): Promise<boolean> {
	const lock = join(TEMP, 'obur-backup-stanza.lock');
	const ready = await withLock(
		lock,
		async () => {
			const local = await prepare('local');
			if (local !== null) {
				log(`the local repository could not be set up: ${errors(local)}`);
				return false;
			}
			const offsite = offsiteConfigured ? await prepare('offsite') : null;
			if (offsite !== null)
				log(
					`the off-site repository could not be set up (local backups continue): ${errors(offsite)}`
				);
			return true;
		},
		900
	);
	if (ready === null) log('the backup repository stayed busy for 15 minutes');
	return ready ?? false;
}

const errors = (said: string) =>
	said
		.split('\n')
		.filter((line) => /ERROR|HINT/.test(line))
		.slice(0, 3)
		.join(' ')
		.replace(/ +/g, ' ');

/** Sets up one repository, or moves it to the live database's PostgreSQL version. What pgBackRest said if it failed. */
async function prepare(which: Which): Promise<string | null> {
	const created = await patiently(which, 'stanza-create');
	if (created.ok) return null;
	// 28: the repository's newest history is another database's.
	if (!created.said.includes('ERROR: [028]') || !(await sameDatabase(which))) return created.said;
	// What waits belongs to the version before, so it goes first.
	if (which === 'offsite') await sendWaiting();
	const moved = await patiently(which, 'stanza-upgrade');
	if (!moved.ok) return moved.said;
	const version = readFileSync(join(DATABASE, 'PG_VERSION'), 'utf8').trim();
	log(`the ${which === 'local' ? 'local' : 'off-site'} backups go on with PostgreSQL ${version}`);
	touch(which === 'local' ? LOCAL_FULL_NEEDED : OFFSITE_FULL_NEEDED);
	if (which === 'offsite') await sendWaiting({ dropForeign: true });
	return null;
}

/** Runs a pgBackRest command, waiting while its lock is busy (50: WAL being archived). */
async function patiently(which: Which, command: string) {
	for (let tries = 1; ; tries++) {
		const done = await pgbackrest(which, [command], { out: 'capture', err: 'capture' });
		if (done.ok || !done.said.includes('ERROR: [050]') || tries >= 60) return done;
		await sleep(2);
	}
}

/** What a repository holds; null when it cannot be read. */
async function info(which: Which): Promise<RepositoryInfo | null> {
	const args = ['info', '--output=json'];
	const done = await pgbackrest(which, args, { out: 'capture', err: 'ignore' });
	if (!done.ok) return null;
	try {
		return parseInfo(done.said);
	} catch {
		return null;
	}
}

const systemIdentifier = async () =>
	(await sql('select system_identifier from pg_control_system()'))[0];

/**
 * Whether a repository holds earlier backups of the live database. A PostgreSQL major upgrade gives the database a new
 * system identifier; the earlier ones are in its folder (obur-lineage, scripts/pg-upgrade.ts). A backup from before the
 * upgrade, restored, has an identifier the repository knows from its own history.
 */
async function sameDatabase(which: Which): Promise<boolean> {
	let ours: string[];
	try {
		ours = [await systemIdentifier()];
	} catch {
		return false;
	}
	const lineage = join(DATABASE, 'obur-lineage');
	if (existsSync(lineage)) ours.push(...readFileSync(lineage, 'utf8').split('\n').filter(Boolean));
	return ((await info(which))?.db ?? []).some((db) => ours.includes(db['system-id']));
}

/** For a new server with no database (obur-init). Reads only the repository; PostgreSQL need not run. */
export async function offsiteBackups(): Promise<'yes' | 'no' | 'unreachable'> {
	return offsiteConfigured ? holdsBackups(await info('offsite')) : 'no';
}

/**
 * A restored database is the same database as its backups, so the local repository must belong to it. One made for
 * another database (a server started empty before the restore) would refuse every backup; it is moved aside inside the
 * backups folder, never deleted, and a new one is made. Needs PostgreSQL running.
 */
export async function claimLocalRepository() {
	if (!existsSync(join(REPOSITORY, 'backup/obur/backup.info'))) return;
	const ours = await systemIdentifier();
	const theirs = (await info('local'))?.db.at(-1)?.['system-id'];
	// The same database under another PostgreSQL version: the repository stays and moves on (prepare).
	if (!theirs || theirs === ours || (await sameDatabase('local'))) return;
	const aside = join(REPOSITORY, `other-database-${stamp(new Date())}`);
	mkdirSync(aside, { recursive: true });
	for (const part of ['backup', 'archive'])
		if (existsSync(join(REPOSITORY, part))) renameSync(join(REPOSITORY, part), join(aside, part));
	log(
		`the local backups belonged to another database (system ${theirs}, not ${ours}): moved to ${aside}; new local backups start now`
	);
}
