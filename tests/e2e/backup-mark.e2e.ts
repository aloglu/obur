// A backup problem reaches an admin on every page: a dot on More and a warning on its Server row (owner, 2026-12-25).
import { NO_ADDONS } from '../../playwright.config.ts';
import { expect, signedInAs, test } from './fixtures.ts';

test('an admin sees that backups have a problem, and More leads to why', async ({
	page
}, testInfo) => {
	await signedInAs(page, `Yedek ${testInfo.project.name}`, 'admin');
	await page.goto(`${NO_ADDONS}/`);
	const more = page.getByRole('navigation').getByRole('link', { name: /^More/ });
	await expect(more).toHaveAccessibleName(/^More\s?Backup problem$/);
	await expect(more.getByTestId('more-dot')).toBeVisible();
	await more.click();
	const server = page.getByRole('link', { name: /^Server/ });
	await expect(server).toContainText('Backup problem');
	await server.click();
	await expect(page.getByText('The last backup is more than a day and a half old.')).toBeVisible();
});

test('a member sees nothing of it, and an admin nothing while there is no problem', async ({
	page
}, testInfo) => {
	await signedInAs(page, `Üye ${testInfo.project.name}`);
	await page.goto(`${NO_ADDONS}/more`);
	await expect(page.getByRole('link', { name: 'Settings' })).toBeVisible();
	await expect(page.getByText('Backup problem')).toHaveCount(0);
	await expect(page.getByTestId('more-dot')).toHaveCount(0);
	// Not even in what the server sends.
	expect(await (await page.request.get(`${NO_ADDONS}/more`)).text()).not.toContain(
		'backupProblem:true'
	);

	await signedInAs(page, `Sorunsuz ${testInfo.project.name}`, 'admin');
	await page.goto('/more');
	await expect(page.getByRole('link', { name: 'Server' })).toBeVisible();
	await expect(page.getByTestId('more-dot')).toHaveCount(0);
});
