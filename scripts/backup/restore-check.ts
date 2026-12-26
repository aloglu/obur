// The restore check: a backup nobody has restored is not yet a backup. It restores a backup and the changes since into a
// throwaway copy, and reads every table of it.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { sendWaiting, waiting } from './archive.ts';
import {
	DATABASE,
	log,
	OBUR_DATABASE,
	offsiteConfigured,
	pgbackrest,
	reason,
	restoring,
	run,
	type Server,
	sleep,
	sql,
	STATUS_DIR,
	updateStatus,
	utc,
	withLock
} from './system.ts';

/**
 * Held by a restore check from start to end, and by a restore: a restore waits for a running check, which holds
 * pgBackRest's restore lock (a restore at start-up on the check day failed with "unable to acquire lock", 2026-11-22).
 */
const CHECK_LOCK = join(STATUS_DIR, '.restore-check.lock');
const COPIES = '/tmp';
const COPY = 'restore-check.';
const PORT = 5499;

const stopCopy = (folder: string) =>
	run('pg_ctl', ['-D', folder, '-m', 'immediate', 'stop'], { out: 'ignore', err: 'ignore' });

/** The local copy, then the off-site copy when one is configured; with "local", only the local one. */
export async function restoreCheck(which: 'all' | 'local' = 'all'): Promise<boolean> {
	mkdirSync(STATUS_DIR, { recursive: true });
	const ok = await withLock(CHECK_LOCK, async (lock) => {
		// A restore holds the lock while it writes the database; one that is pending leaves nothing to check.
		if (restoring()) {
			log('no restore check: a restore is in progress');
			return false;
		}
		await removeStoppedChecks();
		const local = await check('1', 'lastRestoreCheck', lock);
		if (!offsiteConfigured || which === 'local') return local;
		return (await check('2', 'lastOffsiteRestoreCheck', lock)) && local;
	});
	return ok ?? false;
}

/**
 * A check stopped hard (the container stopping mid-check) leaves its throwaway copy, perhaps still running: none can run
 * now, under this lock (2026-11-22 Gemini audit, G24).
 */
async function removeStoppedChecks() {
	for (const name of readdirSync(COPIES)) {
		const folder = join(COPIES, name);
		if (!name.startsWith(COPY)) continue;
		// Only this user's own: anyone in the container can make a folder in /tmp, which could name any process to stop.
		const found = lstatSync(folder, { throwIfNoEntry: false });
		if (!found?.isDirectory() || found.uid !== process.getuid?.()) continue;
		await stopCopy(folder);
		rmSync(folder, { recursive: true, force: true });
		log(`removed the copy a stopped restore check left at ${folder}`);
	}
}

/** Checks one repository (1 local, 2 off-site) and records the result under `key`. */
async function check(
	repo: '1' | '2',
	key: 'lastRestoreCheck' | 'lastOffsiteRestoreCheck',
	lock: number
): Promise<boolean> {
	const at = utc();
	const folder = mkdtempSync(join(COPIES, COPY));
	let ok = false;
	let detail: string;
	try {
		detail = await restoreAndRead(repo, folder, lock);
		ok = true;
	} catch (error) {
		detail = reason(error);
	} finally {
		await stopCopy(folder);
		rmSync(folder, { recursive: true, force: true });
	}
	await updateStatus((status) => ({ ...status, [key]: { at, ok, detail } }));
	log(`restore check (repository ${repo}): ${detail}`);
	return ok;
}

