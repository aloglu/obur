import { apiAs, choose, createFood, expect, signedInAs, test } from './fixtures.ts';

test('a typed sentence becomes items to confirm, logged together and undone together', async ({
	page
}, testInfo) => {
	const tag = testInfo.project.name.replace(/[^a-z]/gi, '');
	await signedInAs(page, `Ece ${tag}`);
	await createFood(page, {
		name: `Tahıllı Ekmek ${tag}`,
		brand: 'Fırıncı',
		basis: '100g',
		nutrients: [{ code: 'energy_kcal', value: 250, qualifier: 'reported' }],
		servings: [{ name: 'dilim', amount: 30, unit: 'g' }]
	});
	await page.goto('/log');

	await page.getByRole('button', { name: 'Type it' }).click();
	const sheet = page.getByRole('dialog', { name: 'Type what you ate' });
	await expect(sheet.getByLabel('You typed')).toBeFocused();
	await sheet
		.getByLabel('You typed')
		.fill(`kahvaltıda iki dilim tahıllı ekmek ${tag} ve iki bardak su`);
	const bread = sheet.getByRole('region', { name: `Fırıncı Tahıllı Ekmek ${tag}` });
	// A compact row; tapping it opens the amount and unit.
	await expect(bread).toContainText('150'); // 2 × 30 g at 250 kcal per 100 g
	await expect(bread).toContainText('2 dilim (30 g) · Breakfast');
	await bread.getByRole('button', { name: /^Edit / }).click();
	await expect(bread.getByRole('button', { name: /^Unit: dilim \(30 g\)/ })).toBeVisible();
	await expect(sheet.getByRole('region', { name: 'Water' }).getByLabel('Water (ml)')).toHaveValue(
		'400'
	);
	await expect(sheet.getByRole('radio', { name: 'Breakfast' })).toBeChecked();

	// A vague amount must be filled in before anything can be logged.
	await sheet
		.getByLabel('You typed')
		.fill(`kahvaltıda biraz tahıllı ekmek ${tag} ve iki bardak su`);
	await expect(sheet).toContainText('How much? Enter an amount.');
	await expect(sheet.getByRole('button', { name: /^Log 2 to/ })).toBeDisabled();
	await expect(sheet.getByLabel('Amount')).toHaveCount(1); // the row it replaced has slid away
	await sheet.getByLabel('Amount').fill('2');
	await choose(sheet, 'Unit', 'dilim (30 g)');
	await sheet.getByRole('button', { name: /^Log 2 to/ }).click();

	const toast = page.getByRole('status');
	await expect(toast).toContainText('Logged 2 items');
	await expect(page.getByRole('region', { name: 'Breakfast' })).toContainText('150');
	await expect(page.getByRole('region', { name: 'Water' })).toContainText('400 ml');
	await toast.getByRole('button', { name: 'Undo' }).click();
	await expect(page.getByRole('region', { name: 'Breakfast' }).getByRole('listitem')).toHaveCount(
		0
	);
	await expect(page.getByRole('region', { name: 'Water' })).toContainText('0 ml');
});

test('a fraction of a container and a portion named by its own word (owner report 2026-11-09)', async ({
	page
}, testInfo) => {
	const tag = testInfo.project.name.replace(/[^a-z]/gi, '');
	await signedInAs(page, `Mert ${tag}`);
	await createFood(page, {
		name: `Ricotta Peyniri ${tag}`,
		brand: null,
		basis: '100g',
		nutrients: [{ code: 'energy_kcal', value: 150, qualifier: 'reported' }],
		servings: [{ name: 'Container', amount: 300, unit: 'g' }]
	});
	await createFood(page, {
		name: `Oat Drink ${tag}`,
		brand: null,
		basis: '100ml',
		nutrients: [{ code: 'energy_kcal', value: 50, qualifier: 'reported' }],
		servings: [{ name: 'Cup', amount: 240, unit: 'ml' }]
	});
	await page.goto('/log');
	await page.getByRole('button', { name: 'Type it' }).click();
	const sheet = page.getByRole('dialog', { name: 'Type what you ate' });
	await sheet
		.getByLabel('You typed')
		.fill(`I ate 1/3s of a container of ricotta peyniri ${tag} and 2 cups of oat drink ${tag}`);
	const ricotta = sheet.getByRole('region', { name: `Ricotta Peyniri ${tag}` });
	await expect(ricotta).toContainText('0.33 Container (300 g)');
	const oat = sheet.getByRole('region', { name: `Oat Drink ${tag}` });
	await expect(oat).toContainText('240'); // 2 × 240 ml at 50 kcal per 100 ml
	await expect(oat).toContainText('2 Cup (240 ml)');
});

