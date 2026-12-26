// PostgreSQL's changes (WAL files) on their way to the repositories. The local repository never waits for the off-site
// one: each file goes to the local repository first, and one the off-site store cannot take waits in a bounded queue
// that is sent when the store answers again.
import {
	closeSync,
	existsSync,
	fsyncSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
	DATABASE,
	log,
	offsiteConfigured,
	pgbackrest,
	QUEUE_DIR,
	QUEUE_MAX_MB,
	reason,
	restoreStep,
	sql,
	updateStatus,
	utc,
	withLock
} from './system.ts';

const GAP = join(QUEUE_DIR, 'gap');
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

function names(folder: string, ending: string): string[] {
	try {
		return readdirSync(folder).filter((name) => name.endsWith(ending));
	} catch (error) {
		if (missing(error)) return [];
		throw error;
	}
}

/** What a file is, or nothing: files come and go while this looks (one arriving, another being sent). */
const look = (file: string) => statSync(file, { throwIfNoEntry: false });

/** The files waiting for the off-site store, oldest first. */
export const waiting = () => names(QUEUE_DIR, '.gz').sort();

/** Off-site changes were lost: its copy cannot replay past here until its next backup, which clears this. */
const noteGap = () => writeFileSync(GAP, `${utc()}\n`);
export const clearGap = () => rmSync(GAP, { force: true });

/** Keeps a file for the off-site store. A copy, never a link: PostgreSQL reuses the WAL file under a new name. */
function keep(wal: string) {
	const name = basename(wal);
	const unfinished = join(QUEUE_DIR, `.${name}.tmp`);
	mkdirSync(QUEUE_DIR, { recursive: true });
	const file = openSync(unfinished, 'w');
	try {
		// PostgreSQL gives the path from its own folder.
		writeFileSync(file, gzipSync(readFileSync(resolve(DATABASE, wal)), { level: 1 }));
		fsyncSync(file);
	} finally {
		closeSync(file);
	}
	renameSync(unfinished, join(QUEUE_DIR, `${name}.gz`));
}

/**
 * PostgreSQL's archive_command. The local repository decides the result: PostgreSQL keeps a WAL file until this
 * succeeds, so failing here because the off-site store is away would stop WAL reaching the local repository too (it did,
 * before 1.0.0-beta.10). A file the off-site store does not take is queued instead; so is every file while others wait,
 * without trying the store again each time.
 *
 * While a restore can still be cancelled (step `restored`) nothing is archived, and PostgreSQL keeps its WAL until
 * `restore finish`. A restored database starts a new history (timeline), and every later restore follows the newest one
 * in the repository: after a cancel, that was the abandoned one, so what was written afterwards was missing from later
 * restores (2026-12-24 audit).
 */
export async function archivePush(wal: string): Promise<boolean> {
	const name = basename(wal);
	if (restoreStep() === 'restored') {
		log(`WAL file ${name} waits until the restore is finished or cancelled (this is normal)`);
		return false;
	}
	if (!(await pgbackrest('local', ['archive-push', wal])).ok) return false;
	if (!offsiteConfigured) return true;
	// From here on the file is safe in the local repository, so whatever happens this succeeds.
	try {
		const quiet = { out: 'ignore', err: 'ignore' } as const;
		if (!waiting().length && (await pgbackrest('offsite', ['archive-push', wal], quiet)).ok)
			return true;
		keep(wal);
		const bytes = waiting().reduce(
			(sum, item) => sum + (look(join(QUEUE_DIR, item))?.size ?? 0),
			0
		);
		const used = Math.ceil(bytes / 2 ** 20);
		if (used <= QUEUE_MAX_MB) return true;
		log(
			`the off-site store has been away too long: ${used} MB of WAL waited for it (limit ${QUEUE_MAX_MB} MB)`
		);
	} catch (error) {
		log(`WAL file ${name} could not be kept for the off-site store: ${reason(error)}`);
	}
	// The off-site history now has a hole. Say so until the next off-site backup, and keep nothing that needs it.
	try {
		for (const item of [...names(QUEUE_DIR, '.gz'), ...names(QUEUE_DIR, '.tmp')])
			rmSync(join(QUEUE_DIR, item), { force: true });
		noteGap();
	} catch (error) {
		log(`the queue for the off-site store could not be emptied: ${reason(error)}`);
	}
	return true;
}

