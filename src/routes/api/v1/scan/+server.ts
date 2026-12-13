import { json } from '@sveltejs/kit';
import { readBody } from '#lib/server/http.ts';
import { expectedSource } from '#lib/server/model-source.ts';
import { MAX_IMAGE_BYTES, ScanFailure, scanLabel } from '#lib/server/scan.ts';
import type { RequestHandler } from './$types';

const STATUS = {
	off: 404,
	limited: 429,
	too_large: 413,
	decode_failed: 422,
	busy: 503,
	unavailable: 503,
	source_changed: 409,
	key_missing: 409,
	key_refused: 502,
	no_credit: 502,
	provider_busy: 503,
	provider_unavailable: 503
} as const;

/**
 * POST /api/v1/scan with a label photo as the body (image/jpeg, image/png or image/webp). Returns the label's values
 * as a proposal to check and save; writes nothing. The photo is not kept. `?via=server`: this photo goes to the server's
 * own add-on even when the person chose their key. `?expect=<server|openai|openrouter>`: what the page showed would
 * read it; when the person's choice changed since, the answer is `source_changed` and the photo goes nowhere.
 */
export const POST: RequestHandler = async ({ request, locals, url }) => {
	const image = await readBody(request, MAX_IMAGE_BYTES);
	if (!image) return json({ error: 'too_large' }, { status: 413 });
	try {
		const started = performance.now();
		const result = await scanLabel(
			locals.session!.userId,
			image,
			url.searchParams.get('via') === 'server',
			expectedSource(url.searchParams.get('expect'))
		);
		return json({ ...result, totalMs: Math.round(performance.now() - started) });
	} catch (e) {
		if (e instanceof ScanFailure)
			return json(e.ahead === undefined ? { error: e.code } : { error: e.code, ahead: e.ahead }, {
				status: STATUS[e.code]
			});
		throw e;
	}
};
