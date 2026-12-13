import { json } from '@sveltejs/kit';
import * as v from 'valibot';
import { readJson, respond } from '#lib/server/http.ts';
import { AuthError } from '#lib/server/modules/auth/index.ts';
import { portability } from '#lib/server/portability.ts';
import type { RequestHandler } from './$types';

/**
 * POST /api/v1/admin/deletions-copied {accountIds}: the admin copied these deleted-account entries off the server
 * (Server → Backups → Copy list), so the page stops asking for a new copy. Any admin session, like reading the list:
 * it changes no one's data, and asking for a passkey at each copy would make copying less likely (2026-12-13 review).
 */
export const POST: RequestHandler = ({ request, locals }) =>
	respond(async () => {
		const session = locals.session!;
		if (session.kind !== 'normal' || session.role !== 'admin') throw new AuthError('forbidden');
		const body = await readJson(
			request,
			v.object({ accountIds: v.pipe(v.array(v.pipe(v.string(), v.uuid())), v.maxLength(10_000)) })
		);
		return json({ marked: await portability.markDeletionsCopied(session.userId, body.accountIds) });
	});
