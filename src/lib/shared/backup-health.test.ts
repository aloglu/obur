import { describe, expect, it } from 'vitest';
import { assessBackups, needsAttention, type BackupStatusFile } from './backup-health.ts';

const now = new Date('2026-10-29T12:00:00Z');
const healthy: BackupStatusFile = {
	offsiteConfigured: true,
	lastBackup: {
		at: '2026-10-29T00:00:00Z',
		type: 'diff',
		ok: true,
		repos: { '1': true, '2': true }
	},
	lastSuccessfulBackupAt: '2026-10-29T00:00:00Z',
	archive: {
		lastArchivedAt: '2026-10-29T11:58:00Z',
		failedCount: 2,
		lastFailedAt: '2026-10-20T00:00:00Z'
	},
	lastRestoreCheck: { at: '2026-10-25T01:00:00Z', ok: true, detail: 'fine' },
	lastOffsiteRestoreCheck: { at: '2026-10-25T01:05:00Z', ok: true, detail: 'fine' }
};

describe('assessBackups', () => {
	it('reports nothing when backups, archiving, off-site and the restore check are fine', () => {
		expect(assessBackups(healthy, now, true).problems).toEqual([]);
	});

	it('warns plainly when there is no off-site copy', () => {
		expect(assessBackups({ ...healthy, offsiteConfigured: false }, now, true).problems).toEqual([
			'no_offsite'
		]);
	});

	it('points an admin to a database upgrade that failed, until one succeeds', () => {
		const upgrade = { at: '2026-10-29T10:00:00Z', from: 18, to: 19 };
		const failed = assessBackups(
			{ ...healthy, databaseUpgrade: { ...upgrade, ok: false } },
			now,
			true
		);
		expect(failed.problems).toEqual(['database_upgrade_failed']);
		expect(needsAttention(failed)).toBe(true);
		const done = { ...healthy, databaseUpgrade: { ...upgrade, ok: true } };
		expect(assessBackups(done, now, true).problems).toEqual([]);
	});

	it('flags missed, failed and partly failed backups', () => {
		const stale = { ...healthy, lastSuccessfulBackupAt: '2026-10-27T12:00:00Z' };
		expect(assessBackups(stale, now, true).problems).toContain('backup_stale');
		const offsite = {
			...healthy,
			lastBackup: { ...healthy.lastBackup!, ok: false, repos: { '1': true, '2': false } }
		};
		expect(assessBackups(offsite, now, true).problems).toEqual(['offsite_failed']);
		const none = { ...healthy, lastSuccessfulBackupAt: undefined, lastBackup: undefined };
		expect(assessBackups(none, now, true).problems).toContain('no_backup');
	});

	it('flags archiving that is failing now, not a failure that has since recovered', () => {
		const failing = {
			...healthy,
			archive: { ...healthy.archive!, lastFailedAt: '2026-10-29T11:59:00Z' }
		};
		expect(assessBackups(failing, now, true).problems).toEqual(['archive_failing']);
	});

	it('flags changes waiting too long to be archived, but not an idle database (A12)', () => {
		const archive = { ...healthy.archive!, waiting: 3, oldestWaitingAt: '2026-10-29T11:20:00Z' };
		expect(assessBackups({ ...healthy, archive }, now, true).problems).toEqual(['archive_behind']);
		const recent = { ...archive, oldestWaitingAt: '2026-10-29T11:50:00Z' };
		expect(assessBackups({ ...healthy, archive: recent }, now, true).problems).toEqual([]);
		// Nothing written for days: nothing waits, nothing to warn about.
		const idle = {
			...healthy.archive!,
			lastArchivedAt: '2026-10-20T00:00:00Z',
			waiting: 0,
			oldestWaitingAt: null
		};
		expect(assessBackups({ ...healthy, archive: idle }, now, true).problems).toEqual([]);
	});

	it('flags a scheduler that stopped looking at the time (A12)', () => {
		const alive = { ...healthy, scheduler: { at: '2026-10-29T11:55:00Z', everySeconds: 600 } };
		expect(assessBackups(alive, now, true).problems).toEqual([]);
		const stopped = { ...healthy, scheduler: { at: '2026-10-29T11:00:00Z', everySeconds: 600 } };
		expect(assessBackups(stopped, now, true).problems).toEqual(['scheduler_stopped']);
	});

	it('flags a failed or overdue restore check', () => {
		const failed = { ...healthy, lastRestoreCheck: { ...healthy.lastRestoreCheck!, ok: false } };
		expect(assessBackups(failed, now, true).problems).toEqual(['restore_check_failed']);
		const overdue = { ...healthy, lastRestoreCheck: undefined };
		expect(assessBackups(overdue, now, true).problems).toEqual(['restore_check_stale']);
	});

	it('flags an off-site copy that has never been restored, or failed to restore', () => {
		const never = { ...healthy, lastOffsiteRestoreCheck: undefined };
		expect(assessBackups(never, now, true).problems).toEqual(['offsite_restore_stale']);
		const failed = {
			...healthy,
			lastOffsiteRestoreCheck: { ...healthy.lastOffsiteRestoreCheck!, ok: false }
		};
		expect(assessBackups(failed, now, true).problems).toEqual(['offsite_restore_failed']);
		// Without an off-site copy, only the plain warning about that.
		const local = { ...never, offsiteConfigured: false };
		expect(assessBackups(local, now, true).problems).toEqual(['no_offsite']);
	});

	it('distinguishes an installation without backups from a missing status file', () => {
		expect(assessBackups(null, now, false).problems).toEqual(['not_configured']);
		expect(assessBackups(null, now, true).problems).toEqual(['no_status']);
	});

	it('says when the off-site copy is behind or has lost changes, without touching the local verdict', () => {
		const waiting = (oldestAt: string, gapAt: string | null = null) =>
			assessBackups({ ...healthy, offsiteQueue: { waiting: 4, oldestAt, gapAt } }, now, true)
				.problems;
		// A short outage is not a warning.
		expect(waiting('2026-10-29T11:30:00Z')).toEqual([]);
		expect(waiting('2026-10-29T09:00:00Z')).toEqual(['offsite_behind']);
		expect(waiting('2026-10-29T09:00:00Z', '2026-10-29T10:00:00Z')).toEqual(['offsite_gap']);
		const drained = { waiting: 0, oldestAt: null, gapAt: null };
		expect(assessBackups({ ...healthy, offsiteQueue: drained }, now, true).problems).toEqual([]);
	});
});

