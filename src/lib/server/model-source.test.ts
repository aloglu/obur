import { describe, expect, it, vi } from 'vitest';
import { expectedSource, requestSource } from './model-source.ts';

describe('requestSource', () => {
	it('keeps a server-only request on the server, never the person’s provider', async () => {
		const normal = vi.fn(async () => 'openai' as const);
		expect(await requestSource(true, true, normal, null)).toBe('server');
		// The add-on was removed after the page offered the server: the request fails, nothing goes out.
		expect(await requestSource(true, false, normal, 'openai')).toBe('local_missing');
		expect(normal).not.toHaveBeenCalled();
	});

	it('uses the person’s usual choice when it is what the page showed', async () => {
		expect(await requestSource(false, true, async () => 'openai', 'openai')).toBe('openai');
		expect(await requestSource(false, true, async () => 'server', 'server')).toBe('server');
		expect(await requestSource(false, false, async () => null, 'server')).toBeNull();
	});

	// 2026-12-13 review: a sheet opened with the server's add-on, then the person chose their key on another device.
	it('refuses when the choice changed after the page opened, so nothing goes to a company it did not name', async () => {
		expect(await requestSource(false, true, async () => 'openai', 'server')).toBe('changed');
		expect(await requestSource(false, true, async () => 'openrouter', 'openai')).toBe('changed');
		// Back to the server: the page still named a company, so the person is told too.
		expect(await requestSource(false, true, async () => 'server', 'openai')).toBe('changed');
	});

	it('lets a page without the check reach only the server’s add-on', async () => {
		expect(await requestSource(false, true, async () => 'server', null)).toBe('server');
		expect(await requestSource(false, true, async () => 'openai', null)).toBe('changed');
	});
});

describe('expectedSource', () => {
	it('reads only the known sources', () => {
		expect(expectedSource('openai')).toBe('openai');
		expect(expectedSource('openrouter')).toBe('openrouter');
		expect(expectedSource('server')).toBe('server');
		expect(expectedSource(null)).toBeNull();
		expect(expectedSource('OpenAI')).toBeNull();
		expect(expectedSource('')).toBeNull();
	});
});