test('a third of a container counts as a third, not 0.33', async ({ page }, testInfo) => {
	// A third is a third: 150 kcal, not 148.5 from the field's 0.33 (fixed 2026-11-20).
	const tag = testInfo.project.name.replace(/[^a-z]/gi, '');
	await signedInAs(page, `Üçte ${tag}`);
	await createFood(page, {
		name: `Ricotta Peyniri ${tag}`,
		brand: null,
		basis: '100g',
		nutrients: [{ code: 'energy_kcal', value: 150, qualifier: 'reported' }],
		servings: [{ name: 'Container', amount: 300, unit: 'g' }]
	});
	await page.goto('/log');
	await page.getByRole('button', { name: 'Type it' }).click();
	const sheet = page.getByRole('dialog', { name: 'Type what you ate' });
	await sheet.getByLabel('You typed').fill(`1/3 of a container of ricotta peyniri ${tag}`);
	const ricotta = sheet.getByRole('region', { name: `Ricotta Peyniri ${tag}` });
	await expect(ricotta).toContainText('150 kcal', { timeout: 5000 });
	// And it is saved as a third.
	await sheet.getByRole('button', { name: /^Log 1 to/ }).click();
	await expect(sheet).toBeHidden();
	const date = await page.evaluate(() => new Date().toLocaleDateString('en-CA'));
	const day = await apiAs<{ entries: { nutrients: { energy_kcal?: { value: number } } }[] }>(
		page,
		'GET',
		`/api/v1/diary/${date}`
	);
	expect(day.entries.map((e) => Math.round(e.nutrients.energy_kcal!.value))).toEqual([150]);
});

test('weight, calories-only and a curated food with a bare count', async ({ page }, testInfo) => {
	await signedInAs(page, `Kaan ${testInfo.project.name}`);
	await page.goto('/log');
	await page.getByRole('button', { name: 'Type it' }).click();
	const sheet = page.getByRole('dialog', { name: 'Type what you ate' });
	await sheet.getByLabel('You typed').fill('bugün 80,5 kiloydum');
	await expect(sheet.getByLabel('Weight (kg)')).toHaveValue('80.5');
	// Change the sentence: a curated banana and a calories-only snack.
	await sheet.getByLabel('You typed').fill('bir muz ve 120 kcal snack');
	const banana = sheet.getByRole('region', { name: 'Banana' });
	await expect(banana).toContainText('105');
	await expect(banana).not.toContainText('Which one?'); // found through its Turkish alias, so no question
	await banana.getByRole('button', { name: /^Edit / }).click();
	await expect(banana.getByRole('button', { name: /^Unit: medium/ })).toBeVisible();
	await expect(
		sheet.getByRole('region', { name: 'Calories only' }).getByLabel('Calories (kcal)')
	).toHaveValue('120');
	await sheet.getByRole('button', { name: /^Log 2 to/ }).click();
	await expect(page.getByRole('status')).toContainText('Logged 2 items');
	await expect(page.getByRole('region', { name: 'Snacks' })).toContainText('Banana');
});

