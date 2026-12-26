// What the backup tool stands on: its settings, the log, other programs, locks between processes and the status file.
import { spawn } from 'node:child_process';
import {
	chmodSync,
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { onlyRepository, type Settings, type Status } from './plan.ts';

const { env } = process;

export const STATUS_DIR = env.OBUR_STATUS_DIR || '/data/status';
export const REPOSITORY = env.PGBACKREST_REPO1_PATH || '/data/backups';
/** WAL files waiting for the off-site store, compressed. */
export const QUEUE_DIR = env.OBUR_OFFSITE_QUEUE_DIR || '/data/offsite-queue';
export const TEMP = env.TMPDIR || '/tmp';
/** The live database's folder (env.sh, obur_database). */
export const DATABASE = env.PGBACKREST_PG1_PATH || process.cwd();
const SOCKET = env.PGBACKREST_PG1_SOCKET_PATH || '/var/run/postgresql';
const DATABASE_USER = env.PGBACKREST_PG1_USER || 'postgres';
export const OBUR_DATABASE = env.POSTGRES_DB || 'obur';

/** Repository 1 is local and always present; repository 2 is the optional off-site copy (OBUR_OFFSITE_* in env.sh). */
export const offsiteConfigured = !!env.PGBACKREST_REPO2_TYPE;

export const settings: Settings = {
	backupHour: Number(env.OBUR_BACKUP_HOUR || 2),
	fullDay: Number(env.OBUR_FULL_BACKUP_DAY || 7),
	checkDay: Number(env.OBUR_RESTORE_CHECK_DAY || 7),
	retrySeconds: Number(env.OBUR_BACKUP_RETRY_SECONDS || 3600),
	retriesPerDay: 3
};
/** How often the scheduler looks at the time (shorter only in tests). */
export const TICK_SECONDS = Number(env.OBUR_SCHEDULER_SECONDS || 600);
export const OFFSITE_RETRY_SECONDS = Number(env.OBUR_OFFSITE_RETRY_SECONDS || 15);
export const QUEUE_MAX_MB = Number(env.OBUR_OFFSITE_QUEUE_MAX_MB || 1024);

// Notes one part of obur leaves for another, as empty files.
/**
 * The off-site repository still needs a full backup of the current history (a restore finished while the store was
 * away): its next backup is full, whatever the day.
 */
export const OFFSITE_FULL_NEEDED = join(STATUS_DIR, 'offsite-full-needed');
/**
 * The same for the local repository, once it has moved to another PostgreSQL version: the scheduler then takes a full
 * backup at once, because a restore uses the newest backup, which would still be the other version's.
 */
export const LOCAL_FULL_NEEDED = join(STATUS_DIR, 'local-full-needed');
/**
 * Set by `obur restore finish` and `cancel`, and by a PostgreSQL upgrade: the scheduler checks the backups at its next
 * look, not only weekly (2026-12-24 audit: what a restore did to the backups showed up to a week later).
 */
export const CHECK_DUE = join(STATUS_DIR, 'restore-check-due');
/** A restore's state (env.sh, RESTORE_STATE); no file, no restore. */
export const RESTORE_STATE = join(STATUS_DIR, 'restore.json');
const STATUS_FILE = join(STATUS_DIR, 'backup.json');

export const touch = (file: string) => closeSync(openSync(file, 'a'));
export const sleep = (seconds: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000));
/** Status times: UTC, whole seconds. */
export const utc = (at: Date | number = Date.now()) =>
	`${new Date(at).toISOString().slice(0, 19)}Z`;
export const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Local time with its offset, as the container's other log lines have it (`date -Iseconds`). */
function logTime(at = new Date()): string {
	const offset = -at.getTimezoneOffset();
	const two = (n: number) => String(Math.trunc(Math.abs(n))).padStart(2, '0');
	const local = new Date(at.getTime() + offset * 60_000).toISOString().slice(0, 19);
	return `${local}${offset < 0 ? '-' : '+'}${two(offset / 60)}:${two(offset % 60)}`;
}
export const log = (text: string) =>
	void process.stderr.write(`${logTime()} obur-backup: ${text}\n`);

type Output = 'inherit' | 'ignore' | 'capture';
interface RunOptions {
	/** Where its output and its errors go: to the log by default. */
	out?: Output;
	err?: Output;
	env?: Record<string, string | undefined>;
	/** A lock (withLock) the program holds too: it stays held if this process is stopped before the program ends. */
	lock?: number;
}
export interface Done {
	ok: boolean;
	code: number;
	/** What was captured. */
	said: string;
}

