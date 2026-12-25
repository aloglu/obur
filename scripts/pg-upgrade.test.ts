import { expect, test } from 'vitest';
import { differences, KEEP_MS, mayRemove, setAsideAt, stamp } from './pg-upgrade';

const at = new Date(2027, 1, 11, 9, 30, 5);
const after = (ms: number) => new Date(at.getTime() + ms);
const checked = (ms: number, ok = true) => ({ at: after(ms).toISOString(), ok });

test('only a database kept from before an upgrade has a date to be removed by', () => {
	expect(setAsideAt(`before-19-${stamp(at)}`)).toEqual(at);
	for (const other of ['18', '19', 'upgrade', `unused-19-${stamp(at)}`, 'before-19-20270211'])
		expect(setAsideAt(other)).toBeNull();
});

test('the old database stays for a week, and longer until a newer backup was restored and read', () => {
	const hour = 3600_000;
	expect(mayRemove(at, after(KEEP_MS - hour), checked(hour))).toBe(false);
	expect(mayRemove(at, after(KEEP_MS), checked(hour))).toBe(true);
	expect(mayRemove(at, after(KEEP_MS), checked(-hour))).toBe(false);
	expect(mayRemove(at, after(KEEP_MS), checked(hour, false))).toBe(false);
	expect(mayRemove(at, after(5 * KEEP_MS), undefined)).toBe(false);
});

test('a conversion that lost, added or changed anything is noticed', () => {
	const before = ['table foods: 3 rows, contents 12', 'role obur_app: f'];
	expect(differences(before, [...before].reverse())).toEqual([]);
	expect(differences(before, ['table foods: 2 rows, contents 9', 'role obur_app: f'])).toEqual([
		'before: table foods: 3 rows, contents 12',
		'after: table foods: 2 rows, contents 9'
	]);
});