test('the meal follows the sentence, and goes back when the meal word goes', async ({
	page
}, testInfo) => {
	await signedInAs(page, `Öğün ${testInfo.project.name}`);
	await page.goto('/log?meal=lunch');
	await page.getByRole('button', { name: 'Type it' }).click();
	const sheet = page.getByRole('dialog', { name: 'Type what you ate' });
	const text = sheet.getByLabel('You typed');
	await expect(sheet.getByRole('radio', { name: 'Lunch' })).toBeChecked();
	await text.fill('300 kcal for dinner');
	await expect(sheet.getByRole('radio', { name: 'Dinner' })).toBeChecked();
	await text.fill('300 kcal');
	await expect(sheet.getByRole('radio', { name: 'Lunch' })).toBeChecked();
	// A meal tapped is remembered once the text stops naming one.
	await sheet.getByRole('radio', { name: 'Snacks' }).click();
	await text.fill('300 kcal for dinner');
	await expect(sheet.getByRole('radio', { name: 'Dinner' })).toBeChecked();
	await text.fill('300 kcal');
	await expect(sheet.getByRole('radio', { name: 'Snacks' })).toBeChecked();
	await sheet.getByRole('button', { name: 'Log 1 to Snacks' }).click();
	await expect(page.getByRole('region', { name: 'Snacks' })).toContainText('300');
});

test('without a connection Type it says it needs one, and reads the sentence once it is back', async ({
	page,
	context
}, testInfo) => {
	await signedInAs(page, `Yolda ${testInfo.project.name}`);
	await page.goto('/log');
	await page.waitForLoadState('networkidle');
	await page.getByRole('button', { name: 'Type it' }).click();
	await context.setOffline(true);
	const sheet = page.getByRole('dialog', { name: 'Type what you ate' });
	await sheet.getByLabel('You typed').fill('iki yumurta');
	const notice = sheet.getByText('Reading a sentence needs a connection.');
	await expect(notice).toBeVisible();

	// Back online, the sentence is read after all.
	await context.setOffline(false);
	await page.evaluate(() => dispatchEvent(new Event('online')));
	await expect(notice).toBeHidden();
});

test('Recent is always on the Log screen and fits above the tab bar', async ({
	page
}, testInfo) => {
	test.skip(!testInfo.project.name.includes('phone'), 'The tab bar is the phone’s');
	await signedInAs(page, `Son ${testInfo.project.name}`);
	for (let i = 0; i < 8; i++) {
		await createFood(page, {
			name: `Yemek ${i}`,
			basis: '100g',
			nutrients: [{ code: 'energy_kcal', value: 100, qualifier: 'reported' }]
		});
	}
	await page.goto('/log');
	await expect(page.getByRole('region', { name: 'Recent' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Type it' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Speak' })).toBeVisible();
});

test('a food with one unit has it chosen, so a count alone is enough', async ({
	page
}, testInfo) => {
	const name = `Tekbirim ${testInfo.project.name}`;
	await signedInAs(page, `Birim ${testInfo.project.name}`);
	await createFood(page, {
		name,
		basis: '100g',
		nutrients: [{ code: 'energy_kcal', value: 200, qualifier: 'reported' }]
	});
	await page.goto('/log');
	await page.getByRole('button', { name: 'Type it' }).click();
	const sheet = page.getByRole('dialog', { name: 'Type what you ate' });
	await sheet.getByLabel('You typed').fill(`50 g ${name}`);
	await expect(sheet.getByRole('region', { name }).getByLabel('Amount')).toHaveValue('50');
	await expect(sheet).not.toContainText('Choose a unit');
	await expect(sheet.getByRole('button', { name: /^Log 1 to/ })).toBeEnabled();
});

