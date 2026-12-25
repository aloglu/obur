// Typed (and spoken) entries: the pure parser's proposals matched to the person's foods and portions. Proposes only;
// the client shows everything for confirmation and saves through the ordinary create endpoints.
import {
	parseEntry,
	portionNamed,
	proposeForFood,
	type ParsedUnit
} from '#lib/server/modules/nl-parser/index.ts';
import { addDays, localDate } from '#lib/shared/diary-rules.ts';
import type { EntryItem, ParsedEntry, SaidUnit } from '#lib/shared/entry-types.ts';
import { catalog } from './catalog.ts';
import { diary } from './diary.ts';
import { goals } from './goals.ts';
import { toKg } from '#lib/shared/weight-convert.ts';

const said = (u: ParsedUnit | null): SaidUnit => (!u ? null : u.kind === 'count' ? u.word : u.kind);

/** ISO weekday (1 = Monday) of a YYYY-MM-DD date. */
const isoWeekday = (date: string) => ((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;

type FoodProposal = Extract<ReturnType<typeof parseEntry>['items'][number], { kind: 'food' }>;

/**
 * "2 cups milk", "3 scoops whey": a number whose next word the parser doesn't know as a unit. If the other words find
 * a food on their own and that food has a portion with this name (singular or plural), the word is the portion;
 * otherwise it stays part of the food's name ("2 protein bars").
 */
async function portionFirst(userId: string, p: FoodProposal, recent: string[]) {
	if (p.amount === null || p.unit?.kind !== 'count' || p.unit.word !== null) return null;
	const all = p.text.split(' ');
	// Two words first ("yemek kaşığı zeytinyağı"), then one ("3 scoops whey").
	for (const size of [2, 1]) {
		if (all.length <= size) continue;
		const word = all.slice(0, size).join(' ');
		// Only a whole match is used here, so no typo pass (Gemini audit 2, H09).
		const candidates = await catalog.searchFoodsLoose(
			userId,
			all.slice(size).join(' '),
			5,
			recent,
			false
		);
		if (!candidates[0] || candidates[0].loose) continue;
		const food = await catalog.getFood(userId, candidates[0].id);
		if (food && portionNamed(word, food)) return { candidates, food, word };
	}
	return null;
}

/**
 * `at`: when the words were said or typed. "Yesterday" counts from then, so a recording made before midnight and
 * understood after it (a slow add-on, Try again later) keeps its day (2026-11-21 audit, A25).
 * `settled`: the words of items the person already chose a food for in the sheet (nl-parser, `splitItems`).
 */
export async function understandEntry(
	userId: string,
	text: string,
	viewed: string,
	zone: string,
	at: Date = new Date(),
	settled: readonly string[] = []
): Promise<ParsedEntry> {
	const today = localDate(at, zone);
	const parsed = parseEntry(text, isoWeekday(today), settled);
	const date =
		parsed.daysAgo !== null ? addDays(today, -parsed.daysAgo) : viewed <= today ? viewed : today;
	const needsFoods = parsed.items.some((i) => i.kind === 'food');
	const recent = needsFoods ? await diary.recentFoodIds(userId, 50) : [];
	const measures = parsed.items.some((i) => i.kind === 'water')
		? await catalog.householdMeasures()
		: [];

	// Each item on its own, at the same time: one slow search no longer holds up the others (Gemini audit 2, H09).
	const items = await Promise.all(
		parsed.items.map(async (p): Promise<EntryItem> => {
			if (p.kind === 'food') {
				const named = await portionFirst(userId, p, recent);
				const candidates =
					named?.candidates ?? (await catalog.searchFoodsLoose(userId, p.text, 5, recent));
				const food =
					named?.food ?? (candidates[0] ? await catalog.getFood(userId, candidates[0].id) : null);
				const proposed = food
					? proposeForFood(p.amount, p.unit, food, named?.word)
					: { unit: null, amount: p.amount };
				return {
					kind: 'food',
					text: p.text,
					candidates,
					food,
					amount: proposed.amount,
					unit: proposed.unit,
					said: said(p.unit),
					vague: p.vague
				};
			} else if (p.kind === 'water') {
				// A glass is the seeded "su bardağı" household measure; a bottle has no stated size, so it is asked.
				const glass = measures.find((m) => m.code === 'su_bardagi');
				const ml =
					p.amount === null
						? null
						: p.unit?.kind === 'ml'
							? p.amount
							: p.unit?.kind === 'count' && p.unit.word === 'glass' && glass
								? p.amount * glass.ml
								: null;
				return {
					kind: 'water',
					ml: ml === null ? null : Math.round(ml * 10) / 10,
					amount: p.amount,
					said: said(p.unit)
				};
			} else if (p.kind === 'weight') {
				// No unit said: the person's own (Units). Kilograms either way, as stored.
				const unit = p.unit ?? (await goals.preferences(userId)).preferences.weightUnit;
				return { kind: 'weight', kg: toKg(p.value, unit) };
			}
			return p;
		})
	);
	return { heard: text, date, meal: parsed.meal, items };
}
