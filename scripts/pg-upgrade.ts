// Upgrades obur's own database to the PostgreSQL version of this image (docs/design.md, "PostgreSQL major upgrades").
// obur-init runs it as the postgres user, while nothing else of obur runs:
//
//   run      converts the live database (an older major version) to this image's version
//   settle   leaves one live database folder, when an interruption or a move to an older obur left two
//   tidy     removes a database kept from before an upgrade, once it is a week old and the new backups are proven
//
// The live database is never changed: a copy of it is converted, checked and backed up, and one rename then makes the
// result the live one. Until that rename every failure or interruption leaves the old database as it was, and obur
// opens with it. env.sh (obur_database) decides which folder is live by looking at the folders themselves.
import { execFileSync, spawnSync, type StdioOptions } from 'node:child_process';
import {
	closeSync,
	existsSync,
	fsyncSync,
	linkSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statfsSync,
	writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';

const ROOT = '/data/postgres';
/** Everything unfinished lives here; removed before and after each try. */
const WORK = join(ROOT, 'upgrade');
const LOGS = join(WORK, 'log');
/** Earlier system identifiers of the same database, one a line. In the database folder, so backups carry it. */
const LINEAGE = 'obur-lineage';
const DAY = 24 * 3600_000;
/** How long the database from before an upgrade is kept (owner, 2026-12-26). */
export const KEEP_MS = 7 * DAY;

const home = (major: number) => join(ROOT, String(major), 'docker');
const bin = (major: number, program: string) => `/usr/lib/postgresql/${major}/bin/${program}`;
const log = (text: string) => console.log(`${new Date().toISOString()} obur-upgrade: ${text}`);

/** Local date and time for a folder's name, as `obur restore start` writes them. */
export function stamp(at: Date): string {
	const two = (n: number) => String(n).padStart(2, '0');
	return (
		`${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}` +
		`-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`
	);
}

/** When a folder named `before-<major>-<stamp>` was set aside; null for any other folder, which is never removed. */
export function setAsideAt(folder: string): Date | null {
	const m = /^before-\d+-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(folder);
	if (!m) return null;
	const [year, month, day, hour, minute, second] = m.slice(1).map(Number);
	return new Date(year, month - 1, day, hour, minute, second);
}

/** The old database goes only when it is old enough and a backup made after the upgrade was restored and read. */
export function mayRemove(
	setAside: Date,
	now: Date,
	check: { at: string; ok: boolean } | undefined
): boolean {
	if (now.getTime() - setAside.getTime() < KEEP_MS) return false;
	return !!check?.ok && new Date(check.at).getTime() > setAside.getTime();
}

/** The lines that are not the same in both, for the log: what a conversion lost, added or changed. */
export function differences(before: string[], after: string[]): string[] {
	const had = new Set(before);
	const has = new Set(after);
	return [
		...before.filter((line) => !has.has(line)).map((line) => `before: ${line}`),
		...after.filter((line) => !had.has(line)).map((line) => `after: ${line}`)
	];
}

/** For the interruption test (deploy/obur/pg-upgrade-test.sh): fails here, or waits here to be killed. */
function checkpoint(point: string) {
	if (process.env.OBUR_TEST_FAIL === point) throw new Error(`(test) failed at ${point}`);
	if (process.env.OBUR_TEST_INTERRUPT !== point) return;
	log(`(test) stopped at ${point}`);
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
}

/** A rename or a new file survives a power cut only once its folder is on disk too. */
function syncFolder(folder: string) {
	const fd = openSync(folder, 'r');
	try {
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
}

function move(from: string, to: string) {
	mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
	renameSync(from, to);
	for (const folder of new Set([dirname(from), dirname(to), ROOT])) syncFolder(folder);
}

/** Runs a program; what it printed goes to the log only when it fails. */
function quietly(program: string, args: string[], cwd?: string): string {
	const done = spawnSync(program, args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
	if (done.status === 0) return done.stdout;
	const said = `${done.stdout ?? ''}${done.stderr ?? ''}${done.error ? done.error.message : ''}`;
	console.log(said.trimEnd().split('\n').slice(-40).join('\n'));
	throw new Error(`${program.split('/').pop()} ${args[0] ?? ''} failed`);
}

/** The backup tool, about the database in `folder`; its lines go to the log as they come. */
function backupTool(folder: string, ...args: string[]) {
	const stdio: StdioOptions = ['ignore', 'inherit', 'inherit'];
	const env = { ...process.env, PGBACKREST_PG1_PATH: folder };
	const done = spawnSync('obur-backup', args, { stdio, env });
	if (done.status !== 0) throw new Error(`obur-backup ${args.join(' ')} failed`);
}

// One database at a time, on obur's usual socket. No network, so nothing but this program reaches it.
let running: { major: number; folder: string } | null = null;

function start(major: number, folder: string, archive: boolean) {
	const options = [
		"-c listen_addresses=''",
		'-c hba_file=/etc/obur/pg_hba.conf',
		'-c ident_file=/etc/obur/pg_ident.conf',
		'-c wal_level=replica',
		`-c archive_mode=${archive ? 'on' : 'off'}`,
		"-c archive_command='pgbackrest-obur archive-push %p'"
	].join(' ');
	running = { major, folder };
	const env = { ...process.env, PGBACKREST_PG1_PATH: folder };
	const logFile = join(LOGS, `server-${major}.log`);
	const args = ['-D', folder, '-w', '-t', '3600', '-l', logFile, '-o', options, 'start'];
	// Not through a pipe: the server would keep it open, and this would wait for it for ever.
	const done = spawnSync(bin(major, 'pg_ctl'), args, { stdio: 'ignore', env });
	if (done.status === 0 && answers(major, folder)) return;
	if (existsSync(logFile))
		console.log(readFileSync(logFile, 'utf8').split('\n').slice(-20).join('\n'));
	throw new Error(`PostgreSQL ${major} did not start`);
}

/**
 * Waits until PostgreSQL really answers. After a kill and a quick restart, pg_ctl can take the killed server's note
 * ("ready", with the same process number, which containers often give again) for the new one's, and say too early that it
 * started (2026-12-26: the upgrade then failed for nothing, until the next start). False when the server ended instead.
 */
function answers(major: number, folder: string): boolean {
	const quiet = { stdio: 'ignore' } as const;
	while (spawnSync('pg_isready', ['-q', '-h', '/var/run/postgresql'], quiet).status !== 0) {
		if (spawnSync(bin(major, 'pg_ctl'), ['-D', folder, 'status'], quiet).status !== 0) return false;
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
	}
	return true;
}

/** A clean stop: PostgreSQL writes everything to its files and archives its last changes. */
function stop() {
	if (!running) return;
	const { major, folder } = running;
	quietly(bin(major, 'pg_ctl'), ['-D', folder, '-w', '-t', '600', '-m', 'fast', 'stop']);
	running = null;
}

function sql(database: string, query: string): string[] {
	const args = ['-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-h', '/var/run/postgresql'];
	const out = execFileSync('psql', [...args, '-U', 'obur_admin', '-d', database], {
		input: query,
		encoding: 'utf8',
		maxBuffer: 256 * 1024 * 1024
	});
	return out.split('\n').filter((line) => line !== '');
}

const hasOburDatabase = () =>
	sql('postgres', "select 1 from pg_database where datname = 'obur'").length > 0;

/**
 * What must be the same after the conversion: every table's number of rows and contents, who owns it, its row-level
 * security, the sequences, and the roles. The checksum adds up each row's own, so the order of rows does not matter.
 */
export function fingerprint(): string[] {
	const roles = sql(
		'postgres',
		`select format('role %s: %s', rolname, concat_ws(' ', rolsuper, rolbypassrls, rolcreaterole, rolcreatedb,
			rolcanlogin, rolpassword is not null)) from pg_authid where rolname not like 'pg\\_%' order by 1`
	);
	if (!hasOburDatabase()) return roles;
	const contents = sql(
		'obur',
		`select format($$select format('table %%s: %%s rows, contents %%s', %L, count(*),
				coalesce(sum(('x' || substr(md5(one_row::text), 1, 15))::bit(60)::bigint), 0)) from only %s one_row;$$,
				c.oid::regclass, c.oid::regclass)
			from pg_class c join pg_namespace n on n.oid = c.relnamespace
			where c.relkind = 'r' and n.nspname not in ('pg_catalog', 'information_schema')
			order by c.oid::regclass::text \\gexec
		select format('rules %s: %s', c.oid::regclass, concat_ws(' ', c.relkind, pg_get_userbyid(c.relowner),
				c.relrowsecurity, c.relforcerowsecurity,
				(select count(*) from pg_policy p where p.polrelid = c.oid),
				(select count(*) from pg_constraint k where k.conrelid = c.oid and k.contype <> 'n'),
				(select count(*) from pg_trigger g where g.tgrelid = c.oid),
				(select count(*) from pg_index i where i.indrelid = c.oid and i.indisvalid)))
			from pg_class c join pg_namespace n on n.oid = c.relnamespace
			where c.relkind in ('r', 'p', 'v', 'm') and n.nspname not in ('pg_catalog', 'information_schema')
			order by 1;
		select format('sequence %s.%s: %s', schemaname, sequencename, last_value) from pg_sequences order by 1;
		select format('function %s: %s', p.oid::regprocedure, concat_ws(' ', pg_get_userbyid(p.proowner), p.prosecdef))
			from pg_proc p join pg_namespace n on n.oid = p.pronamespace
			where n.nspname not in ('pg_catalog', 'information_schema') and not exists (
				select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e') order by 1;`
	);
	return [...roles, ...contents];
}

/** An obur older than its database does not open (obur-init says so); then its database is not converted either. */
function newerThanThisObur(): boolean {
	if (!hasOburDatabase()) return false;
	if (sql('obur', "select to_regclass('public.schema_migrations') is not null")[0] !== 't')
		return false;
	const applied = Number(sql('obur', 'select count(*) from schema_migrations')[0]);
	const journal = JSON.parse(readFileSync('/app/drizzle/meta/_journal.json', 'utf8'));
	return applied > journal.entries.length;
}

function controlData(major: number, folder: string, field: string): string {
	const out = quietly(bin(major, 'pg_controldata'), [folder]);
	const line = out.split('\n').find((l) => l.startsWith(`${field}:`));
	if (!line) throw new Error(`pg_controldata does not say "${field}"`);
	return line.slice(field.length + 1).trim();
}

function folderBytes(folder: string): number {
	return Number(quietly('du', ['-s', '--block-size=1', folder]).split('\t')[0]);
}

const megabytes = (bytes: number) => `${Math.ceil(bytes / 1024 ** 2)} MB`;

/** Room for the copy and the new version's own files (measured about 40 MB, and its first WAL files). */
function checkSpace(folder: string) {
	const needed = folderBytes(folder) + 300 * 1024 ** 2;
	const disk = statfsSync(ROOT);
	const free = disk.bavail * disk.bsize;
	if (free < needed)
		throw new Error(
			`not enough free space in the data folder: ${megabytes(needed)} needed, ${megabytes(free)} free`
		);
}

/** Hard links save a second copy, but not every shared folder has them. */
function canLink(): boolean {
	const probe = join(WORK, 'probe');
	try {
		writeFileSync(probe, '');
		linkSync(probe, `${probe}-link`);
		return true;
	} catch {
		return false;
	} finally {
		rmSync(probe, { force: true });
		rmSync(`${probe}-link`, { force: true });
	}
}

function convert(from: number, to: number) {
	const live = home(from);
	const copy = join(WORK, 'old');
	const fresh = join(WORK, 'new');

	start(from, live, true);
	if (newerThanThisObur()) {
		log('this obur is older than its database: nothing is upgraded');
		return false;
	}
	log('taking a backup first');
	backupTool(live, 'pre-upgrade');
	// What still waits for the off-site copy belongs to the old version: once the copy has moved on, it is refused.
	backupTool(live, 'send-waiting');
	checkpoint('backed-up');
	const before = fingerprint();
	stop();
	if (controlData(from, live, 'Database cluster state') !== 'shut down')
		throw new Error('the database did not shut down cleanly');

	log('copying the database; the original stays as it is');
	// Shares the data instead of copying it on file systems that can.
	quietly('cp', ['-a', '--reflink=auto', live, copy]);
	checkpoint('copied');

	log(`converting the copy to PostgreSQL ${to}`);
	const checksums = controlData(from, live, 'Data page checksum version') !== '0';
	quietly(bin(to, 'initdb'), [
		...['-D', fresh, '-U', 'obur_admin', '--auth-local=peer', '--auth-host=scram-sha-256'],
		checksums ? '--data-checksums' : '--no-data-checksums'
	]);
	const access = '-c hba_file=/etc/obur/pg_hba.conf -c ident_file=/etc/obur/pg_ident.conf';
	quietly(
		bin(to, 'pg_upgrade'),
		[
			...['-b', dirname(bin(from, 'x')), '-B', dirname(bin(to, 'x')), '-d', copy, '-D', fresh],
			...['-U', 'obur_admin', '-o', access, '-O', access, canLink() ? '--link' : '--copy']
		],
		LOGS
	);
	const lineage = existsSync(join(live, LINEAGE)) ? readFileSync(join(live, LINEAGE), 'utf8') : '';
	const identifier = controlData(from, live, 'Database system identifier');
	writeFileSync(join(fresh, LINEAGE), `${lineage}${identifier}\n`, { mode: 0o600 });
	checkpoint('converted');

	log('checking the converted database against the original');
	start(to, fresh, false);
	const changed = differences(before, fingerprint());
	for (const line of changed.slice(0, 20)) log(`different ${line}`);
	if (changed.length) throw new Error('the converted database is not the same as the original');
	log(
		`the same in both: ${before.filter((line) => line.startsWith('table ')).length} tables, row by row`
	);
	checkpoint('checked');
	if (hasOburDatabase()) {
		const outdated = sql(
			'obur',
			`select format('alter extension %I update', name) from pg_available_extensions
				where installed_version is not null and installed_version <> default_version`
		);
		if (outdated.length) sql('obur', outdated.join(';\n'));
	}
	// The planner's statistics; without them the first searches would be slow.
	quietly(bin(to, 'vacuumdb'), [
		...['-h', '/var/run/postgresql', '-U', 'obur_admin', '--all', '--analyze-only', '--quiet']
	]);
	stop();

	log('taking a full backup of the converted database');
	start(to, fresh, true);
	backupTool(fresh, 'full-local');
	checkpoint('new-backed-up');
	stop();

	move(fresh, home(to));
	checkpoint('switched');
	return true;
}

/** Notes on the admin's Server page how the upgrade went, and asks for a check of the new backups. */
function record(from: number, to: number, ok: boolean) {
	backupTool(
		home(ok ? to : from),
		'upgrade-result',
		String(from),
		String(to),
		ok ? 'ok' : 'failed'
	);
}

function run(from: number, to: number): boolean {
	rmSync(WORK, { recursive: true, force: true });
	try {
		if (!existsSync(bin(from, 'postgres')))
			throw new Error(`this image has no PostgreSQL ${from} to convert from`);
		mkdirSync(LOGS, { recursive: true, mode: 0o700 });
		checkSpace(home(from));
		if (!convert(from, to)) return true;
	} catch (error) {
		log(`the upgrade failed: ${error instanceof Error ? error.message : String(error)}`);
		record(from, to, false);
		return false;
	} finally {
		try {
			stop();
		} catch {
			if (running)
				spawnSync(bin(running.major, 'pg_ctl'), ['-D', running.folder, '-m', 'immediate', 'stop']);
		}
		rmSync(WORK, { recursive: true, force: true });
	}
	// The new database is the live one from here: a problem now is not a failed upgrade, and the next start settles it.
	try {
		settle(to);
	} catch (error) {
		log(
			`the upgrade is done, but tidying up after it failed: ${error instanceof Error ? error.message : String(error)}`
		);
	}
	return true;
}

/**
 * Only the live database stays in its place. An older one beside it was upgraded (the container stopped between the
 * two renames, or this is the end of `run`): it is kept for a week. A newer one was left by going back to an older
 * obur and restoring a backup there: it may hold entries nothing else has, so it stays until the admin deletes it.
 */
function settle(live: number) {
	for (const name of readdirSync(ROOT)) {
		const major = Number(name);
		if (!/^\d+$/.test(name) || major === live || !existsSync(join(home(major), 'PG_VERSION')))
			continue;
		const now = stamp(new Date());
		if (major < live) {
			const aside = join(ROOT, `before-${live}-${now}`);
			move(home(major), aside);
			log(`the database from before the upgrade is kept at ${aside} for a week`);
			record(major, live, true);
		} else {
			const aside = join(ROOT, `unused-${major}-${now}`);
			move(home(major), aside);
			log(
				`a database of PostgreSQL ${major} that is no longer used was moved to ${aside}; delete it when you are sure`
			);
		}
	}
}

function tidy() {
	let check: { at: string; ok: boolean } | undefined;
	try {
		check = JSON.parse(readFileSync('/data/status/backup.json', 'utf8')).lastRestoreCheck;
	} catch {
		return;
	}
	for (const name of readdirSync(ROOT)) {
		const at = setAsideAt(name);
		if (!at || !mayRemove(at, new Date(), check)) continue;
		rmSync(join(ROOT, name), { recursive: true, force: true });
		log(
			`removed ${join(ROOT, name)}: a week has passed, and the backups made since were restored and read`
		);
	}
}

if (import.meta.main) {
	const [command, ...majors] = process.argv.slice(2);
	const [first, second] = majors.map(Number);
	if (command === 'run' && first && second) process.exitCode = run(first, second) ? 0 : 1;
	else if (command === 'settle' && first) settle(first);
	else if (command === 'tidy') tidy();
	else {
		console.error('usage: pg-upgrade.ts run <from> <to> | settle <live> | tidy');
		process.exitCode = 2;
	}
}