/** Runs a program to its end. It never throws: a program that cannot start has failed. */
export function run(program: string, args: string[], options: RunOptions = {}): Promise<Done> {
	const stream = (where: Output = 'inherit') => (where === 'capture' ? 'pipe' : where);
	return new Promise((resolve) => {
		const child = spawn(program, args, {
			env: (options.env ?? env) as NodeJS.ProcessEnv,
			stdio: ['ignore', stream(options.out), stream(options.err), options.lock ?? 'ignore']
		});
		const said: Buffer[] = [];
		child.stdout?.on('data', (part) => said.push(part));
		child.stderr?.on('data', (part) => said.push(part));
		const end = (code: number, more = '') =>
			resolve({ ok: code === 0, code, said: Buffer.concat(said).toString() + more });
		child.on('error', (error) => end(127, error.message));
		child.on('close', (code) => end(code ?? 128));
	});
}

/** pgBackRest with every configured repository, or as if only one were configured. */
export function pgbackrest(
	which: 'all' | 'local' | 'offsite',
	args: string[],
	options: Omit<RunOptions, 'env'> = {}
): Promise<Done> {
	return run('pgbackrest', args, {
		...options,
		env: which === 'all' ? env : onlyRepository(env, which)
	});
}

export interface Server {
	folder: string;
	port?: number;
}

/** Asks PostgreSQL (the live one, or a throwaway copy); rows as text, columns separated by "|". */
export async function sql(
	query: string,
	{
		server = { folder: SOCKET },
		database = 'postgres',
		quiet = false
	}: { server?: Server; database?: string; quiet?: boolean } = {}
): Promise<string[]> {
	const port = server.port ? ['-p', String(server.port)] : [];
	const where = ['-h', server.folder, ...port, '-U', DATABASE_USER, '-d', database];
	const done = await run('psql', ['-X', '-q', '-t', '-A', ...where, '-c', query], {
		out: 'capture',
		err: quiet ? 'ignore' : 'inherit'
	});
	if (!done.ok) throw new Error('the database did not answer');
	return done.said.split('\n').filter((line) => line !== '');
}

export async function databaseReady() {
	const args = ['-q', '-h', SOCKET, '-U', DATABASE_USER, '-d', 'postgres'];
	while (!(await run('pg_isready', args)).ok) await sleep(5);
}

/**
 * Does `work` while holding a lock that other processes respect too (Node has none, so the `flock` program takes it on a
 * file opened here; it is held until the file is closed, also when this process is stopped). `wait`: how many seconds,
 * otherwise for as long as it takes. Null when it stayed busy.
 */
export async function withLock<T>(
	file: string,
	work: (lock: number) => Promise<T> | T,
	wait?: number
): Promise<T | null> {
	const lock = openSync(file, 'a');
	try {
		const limit = wait === undefined ? [] : ['-w', String(wait)];
		if (!(await run('flock', [...limit, '3'], { lock })).ok) return null;
		return await work(lock);
	} finally {
		closeSync(lock);
	}
}

export function readStatus(): Status {
	try {
		return JSON.parse(readFileSync(STATUS_FILE, 'utf8')) ?? {};
	} catch (error) {
		// None yet, or cut off by a power cut: the next change writes a whole one.
		if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT')
			return {};
		throw error;
	}
}

/**
 * Changes the status file, atomically and one writer at a time: the scheduler, the off-site queue and a backup run by
 * hand all do.
 */
export async function updateStatus(change: (status: Status) => Status) {
	mkdirSync(STATUS_DIR, { recursive: true });
	await withLock(join(STATUS_DIR, '.backup.lock'), () => {
		const next = { ...change(readStatus()), updatedAt: utc(), offsiteConfigured };
		writeFileSync(`${STATUS_FILE}.tmp`, `${JSON.stringify(next, null, 2)}\n`);
		// The web app reads it as its own user, whatever this process's file-mode setting (2026-11-22 audit, A03).
		chmodSync(`${STATUS_FILE}.tmp`, 0o644);
		renameSync(`${STATUS_FILE}.tmp`, STATUS_FILE);
	});
}

export const restoring = () => existsSync(RESTORE_STATE);
/** The restore's step (env.sh), or nothing. */
export function restoreStep(): string {
	try {
		return JSON.parse(readFileSync(RESTORE_STATE, 'utf8')).step ?? '';
	} catch {
		return '';
	}
}