test('a loose match asks which one, and a food not found offers a way out', async ({
	page
}, testInfo) => {
	const tag = testInfo.project.name.replace(/\W/g, '');
	await signedInAs(page, `Belirsiz ${testInfo.project.name}`);
	for (const name of [`Karpuzlu${tag}`, `Karpuzcuk${tag}`]) {
		await createFood(page, {
			name,
			basis: '100g',
			nutrients: [{ code: 'energy_kcal', value: 100, qualifier: 'reported' }]
		});
	}
	await page.goto('/log');
	await page.getByRole('button', { name: 'Type it' }).click();
	const sheet = page.getByRole('dialog', { name: 'Type what you ate' });

	// A misspelling: the top match is only typo-tolerant, so it asks, and logging waits for the answer.
	await sheet.getByLabel('You typed').fill(`100 g karpuzlu${tag}x for snacks`);
	await expect(sheet).toContainText('Not sure. Which one?');
	await expect(
		sheet.getByRole('button', { name: 'Choose the item marked ? first' })
	).toBeDisabled();
	await expect(sheet.getByRole('button', { name: /Something else/ })).toBeVisible();
	await sheet.getByRole('button', { name: new RegExp(`^Karpuzlu${tag}`) }).click();
	await expect(sheet).not.toContainText('Not sure');
	await expect(sheet.getByRole('button', { name: 'Log 1 to Snacks' })).toBeEnabled();

	// Nothing like it: three ways out, and it doesn't hold the rest back.
	await sheet.getByLabel('You typed').fill('qqqqzzzz ve 120 kcal snack');
	await expect(sheet).toContainText('Not in your foods yet');
	await expect(sheet.getByRole('button', { name: 'Create it as food' })).toBeVisible();
	await expect(sheet.getByRole('button', { name: 'Search your foods' })).toBeVisible();
	await sheet.getByRole('button', { name: 'Log calories only' }).click();
	await sheet.getByLabel('Calories (kcal)').first().fill('300');
	await expect(sheet.getByRole('button', { name: 'Log 2 to Snacks' })).toBeEnabled();
});

test('a food not found is left out when logging, and the toast says so', async ({
	page
}, testInfo) => {
	await signedInAs(page, `Eksik ${testInfo.project.name}`);
	await page.goto('/log');
	await page.getByRole('button', { name: 'Type it' }).click();
	const sheet = page.getByRole('dialog', { name: 'Type what you ate' });
	await sheet.getByLabel('You typed').fill('qqqqzzzz ve 120 kcal snack');
	await sheet.getByRole('button', { name: 'Log 1 to Snacks' }).click();
	await expect(page.getByRole('status')).toContainText('wasn’t logged'.replace('’', "'"));
	await expect(page.getByRole('region', { name: 'Snacks' })).toContainText('120');
});

test('a food picked and its unit stay when more items are typed (owner report 2026-12-25)', async ({
	page
}, testInfo) => {
	const tag = testInfo.project.name.replace(/\W/g, '');
	await signedInAs(page, `Kalan ${testInfo.project.name}`);
	for (const [name, energy] of [
		[`Yaylam${tag}`, 100],
		[`Yaylama${tag}`, 200],
		[`Karpuz${tag}`, 30]
	] as const) {
		await createFood(page, {
			name,
			basis: '100g',
			nutrients: [{ code: 'energy_kcal', value: energy, qualifier: 'reported' }],
			servings: [{ name: 'Package', amount: 250, unit: 'g' }]
		});
	}
	await page.goto('/log');
	await page.getByRole('button', { name: 'Type it' }).click();
	const sheet = page.getByRole('dialog', { name: 'Type what you ate' });
	const text = sheet.getByLabel('You typed');
	const typed = `1 yaylam${tag}x`;
	await text.fill(typed);
	await sheet.getByRole('button', { name: new RegExp(`^Yaylama${tag}`) }).click();
	const picked = sheet.getByRole('region', { name: `Yaylama${tag}` });
	// The row slides open to ask for a unit; a menu opened while it moves closes again.
	await expect(picked.getByLabel('Amount')).toBeVisible();
	await page.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)));
	await choose(picked, 'Unit', 'Package (250 g)');
	await expect(picked).toContainText('1 Package (250 g)');

	// A name with no number after the comma is a new item, not part of the picked food's name.
	await text.press('End');
	await text.pressSequentially(`, karpuz${tag}`);
	const second = sheet.getByRole('region', { name: `Karpuz${tag}` });
	await expect(second).toBeVisible();
	await expect(picked).toContainText('1 Package (250 g)');
	await expect(sheet).not.toContainText('Not sure');

	// The next item has a number, and the first one's own amount changes: the food and unit stay.
	await text.fill(`3 yaylam${tag}x, karpuz${tag}, 120 kcal snack`);
	await expect(picked).toContainText('3 Package (250 g)');
	await expect(sheet.getByRole('region', { name: 'Calories only' })).toBeVisible();
	await expect(picked).toContainText('1500'); // 3 × 250 g at 200 kcal per 100 g
	await expect(sheet).not.toContainText('Not sure');

	// Other words are another food: it asks again.
	await text.fill(`3 karpuz${tag}x`);
	await expect(sheet).toContainText('Not sure. Which one?');
	await expect(picked).toBeHidden();
});

