// Rules for judging backup health from the database container's status file. Pure, so they can be tested.

export interface BackupStatusFile {
	offsiteConfigured?: boolean;
	lastBackup?: { at: string; type: string; ok: boolean; repos: Record<string, boolean> };
	lastSuccessfulBackupAt?: string;
	archive?: {
		lastArchivedAt: string | null;
		failedCount: number;
		lastFailedAt: string | null;
		/** Finished WAL files not archived yet, and since when the oldest waits (absent before 2026-11-21). */
		waiting?: number;
		oldestWaitingAt?: string | null;
	};
	/** The scheduler's last look at the time, and how often it looks (absent before 2026-11-21). */
	scheduler?: { at: string; everySeconds: number };
	/** The last PostgreSQL major upgrade of the database (scripts/pg-upgrade.ts); absent when there was none. */
	databaseUpgrade?: { at: string; from: number; to: number; ok: boolean };
	lastRestoreCheck?: { at: string; ok: boolean; detail: string };
	/** The same check restoring from the off-site copy (when one is configured). */
	lastOffsiteRestoreCheck?: { at: string; ok: boolean; detail: string };
	/**
	 * Changes kept back for the off-site store while it cannot be reached (the local copy never waits for it).
	 * `gapAt`: the wait outgrew its limit and was dropped, so the off-site copy misses changes until its next backup.
	 */
	offsiteQueue?: { waiting: number; oldestAt: string | null; gapAt: string | null };
}

export type BackupProblem =
	| 'not_configured'
	| 'no_status'
	| 'no_backup'
	| 'backup_stale'
	| 'backup_failed'
	| 'offsite_failed'
	| 'offsite_behind'
	| 'offsite_gap'
	| 'archive_failing'
	| 'archive_behind'
	| 'scheduler_stopped'
	| 'database_upgrade_failed'
	| 'restore_check_failed'
	| 'restore_check_stale'
	| 'offsite_restore_failed'
	| 'offsite_restore_stale'
	| 'no_offsite';

export interface BackupReport {
	problems: BackupProblem[];
	lastSuccessfulBackupAt: string | null;
	lastRestoreCheckAt: string | null;
	offsiteConfigured: boolean;
	lastOffsiteRestoreCheckAt: string | null;
}

const HOUR = 3600_000;
/** A nightly backup that is over a day and a half old has been missed. */
export const BACKUP_MAX_AGE_MS = 36 * HOUR;
/** The weekly restore check, with a day of slack. */
export const RESTORE_CHECK_MAX_AGE_MS = 8 * 24 * HOUR;
/** A store that answers again within the hour is not worth a warning. */
export const OFFSITE_BEHIND_MAX_AGE_MS = HOUR;
/** Changes are archived within minutes (archive_timeout is 5); half an hour waiting means the archive is stuck. */
export const ARCHIVE_BEHIND_MAX_AGE_MS = HOUR / 2;
/** The scheduler looks every few minutes; three missed looks (at least half an hour) mean it has stopped. */
export const schedulerMaxAgeMs = (everySeconds: number) =>
	Math.max(HOUR / 2, 3 * everySeconds * 1000);

export function assessBackups(
	status: BackupStatusFile | null,
	now: Date,
	deployed: boolean
): BackupReport {
	const problems: BackupProblem[] = [];
	const age = (iso: string | null | undefined) =>
		iso ? now.getTime() - new Date(iso).getTime() : Infinity;
	if (!deployed) problems.push('not_configured');
	else if (!status) problems.push('no_status');
	else {
		if (!status.lastSuccessfulBackupAt) problems.push('no_backup');
		else if (age(status.lastSuccessfulBackupAt) > BACKUP_MAX_AGE_MS) problems.push('backup_stale');
		if (status.lastBackup && !status.lastBackup.repos['1']) problems.push('backup_failed');
		if (status.offsiteConfigured && status.lastBackup && status.lastBackup.repos['2'] === false)
			problems.push('offsite_failed');
		const queue = status.offsiteConfigured ? status.offsiteQueue : undefined;
		if (queue?.gapAt) problems.push('offsite_gap');
		else if (queue && queue.waiting > 0 && age(queue.oldestAt) > OFFSITE_BEHIND_MAX_AGE_MS)
			problems.push('offsite_behind');
		const archive = status.archive;
		// Failing now: the latest failure is newer than the latest success.
		if (archive?.lastFailedAt && age(archive.lastFailedAt) < age(archive.lastArchivedAt))
			problems.push('archive_failing');
		else if (archive?.waiting && age(archive.oldestWaitingAt) > ARCHIVE_BEHIND_MAX_AGE_MS)
			problems.push('archive_behind');
		if (
			status.scheduler &&
			age(status.scheduler.at) > schedulerMaxAgeMs(status.scheduler.everySeconds)
		)
			problems.push('scheduler_stopped');
		if (status.databaseUpgrade?.ok === false) problems.push('database_upgrade_failed');
		if (status.lastRestoreCheck && !status.lastRestoreCheck.ok)
			problems.push('restore_check_failed');
		else if (age(status.lastRestoreCheck?.at) > RESTORE_CHECK_MAX_AGE_MS)
			problems.push('restore_check_stale');
		if (!status.offsiteConfigured) problems.push('no_offsite');
		else if (status.lastOffsiteRestoreCheck && !status.lastOffsiteRestoreCheck.ok)
			problems.push('offsite_restore_failed');
		else if (age(status.lastOffsiteRestoreCheck?.at) > RESTORE_CHECK_MAX_AGE_MS)
			problems.push('offsite_restore_stale');
	}
	return {
		problems,
		lastSuccessfulBackupAt: status?.lastSuccessfulBackupAt ?? null,
		lastRestoreCheckAt: status?.lastRestoreCheck?.at ?? null,
		offsiteConfigured: !!status?.offsiteConfigured,
		lastOffsiteRestoreCheckAt: status?.lastOffsiteRestoreCheck?.at ?? null
	};
}

/**
 * Whether the app points an admin to Server (the warning on More's Server row and the dot on the More tab; owner,
 * 2026-12-25). Not for what is the installation's choice (no off-site copy) or was never due yet: a new installation
 * waits up to a week for its first restore check. The Server page states those too.
 */
export function needsAttention(report: BackupReport): boolean {
	return report.problems.some((p) => {
		if (p === 'not_configured' || p === 'no_offsite') return false;
		if (p === 'restore_check_stale') return report.lastRestoreCheckAt !== null;
		if (p === 'offsite_restore_stale') return report.lastOffsiteRestoreCheckAt !== null;
		return true;
	});
}