describe('needsAttention', () => {
	const marked = (status: BackupStatusFile | null, deployed = true) =>
		needsAttention(assessBackups(status, now, deployed));

	it('is quiet when all is fine, without an off-site copy, and in development', () => {
		expect(marked(healthy)).toBe(false);
		expect(marked({ ...healthy, offsiteConfigured: false })).toBe(false);
		expect(marked(null, false)).toBe(false);
	});

	it('waits for the first restore check of a new installation, not for a later one', () => {
		expect(
			marked({ ...healthy, lastRestoreCheck: undefined, lastOffsiteRestoreCheck: undefined })
		).toBe(false);
		const old = { at: '2026-10-10T01:00:00Z', ok: true, detail: 'fine' };
		expect(marked({ ...healthy, lastRestoreCheck: old })).toBe(true);
		expect(marked({ ...healthy, lastOffsiteRestoreCheck: old })).toBe(true);
	});

	it('speaks up for a missed backup, a failed first check and a status it cannot read', () => {
		expect(marked({ ...healthy, lastSuccessfulBackupAt: '2026-10-27T12:00:00Z' })).toBe(true);
		const failed = { at: '2026-10-29T01:00:00Z', ok: false, detail: 'no' };
		expect(marked({ ...healthy, lastRestoreCheck: failed })).toBe(true);
		expect(marked(null)).toBe(true);
	});
});