test('an item removed with X stays away while more is typed (2026-12-25)', async ({
	page
}, testInfo) => {
	await signedInAs(page, `Silinen ${testInfo.project.name}`);
	await page.goto('/log');
	await page.getByRole('button', { name: 'Type it' }).click();
	const sheet = page.getByRole('dialog', { name: 'Type what you ate' });
	const text = sheet.getByLabel('You typed');
	const quick = sheet.getByRole('region', { name: 'Calories only' });
	await text.fill('1 banana, 120 kcal snack');
	await expect(quick).toBeVisible();
	await sheet.getByRole('button', { name: 'Remove Calories only' }).click();
	await expect(quick).toBeHidden();
	await text.fill('1 banana, 120 kcal snack, 2 glasses of water');
	await expect(sheet.getByRole('region', { name: 'Water' })).toBeVisible();
	await expect(quick).toBeHidden();

	// Said twice, removed once: one is left. Said differently, it is wanted after all.
	await text.fill('1 banana, 120 kcal snack, 2 glasses of water, 120 kcal snack');
	await expect(quick).toHaveCount(1);
	await text.fill('1 banana, 130 kcal snack');
	await expect(quick).toHaveCount(1);
	await expect(quick).toContainText('130');

	// A comma after a removed food starts a new item, so the two never become one.
	await sheet.getByRole('button', { name: 'Remove Banana' }).click();
	await text.fill('1 banana, whole milk');
	await expect(sheet.getByRole('region', { name: /milk/i })).toBeVisible();
	await expect(sheet.getByRole('region', { name: /banana/i })).toBeHidden();
});

test('an item already saved does not come back when another one failed (2026-12-25)', async ({
	page
}, testInfo) => {
	test.skip(testInfo.project.name !== 'desktop-chromium', 'needs Chromium request routing');
	await signedInAs(page, `Yarım ${testInfo.project.name}`);
	await page.goto('/log');
	await page.getByRole('button', { name: 'Type it' }).click();
	const sheet = page.getByRole('dialog', { name: 'Type what you ate' });
	const text = sheet.getByLabel('You typed');
	const water = '**/api/v1/body/water';
	await page
		.context()
		.route(water, (route) =>
			route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"error"}' })
		);
	await text.fill('120 kcal snack, 2 glasses of water');
	await sheet.getByRole('button', { name: /^Log 2 to/ }).click();
	await expect(sheet).toContainText('Some items could not be saved');
	await expect(sheet.getByRole('region', { name: 'Calories only' })).toBeHidden();

	await page.context().unroute(water);
	await text.fill('120 kcal snack, 2 glasses of water, 200 kcal');
	await expect(sheet.getByRole('region', { name: 'Calories only' })).toHaveCount(1);
	await sheet.getByRole('button', { name: /^Log 2 to/ }).click();
	await expect(sheet).toBeHidden();
	const date = await page.evaluate(() => new Date().toLocaleDateString('en-CA'));
	const day = await apiAs<{ entries: { nutrients: { energy_kcal?: { value: number } } }[] }>(
		page,
		'GET',
		`/api/v1/diary/${date}`
	);
	expect(day.entries.map((e) => e.nutrients.energy_kcal!.value).sort()).toEqual([120, 200]);
});

