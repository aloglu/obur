// Makes the README's picture (assets/readme/screens.png) from the real screens with invented data. Not a test: it runs only
// when asked, after a change to one of these screens:
//   OBUR_README_PICTURE=1 npm run test:e2e -- --project=phone-webkit --no-deps readme-picture.e2e.ts
import { randomUUID } from 'node:crypto';
import { apiAs, createFood, losingToward, signedInAs, test } from './fixtures.ts';
test.skip(!process.env.OBUR_README_PICTURE, 'makes a picture (OBUR_README_PICTURE=1)');

test('the README picture', async ({ page }) => {
	const id = await signedInAs(page, 'Alex');
	await losingToward(id, 70);
	await page.setViewportSize({ width: 390, height: 800 });
	await page.goto('/log');
	const zone = 'UTC';
	const day = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
	const foods: [string, string, number, number, number, number, number][] = [
		['Oatmeal with berries', 'breakfast', 320, 112, 4, 17, 2.4],
		['Chicken salad', 'lunch', 350, 125, 13, 5, 5.5],
		['Greek yogurt', 'snacks', 170, 73, 9.9, 3.9, 1.9],
		['Nut and seed bar', 'snacks', 40, 480, 14, 38, 28]
	];
	const send = async (path: string, body: Record<string, unknown>) => {
		await apiAs(page, 'POST', path, body);
	};
	for (const [name, meal, grams, kcal, protein, carbs, fat] of foods) {
		const foodId = await createFood(page, {
			name,
			basis: '100g',
			nutrients: Object.entries({
				energy_kcal: kcal,
				protein,
				carbohydrate_excl_fibre: carbs,
				fat,
				saturated_fat: fat / 3,
				sugars: carbs / 2,
				fibre: 2,
				salt: 0.2
			}).map(([code, value]) => ({
				code,
				value: Math.round(value * 10) / 10,
				qualifier: 'reported'
			})),
			servings: [
				{
					name: name.startsWith('Nut') ? 'bar' : 'bowl',
					amount: name.startsWith('Nut') ? 40 : 300,
					unit: 'g'
				}
			]
		});
		await send('/api/v1/diary/entries', {
			id: randomUUID(),
			kind: 'food',
			date: day(0),
			meal,
			zone,
			foodId,
			amount: grams,
			unit: { kind: 'mass', unit: 'g' }
		});
	}
	for (let n = 60; n >= 0; n -= 3)
		await send('/api/v1/body/weight', {
			id: randomUUID(),
			date: day(n),
			zone,
			value: Math.round((74.2 + n * 0.055 + Math.sin(n) * 0.35) * 10) / 10
		});
	await send('/api/v1/body/water', { id: randomUUID(), date: day(0), zone, value: 1250 });
	const shots: string[] = [];
	const shot = async () => {
		await page.addStyleTag({ content: '[role=status]{display:none!important}' });
		await page.waitForTimeout(1200); // charts and the sheet settle
		shots.push((await page.screenshot()).toString('base64'));
	};
	await page.goto('/');
	await shot();
	await page.goto('/log');
	await page.getByRole('button', { name: 'Type it' }).click();
	const sheet = page.getByRole('dialog', { name: 'Type what you ate' });
	await sheet
		.getByLabel('You typed')
		.fill('1 bowl of oatmeal with berries, 1 banana and 2 glasses of water for breakfast');
	await sheet.getByRole('region', { name: 'Water' }).waitFor();
	await shot();
	await page.goto('/progress');
	await shot();

	// Side by side on a transparent ground, so it suits GitHub's light and dark pages.
	await page.setViewportSize({ width: 2500, height: 1660 });
	await page.goto('about:blank');
	await page.setContent(
		`<body style="margin:0;background:none;display:flex;gap:50px;padding:28px">${shots
			.map(
				(s) =>
					`<img src="data:image/png;base64,${s}" style="width:780px;border-radius:56px;box-shadow:0 0 0 2px #d9d2c8">`
			)
			.join('')}</body>`
	);
	await page.screenshot({
		path: 'assets/readme/screens.png',
		omitBackground: true,
		scale: 'css'
	});
});
