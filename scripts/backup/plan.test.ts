import { describe, expect, test } from 'vitest';
import {
	afterBackup,
	backupDue,
	checkDue,
	holdsBackups,
	onlyRepository,
	parseInfo,
	scheduledType,
	type Settings,
	type Status
} from './plan';

const settings: Settings = {
	backupHour: 2,
	fullDay: 7,
	checkDay: 7,
	retrySeconds: 3600,
	retriesPerDay: 3
};
// Local times, as the server sees them. 2026-12-27 is a Sunday.
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);
const iso = (day: number, hour: number, minute = 0) => at(day, hour, minute).toISOString();
const nightly = (day: number, hour: number, repos: Record<string, boolean>): Status => ({
	lastScheduledBackupAt: iso(day, hour),
	lastBackup: {
		at: iso(day, hour),
		type: 'diff',
		ok: Object.values(repos).every(Boolean),
		repos,
		scheduled: true
	}
});
const due = (now: Date, status: Status, retries = 0, moved = false) =>
	backupDue(now, status, settings, retries, moved);

describe('the nightly backup', () => {
	test('a new installation is backed up at once, whatever the hour', () => {
		expect(due(at(23, 0), {})).toEqual({ do: 'nightly' });
		expect(due(at(23, 15), {})).toEqual({ do: 'nightly' });
	});

	test('runs once a day, after its hour', () => {
		const last = nightly(23, 2, { '1': true });
		expect(due(at(23, 23, 59), last)).toBeNull();
		expect(due(at(24, 1, 59), last)).toBeNull();
		expect(due(at(24, 2), last)).toEqual({ do: 'nightly' });
		// The server was off at night: at its next start.
		expect(due(at(26, 14), last)).toEqual({ do: 'nightly' });
	});

	test('a backup by hand or before an update does not replace it', () => {
		const status = nightly(23, 2, { '1': true });
		status.lastBackup = { ...status.lastBackup!, at: iso(24, 1), type: 'incr', scheduled: false };
		expect(due(at(24, 2), status)).toEqual({ do: 'nightly' });
	});

	test('a status file from before 2026-11-14, without the timer’s own time, still counts', () => {
		const { lastBackup } = nightly(24, 2, { '1': true });
		expect(due(at(24, 9), { lastBackup })).toBeNull();
		expect(due(at(25, 9), { lastBackup })).toEqual({ do: 'nightly' });
	});

	test('a repository moved to another PostgreSQL version is backed up at once', () => {
		expect(due(at(24, 1), nightly(24, 0, { '1': true }), 0, true)).toEqual({ do: 'nightly' });
	});

	test('is full on the weekly day', () => {
		expect(scheduledType(at(27, 2), settings)).toBe('full');
		expect(scheduledType(at(28, 2), settings)).toBe('diff');
	});
});

describe('a nightly backup that failed', () => {
	const failed = nightly(24, 2, { '1': true, '2': false });

	test('is tried again after an hour, only where it failed, three times that day', () => {
		expect(due(at(24, 2, 59), failed)).toBeNull();
		expect(due(at(24, 3), failed)).toEqual({ do: 'retry', repos: ['2'] });
		expect(due(at(24, 3), failed, 2)).toEqual({ do: 'retry', repos: ['2'] });
		expect(due(at(24, 3), failed, 3)).toBeNull();
	});

	test('waits for the next night after midnight', () => {
		expect(due(at(25, 1), failed)).toBeNull();
		expect(due(at(25, 2), failed, 3)).toEqual({ do: 'nightly' });
	});

	test('one by hand is not: the person sees its result', () => {
		const status = { ...failed, lastBackup: { ...failed.lastBackup!, scheduled: false } };
		expect(due(at(24, 9), status)).toBeNull();
	});
});

