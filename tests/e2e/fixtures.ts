// Test-runner fixtures that write directly to the disposable e2e database. They create a person and a session
// row, then hand the browser the session cookie: nothing in the application changes, so no login bypass ships.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test as base, type Locator, type Page } from '@playwright/test';
import postgres from 'postgres';
import { e2eEnv } from '../../playwright.config.ts';

/**
 * Waits until the page's script runs. The browser's `load` comes first, and a tap before the script runs does nothing
 * (seen on a busy phone WebKit: the button took focus and did not open). Only obur's own pages wait: the connection
 * page, an API answer or a file has no app to start.
 */
export async function hydrated(page: Page): Promise<void> {
	await page.waitForFunction(
		() =>
			document.documentElement.hasAttribute('data-hydrated') ||
			!document.body?.hasAttribute('data-sveltekit-preload-data')
	);
}

/** Playwright's `test`, whose page waits for the app after each page load and reload. */
export const test = base.extend({
	page: async ({ page }, use) => {
		const goto = page.goto.bind(page);
		const reload = page.reload.bind(page);
		page.goto = async (...args) => {
			const response = await goto(...args);
			await hydrated(page);
			return response;
		};
		page.reload = async (...args) => {
			const response = await reload(...args);
			await hydrated(page);
			return response;
		};
		await use(page);
	}
});
export { expect } from '@playwright/test';

const sql = postgres(e2eEnv.DATABASE_MIGRATOR_URL, { max: 2, onnotice: () => {} });

export async function signedInAs(
	page: Page,
	displayName: string,
	role: 'admin' | 'member' = 'member'
): Promise<string> {
	const userId = randomUUID();
	const token = randomBytes(32).toString('base64url');
	await sql`insert into users (id, display_name, role) values (${userId}, ${displayName}, ${role})`;
	await sql`insert into sessions (user_id, token_hash, expires_at)
		values (${userId}, ${createHash('sha256').update(token).digest('hex')}, now() + interval '1 day')`;
	// The browser's time zone as the app would store it on first load. Without it, that first load refreshes the
	// page's data, and a test that navigates at that moment sees the refresh's fallback reload cancel its navigation.
	const zone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
	await page.context().addCookies([
		{
			name: 'obur_session',
			value: token,
			url: e2eEnv.PUBLIC_ORIGIN,
			httpOnly: true,
			sameSite: 'Lax'
		},
		{
			name: 'obur_zone',
			value: encodeURIComponent(zone),
			url: e2eEnv.PUBLIC_ORIGIN,
			sameSite: 'Lax'
		}
	]);
	return userId;
}

/** A new session for an existing person, as when they sign in again in another browser (test setup only). */
export async function signedInAgain(page: Page, userId: string): Promise<void> {
	const token = randomBytes(32).toString('base64url');
	await sql`insert into sessions (user_id, token_hash, expires_at)
		values (${userId}, ${createHash('sha256').update(token).digest('hex')}, now() + interval '1 day')`;
	await page.context().addCookies([
		{
			name: 'obur_session',
			value: token,
			url: e2eEnv.PUBLIC_ORIGIN,
			httpOnly: true,
			sameSite: 'Lax'
		}
	]);
}

/** The texts of a person's day notes (read only, to check what was saved for whom). */
export async function notesOf(userId: string): Promise<string[]> {
	const rows = await sql`select text from day_notes where user_id = ${userId}`;
	return rows.map((r) => r.text as string);
}

/** How many rows of one kind a person has, in the trash or not (read only, to check a save counted once). */
export async function rowCount(
	table: 'water_entries' | 'weight_entries' | 'activity_entries' | 'diary_entries',
	userId: string
): Promise<number> {
	const [row] = await sql`select count(*)::int as n from ${sql(table)} where user_id = ${userId}`;
	return row.n as number;
}

/** Makes every session of a person's look as if their last passkey check was long ago (test setup only). */
export async function staleSessions(userId: string): Promise<void> {
	await sql`update sessions set verified_at = now() - interval '1 day' where user_id = ${userId}`;
}

/** Calls the app's API as the signed-in browser user, with the Origin header the CSRF check requires. */
export async function apiAs<T>(
	page: Page,
	method: 'POST' | 'GET' | 'PUT' | 'PATCH',
	path: string,
	data?: unknown
): Promise<T> {
	const response = await page.request.fetch(path, {
		method,
		data,
		headers: { origin: e2eEnv.PUBLIC_ORIGIN }
	});
	if (!response.ok())
		throw new Error(`${method} ${path}: ${response.status()} ${await response.text()}`);
	return (await response.json()) as T;
}

/** Creates a food of the signed-in person's through the API and returns its ID. */
export async function createFood(page: Page, food: Record<string, unknown>): Promise<string> {
	const { id } = await apiAs<{ id: string }>(page, 'POST', '/api/v1/foods', {
		food: { brand: null, servings: [], ...food }
	});
	return id;
}

/** The label scan edit counts saved with the person's food of this name (test inspection only). */
export async function scanEditsFor(foodName: string) {
	const [row] =
		await sql`select e.proposed, e.changed, e.removed, e.added, e.basis_known, e.basis_changed
		from label_scan_edits e join foods f on f.id = e.food_id where f.name = ${foodName}`;
	return row;
}

/** An adult with a calculated target losing toward `goalKg`, so weight achievements apply (test setup only). */
export async function losingToward(userId: string, goalKg: number) {
	await sql`insert into profiles (user_id, birth_date, sex, height_cm) values (${userId}, '1990-01-01', 'female', 170)`;
	await sql`insert into goal_versions (user_id, effective_from, mode, base_burn_kcal, deficit_kcal, goal_weight_kg,
		inputs, calculation_version) values (${userId}, '2025-01-01', 'calculated', 2500, 700, ${goalKg}, '{}', 'e2e')`;
}

/** Picks a choice from a field's menu (docs/ui.md, "Choices"). */
export async function choose(
	scope: Page | Locator,
	field: string | RegExp,
	option: string | RegExp
): Promise<void> {
	const name = typeof field === 'string' ? new RegExp(`^${field}:`) : field;
	await scope.getByRole('button', { name }).click();
	await scope.getByRole('option', { name: option, exact: typeof option === 'string' }).click();
}

/**
 * The confirmation at the bottom of the screen. Not `getByRole('status')` alone after logging from a food's sheet:
 * between midnight and 4:00 the sheet's "Did you mean yesterday?" has that role too, until the sheet has closed.
 */
export const toastOf = (page: Page): Locator => page.getByRole('status').locator('.toast');

/** Calories alone are one tap from a search that finds nothing (docs/ui.md, "Logging"). */
export async function openCaloriesOnly(page: Page): Promise<void> {
	await page.getByRole('searchbox').fill('zzzz');
	await page.getByRole('button', { name: 'Log calories only' }).click();
}

/** Removes an entry's calorie value, as an imported entry without one has (review screenshots only). */
export async function withoutCalories(entryId: string): Promise<void> {
	await sql`update diary_entries set nutrients = nutrients - 'energy_kcal' where id = ${entryId}`;
}