test('Create it as food makes the food on top, then logs it with everything else kept', async ({
	page
}, testInfo) => {
	await signedInAs(page, `Yeni ${testInfo.project.name}`);
	// A made-up word per browser, kept to this account, so no other test can find it.
	const word = testInfo.project.name === 'phone-webkit' ? 'jjwwkkvv' : 'jjwwkkdd';
	await page.goto('/log');
	await page.getByRole('button', { name: 'Type it' }).click();
	const sheet = page.getByRole('dialog', { name: 'Type what you ate' });
	await sheet.getByLabel('You typed').fill(`200 g ${word} ve 120 kcal snack`);
	await expect(sheet).toContainText('Not in your foods yet');
	await sheet.getByRole('button', { name: 'Create it as food' }).click();

	// The form opens over the sheet with the name that was said; the page stays where it was.
	const form = page.getByRole('dialog', { name: 'New food' });
	await expect(form.getByLabel('Name', { exact: true })).toHaveValue(word);
	await expect(page).toHaveURL(/\/log/);
	await form.getByRole('textbox', { name: /^Energy kcal/ }).fill('150');
	await form.getByRole('button', { name: 'Save food' }).click();
	await expect(form).toBeHidden();

	// Back in the sheet: the typed text, the calories-only item and the 200 g are all still there.
	await expect(sheet.getByLabel('You typed')).toHaveValue(`200 g ${word} ve 120 kcal snack`);
	await expect(sheet).not.toContainText('Not in your foods yet');
	await expect(sheet.getByRole('button', { name: 'Log 2 to Snacks' })).toBeEnabled();
	await sheet.getByRole('button', { name: 'Log 2 to Snacks' }).click();
	const snacks = page.getByRole('region', { name: 'Snacks' });
	await expect(snacks).toContainText(word);
	await expect(snacks).toContainText('300'); // 200 g at 150 kcal per 100 g
	await expect(snacks).toContainText('120');
});

test('a match that ignores some of the words asks, so a food cannot drop out unnoticed', async ({
	page
}, testInfo) => {
	const tag = testInfo.project.name.replace(/\W/g, '');
	await signedInAs(page, `Virgül ${testInfo.project.name}`);
	await createFood(page, {
		name: `Yumurtam${tag}`,
		basis: '100g',
		nutrients: [{ code: 'energy_kcal', value: 150, qualifier: 'reported' }]
	});
	await page.goto('/log');
	await page.getByRole('button', { name: 'Type it' }).click();
	const sheet = page.getByRole('dialog', { name: 'Type what you ate' });
	await sheet.getByLabel('You typed').fill(`100 g yumurtam${tag}, karpuz`);
	await expect(sheet).toContainText('Not sure. Which one?');
	await expect(sheet).toContainText(`yumurtam${tag} karpuz?`);
});

test('Create it as food hands back a food the person already has when the name is corrected to it', async ({
	page
}, testInfo) => {
	const word = testInfo.project.name === 'phone-webkit' ? 'zzqqvvmm' : 'zzqqvvdd';
	// Not a typo of the food's name either: two letters more would be (docs/design.md, "Search rule").
	const unknown = testInfo.project.name === 'phone-webkit' ? 'kpwfjtnb' : 'kpwfjtnc';
	await signedInAs(page, `Düzelten ${testInfo.project.name}`);
	await createFood(page, {
		name: `Ayran ${word}`,
		brand: 'Sütaş',
		basis: '100ml',
		nutrients: [{ code: 'energy_kcal', value: 36, qualifier: 'reported' }]
	});
	await page.goto('/log');
	await page.getByRole('button', { name: 'Type it' }).click();
	const sheet = page.getByRole('dialog', { name: 'Type what you ate' });
	await sheet.getByLabel('You typed').fill(`200 ml ${unknown}`);
	await sheet.getByRole('button', { name: 'Create it as food' }).click();
	const form = page.getByRole('dialog', { name: 'New food' });
	await form.getByLabel('Name', { exact: true }).fill(`ayran ${word}`);
	await form.getByLabel('Brand (optional)').fill('SUTAS');
	await form.getByRole('button', { name: 'Save food' }).click();
	await form
		.getByRole('region', { name: 'Already in your foods' })
		.getByRole('button', { name: 'Use this one' })
		.click();
	await expect(form).toBeHidden();
	await expect(sheet).not.toContainText('Not in your foods yet');
	// The 200 ml from the sentence carries over to the food (regression: it asked for a unit again).
	await expect(sheet).not.toContainText('Choose a unit');
	await sheet.getByRole('button', { name: /^Log 1 to/ }).click();
	await expect(page.getByRole('main')).toContainText(`Ayran ${word}`);
	await expect(page.getByRole('main')).toContainText('72'); // 200 ml at 36 kcal per 100 ml
});
