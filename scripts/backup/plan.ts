// What the backup timer does now: pure decisions from the time, the settings and the status file, so that every rule can
// be tested without a container. scripts/backup/tool.ts carries them out.
import type { BackupStatusFile } from '../../src/lib/shared/backup-health.ts';

/** The status file (/data/status/backup.json) with the fields that only the backup tool itself reads. */
export interface Status extends Omit<BackupStatusFile, 'lastBackup'> {
	lastBackup?: NonNullable<BackupStatusFile['lastBackup']> & { scheduled?: boolean };
	/** The timer's own last run: a backup by hand or before an upgrade doesn't replace tonight's. */
	lastScheduledBackupAt?: string;
	copies?: Record<string, { at: string; ok: boolean }>;
	updatedAt?: string;
}

export interface Settings {
	/** The hour (0-23) after which the nightly backup runs. */
	backupHour: number;
	/** Weekdays from 1 (Monday) to 7 (Sunday). */
	fullDay: number;
	checkDay: number;
	/** A scheduled backup that failed is tried again after this long, a few times a day. */
	retrySeconds: number;
	retriesPerDay: number;
}

export type BackupType = 'full' | 'diff' | 'incr';
export type BackupPlan = { do: 'nightly' } | { do: 'retry'; repos: string[] } | null;

/** Dates are compared in the server's time zone; the status file's times are UTC. */
const localDay = (at: Date) => `${at.getFullYear()}-${at.getMonth() + 1}-${at.getDate()}`;
const weekday = (at: Date) => at.getDay() || 7;
const isToday = (iso: string | undefined, now: Date) =>
	!!iso && localDay(new Date(iso)) === localDay(now);

/** Full on the weekly full day, otherwise the changes since it (pgBackRest makes a full one if there is none). */
export const scheduledType = (now: Date, settings: Settings): BackupType =>
	weekday(now) === settings.fullDay ? 'full' : 'diff';

export function backupDue(
	now: Date,
	status: Status,
	settings: Settings,
	/** Retries since the last nightly backup. */
	retries: number,
	/** The local repository moved to another PostgreSQL version and has no full backup of it yet. */
	localFullNeeded: boolean
): BackupPlan {
	// Older status files have only lastBackup.
	const last = status.lastScheduledBackupAt ?? status.lastBackup?.at;
	// A new installation is backed up straight away rather than at night.
	if (!last || localFullNeeded) return { do: 'nightly' };
	if (!isToday(last, now)) return now.getHours() >= settings.backupHour ? { do: 'nightly' } : null;
	const backup = status.lastBackup;
	if (!backup || backup.ok || !backup.scheduled || retries >= settings.retriesPerDay) return null;
	const failed = Object.keys(backup.repos).filter((repo) => !backup.repos[repo]);
	const since = (now.getTime() - new Date(backup.at).getTime()) / 1000;
	return failed.length && since >= settings.retrySeconds ? { do: 'retry', repos: failed } : null;
}

/** Which copies to restore and read now: a backup nobody has restored is not yet a backup. */
export function checkDue(
	now: Date,
	status: Status,
	settings: Settings,
	/** A restore or a PostgreSQL upgrade asked for a check at the next look. */
	asked: boolean,
	offsiteFullNeeded: boolean
): 'all' | 'local' | null {
	// Not the off-site copy while it still waits for this database's full backup: it would only fail.
	if (asked) return offsiteFullNeeded ? 'local' : 'all';
	if (weekday(now) !== settings.checkDay || now.getHours() < settings.backupHour) return null;
	return isToday(status.lastRestoreCheck?.at, now) ? null : 'all';
}

/** The status after a backup run. `tried` are the repositories of this run; `earlier` the results kept of the others. */
export function afterBackup(
	status: Status,
	run: {
		at: string;
		/** `none`: the repository could not be used, so no backup was taken. */
		type: BackupType | 'none';
		tried: Record<string, boolean>;
		earlier: Record<string, boolean>;
		scheduled: boolean;
		nightly: boolean;
	}
): Status {
	const repos = { ...run.earlier, ...run.tried };
	const copies = { ...status.copies };
	for (const [repo, ok] of Object.entries(run.tried)) copies[repo] = { at: run.at, ok };
	return {
		...status,
		lastBackup: {
			at: run.at,
			type: run.type,
			// The shown result covers every repository; success is the local copy's.
			ok: Object.values(repos).every(Boolean),
			repos,
			scheduled: run.scheduled
		},
		copies,
		...(run.tried['1'] ? { lastSuccessfulBackupAt: run.at } : {}),
		...(run.nightly ? { lastScheduledBackupAt: run.at } : {})
	};
}

/** pgBackRest's `info` as this tool needs it. */
export interface RepositoryInfo {
	status: { code: number };
	backup: unknown[];
	db: { 'system-id': string }[];
}

/** The identifiers are 64-bit numbers, which JSON.parse would round: they are read as text. */
export function parseInfo(json: string): RepositoryInfo | null {
	const stanzas = JSON.parse(json.replace(/("system-id"\s*:\s*)(\d+)/g, '$1"$2"'));
	const first = stanzas[0];
	return first ? { status: first.status, backup: first.backup ?? [], db: first.db ?? [] } : null;
}

/** Whether a repository without a local database holds something to restore. */
export function holdsBackups(info: RepositoryInfo | null): 'yes' | 'no' | 'unreachable' {
	if (!info) return 'unreachable';
	if (info.backup.length) return 'yes';
	// 1: no stanza; 2: a stanza with no usable backup. Anything else but 0 is an error reading it.
	return info.status.code === 1 || info.status.code === 2 ? 'no' : 'unreachable';
}

/** The environment for pgBackRest with only one repository, whose number is only configuration. */
export function onlyRepository(
	env: Record<string, string | undefined>,
	which: 'local' | 'offsite'
): Record<string, string | undefined> {
	const only = { ...env };
	for (const name of Object.keys(env)) {
		const drop = which === 'local' ? 'PGBACKREST_REPO2_' : 'PGBACKREST_REPO1_';
		if (name.startsWith(drop)) delete only[name];
	}
	if (which === 'offsite')
		for (const [name, value] of Object.entries(env))
			if (name.startsWith('PGBACKREST_REPO2_')) {
				delete only[name];
				only[name.replace('PGBACKREST_REPO2_', 'PGBACKREST_REPO1_')] = value;
			}
	return only;
}