/**
 * Sends the waiting files to the off-site store, oldest first; false while any still wait. With `dropForeign`, files the
 * store refuses because they belong to an earlier PostgreSQL version are removed, and the hole is noted.
 */
export async function sendWaiting({ dropForeign = false } = {}): Promise<boolean> {
	if (!offsiteConfigured || !waiting().length) return true;
	const sent = await withLock(join(QUEUE_DIR, '.lock'), async () => {
		// One at a time under the lock, so what a stopped one left is removed here.
		const work = join(QUEUE_DIR, '.sending');
		rmSync(work, { recursive: true, force: true });
		mkdirSync(work, { mode: 0o700 });
		try {
			return await sendAll(work, dropForeign);
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
	});
	if (sent) log(`the off-site store is back: ${sent} waiting WAL file(s) sent`);
	return sent !== null;
}

/** How many were sent, or null when the store did not take one. */
async function sendAll(work: string, dropForeign: boolean): Promise<number | null> {
	let sent = 0;
	for (let item = waiting()[0]; item; item = waiting()[0]) {
		const name = item.slice(0, -'.gz'.length);
		const [queued, plain] = [join(QUEUE_DIR, item), join(work, name)];
		try {
			writeFileSync(plain, gunzipSync(readFileSync(queued)));
		} catch (error) {
			// Gone since: the queue was emptied.
			if (missing(error) && !existsSync(queued)) continue;
			log(`WAL file ${name} waits for the off-site store but could not be read: ${reason(error)}`);
			return null;
		}
		const capture = { out: 'capture', err: 'capture' } as const;
		const push = await pgbackrest('offsite', ['archive-push', plain], capture);
		// 44: it belongs to another PostgreSQL version.
		const foreign = !push.ok && dropForeign && push.said.includes('ERROR: [044]');
		if (!push.ok && !foreign) {
			// 45: already there with other contents (an earlier attempt that did arrive): nothing more to send.
			if (!push.said.includes('ERROR: [045]')) return null;
			log(`WAL file ${name} is already in the off-site store; not sent again`);
		}
		rmSync(queued, { force: true });
		rmSync(plain, { force: true });
		if (foreign) noteGap();
		else sent++;
	}
	return sent;
}

let lastQueue = '';
/** What waits for the off-site store, for the admin page. Written only when it changes. */
export async function queueStatus() {
	const items = waiting();
	const oldest = items.length ? look(join(QUEUE_DIR, items[0])) : undefined;
	const offsiteQueue = {
		waiting: items.length,
		oldestAt: oldest ? utc(oldest.mtime) : null,
		gapAt: (existsSync(GAP) && readFileSync(GAP, 'utf8').trim()) || null
	};
	const now = JSON.stringify(offsiteQueue);
	if (now === lastQueue) return;
	await updateStatus((status) => ({ ...status, offsiteQueue }));
	lastQueue = now;
}

/** How PostgreSQL's archiving goes, for the admin page. */
export async function archiveStatus() {
	const time = (column: string) =>
		`coalesce(to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), '')`;
	let row: string;
	try {
		[row] = await sql(
			`select ${time('last_archived_time')}, failed_count, ${time('last_failed_time')} from pg_stat_archiver`,
			{ quiet: true }
		);
	} catch {
		return; // PostgreSQL is stopped or starting.
	}
	const [archivedAt, failed, failedAt] = row.split('|');
	// WAL files PostgreSQL finished but has not archived yet, and since when the oldest waits: a stuck archiver shows
	// here even when it records no failure, and an idle database has none (2026-11-21 audit, A12).
	const ready = join(DATABASE, 'pg_wal/archive_status');
	const since = names(ready, '.ready').flatMap((name) => look(join(ready, name))?.mtimeMs ?? []);
	await updateStatus((status) => ({
		...status,
		archive: {
			lastArchivedAt: archivedAt || null,
			failedCount: Number(failed),
			lastFailedAt: failedAt || null,
			waiting: since.length,
			oldestWaitingAt: since.length ? utc(Math.min(...since)) : null
		}
	}));
}