describe('the restore check', () => {
	const check = (now: Date, last?: string, asked = false, offsiteFull = false) =>
		checkDue(
			now,
			last ? { lastRestoreCheck: { at: last, ok: true, detail: '' } } : {},
			settings,
			asked,
			offsiteFull
		);

	test('runs once on its weekday, after the backup hour', () => {
		expect(check(at(26, 9))).toBeNull();
		expect(check(at(27, 1), iso(20, 2))).toBeNull();
		expect(check(at(27, 2), iso(20, 2))).toBe('all');
		expect(check(at(27, 9), iso(27, 2))).toBeNull();
	});

	test('runs at once after a restore, without an off-site copy that still waits for its backup', () => {
		expect(check(at(23, 0), iso(23, 0), true)).toBe('all');
		expect(check(at(23, 0), iso(23, 0), true, true)).toBe('local');
	});
});

describe('the status after a backup', () => {
	const run = { at: '2026-12-24T01:00:00Z', type: 'diff' as const, scheduled: true };

	test('a retry of one copy keeps the result of the other', () => {
		const status = nightly(24, 2, { '1': true, '2': false });
		status.lastSuccessfulBackupAt = 'before';
		const next = afterBackup(status, {
			...run,
			tried: { '2': true },
			earlier: { '1': true, '2': false },
			nightly: false
		});
		expect(next.lastBackup).toMatchObject({ ok: true, repos: { '1': true, '2': true } });
		expect(next.copies).toEqual({ '2': { at: run.at, ok: true } });
		// Only the local copy counts as the last good backup, and only the nightly run as the timer's.
		expect(next.lastSuccessfulBackupAt).toBe('before');
		expect(next.lastScheduledBackupAt).toBe(status.lastScheduledBackupAt);
	});

	test('the backup before an update keeps the warning about a failed off-site copy', () => {
		const next = afterBackup(
			{},
			{ ...run, tried: { '1': true }, earlier: { '2': false }, nightly: false }
		);
		expect(next.lastBackup).toMatchObject({ ok: false, repos: { '1': true, '2': false } });
		expect(next.lastSuccessfulBackupAt).toBe(run.at);
	});

	test('what others wrote in the file stays', () => {
		const databaseUpgrade = { at: '', from: 18, to: 19, ok: true };
		const next = afterBackup(
			{ databaseUpgrade },
			{ ...run, tried: { '1': false }, earlier: {}, nightly: true }
		);
		expect(next.databaseUpgrade).toEqual(databaseUpgrade);
		expect(next.lastSuccessfulBackupAt).toBeUndefined();
		expect(next.lastScheduledBackupAt).toBe(run.at);
	});
});

describe('pgBackRest', () => {
	test('identifiers keep every digit (they are larger than JavaScript numbers)', () => {
		const info = parseInfo(
			'[{"backup":[],"db":[{"id":1,"system-id":7723335549335007299,"version":"18"}],"status":{"code":2}}]'
		);
		expect(info?.db[0]['system-id']).toBe('7723335549335007299');
	});

	test('an unreadable off-site copy is never taken for an empty one', () => {
		const info = (code: number, backup: unknown[] = []) => ({ status: { code }, backup, db: [] });
		expect(holdsBackups(info(0, [{}]))).toBe('yes');
		expect(holdsBackups(info(1))).toBe('no');
		expect(holdsBackups(info(2))).toBe('no');
		expect(holdsBackups(info(99))).toBe('unreachable');
		expect(holdsBackups(null)).toBe('unreachable');
	});

	test('one repository alone sees nothing of the other', () => {
		const env = {
			PATH: '/bin',
			PGBACKREST_REPO1_PATH: '/data/backups',
			PGBACKREST_REPO1_BLOCK: 'y',
			PGBACKREST_REPO2_PATH: '/obur',
			PGBACKREST_REPO2_TYPE: 's3'
		};
		expect(onlyRepository(env, 'local')).toEqual({
			PATH: '/bin',
			PGBACKREST_REPO1_PATH: '/data/backups',
			PGBACKREST_REPO1_BLOCK: 'y'
		});
		expect(onlyRepository(env, 'offsite')).toEqual({
			PATH: '/bin',
			PGBACKREST_REPO1_PATH: '/obur',
			PGBACKREST_REPO1_TYPE: 's3'
		});
	});
});