/** What was read; throws the reason when the backup did not prove itself. */
async function restoreAndRead(repo: '1' | '2', folder: string, lock: number): Promise<string> {
	const target = await archiveNow();
	if (repo === '2' && !(await sendWaiting()))
		throw new Error(
			`the off-site store could not be reached; ${waiting().length} WAL file(s) wait to be sent`
		);
	// The latest backup plus all archived WAL. Archiving is off in the copy, so it can never push WAL into the real
	// repositories. pgBackRest holds the check's lock too: a restore must also wait for one that outlives this process.
	const args = [
		`--repo=${repo}`,
		'restore',
		`--pg1-path=${folder}`,
		'--archive-mode=off',
		'--delta'
	];
	if (!(await pgbackrest('all', args, { out: 'ignore', lock })).ok)
		throw new Error('restore failed');
	// The container's access rules (the administrator as the postgres system user), when present; a copy restored from
	// another setup otherwise keeps its own.
	const access = existsSync('/etc/obur/pg_hba.conf')
		? '-c hba_file=/etc/obur/pg_hba.conf -c ident_file=/etc/obur/pg_ident.conf'
		: '';
	const options = `-p ${PORT} -c listen_addresses='' -c unix_socket_directories=${folder} -c archive_mode=off ${access}`;
	const start = ['-D', folder, '-w', '-t', '600', '-l', join(folder, 'restore.log'), '-o', options];
	if (!(await run('pg_ctl', [...start, 'start'], { out: 'ignore' })).ok)
		throw new Error('restored copy did not start');
	return readCopy({ folder, port: PORT }, target);
}

/** The recovery point to prove: the live database's current position, archived now. */
async function archiveNow(): Promise<string> {
	// A marker is written first, so there is always something to archive: on a quiet database sitting exactly at the
	// start of a WAL file, closing the file does nothing, and the check waited two minutes for a file that never came
	// (seen 2026-11-13).
	await sql("select pg_create_restore_point('obur restore check')");
	const [target] = await sql('select pg_current_wal_lsn()');
	const [segment] = await sql(`select pg_walfile_name('${target}')`);
	await sql('select pg_switch_wal()');
	// That file itself: the last one archived can be an older backup's note, when a backup runs at the same time, and
	// the check then failed after two minutes though everything was archived (2026-12-26).
	const file = join(DATABASE, 'pg_wal', segment);
	const done = join(DATABASE, 'pg_wal/archive_status', `${segment}.done`);
	for (let tries = 0; tries < 60; tries++) {
		if (existsSync(done) || !existsSync(file)) return target;
		await sleep(2);
	}
	throw new Error(`WAL up to ${target} was not archived within two minutes`);
}

/** Reads every table completely, once the copy has replayed its changes, and checks it reached the recovery point. */
async function readCopy(server: Server, target: string): Promise<string> {
	for (let tries = 0; tries < 150; tries++) {
		const [recovering] = await sql('select pg_is_in_recovery()', { server }).catch(() => ['']);
		if (recovering === 'f') break;
		await sleep(2);
	}
	const copy = { server, database: OBUR_DATABASE };
	const tables = await sql(
		`select format('%I.%I', schemaname, tablename) from pg_tables where schemaname in ('public', 'pgboss')`,
		copy
	).catch(() => {
		throw new Error('could not list tables');
	});
	let rows = 0;
	for (const table of tables) {
		const [count] = await sql(`select count(*) from ${table}`, copy).catch(() => {
			throw new Error(`could not read ${table}`);
		});
		rows += Number(count);
	}
	const [checkpoint] = await sql('select checkpoint_lsn from pg_control_checkpoint()', { server });
	const [reached] = await sql(`select '${checkpoint}'::pg_lsn >= '${target}'::pg_lsn`, { server });
	if (reached !== 't')
		throw new Error(`restored copy stops at ${checkpoint}, before the recovery point ${target}`);
	return `read ${tables.length} tables, ${rows} rows; recovered to ${checkpoint} (target ${target})`;
}

/**
 * Does `work` once no restore check runs (its restore takes minutes); none starts until it ends. Null when one still
 * runs after an hour.
 */
export async function afterRestoreCheck(
	work: (lock: number) => Promise<number>
): Promise<number | null> {
	mkdirSync(STATUS_DIR, { recursive: true });
	const free = await withLock(CHECK_LOCK, work, 0);
	if (free !== null) return free;
	log('a restore check is running; waiting for it to end (usually a few minutes) ...');
	const later = await withLock(
		CHECK_LOCK,
		(lock) => {
			log('the restore check ended; continuing');
			return work(lock);
		},
		3600
	);
	if (later === null) log('the restore check is still running after an hour; try again later');
	return later;
}
