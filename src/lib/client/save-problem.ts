// What a failed save says when the server gave no reason of its own: the connection, or something else.
import { m } from '#lib/paraglide/messages.js';
import { NoConnection } from './api.ts';

export const saveProblem = (e: unknown): string =>
	e instanceof NoConnection ? m.save_no_connection() : m.error_generic();
