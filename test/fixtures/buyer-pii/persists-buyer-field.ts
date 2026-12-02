/**
 * Self-check fixture: the file the buyer personal data gate MUST report.
 *
 * Nothing here is part of the app. It exists so that
 * `test/checkNoBuyerPii.test.ts` can prove the gate knows how to go red — a gate
 * that is only ever run against a clean tree is indistinguishable from a gate
 * pointed at the wrong directory, or one whose vocabulary never matches anything.
 *
 * Three findings on purpose, one for each way a buyer field can become durable,
 * because they are caught by different halves of the gate:
 *
 *   1. a fifth key smuggled into the record handed to the session store's
 *      `put()` — the record that lands in a file named after the shop domain;
 *   2. a buyer object serialised straight to disk with `writeFileSync`, which is
 *      what "just dump it for debugging" looks like six months later;
 *   3. a buyer logged beside the permission set through `logger?.info`, which is
 *      what a probe of the granted scopes turns into when somebody adds "and who
 *      was it" to the line.
 *
 * All three are written the way somebody would actually write them: the buyer
 * field is a shorthand property in the first and the third and a nested object in
 * the second, so the gate is proven to look INSIDE the argument list rather than
 * at the first token after the parenthesis.
 */

import { writeFileSync } from 'node:fs';

/** The four fields the real app keeps, copied so this fixture stands alone. */
interface StoredSession {
	readonly shopDomain: string;
	readonly encryptedAccessToken: string;
	readonly installedAt: string;
	readonly lastAccessedAt: string;
}

/**
 * The record as it reaches the store.
 *
 * The index signature is what lets a fifth key through the compiler here. In the
 * real `src/sessions/sessionStore.ts` there is no such signature and `put`
 * assembles the record field by field from `STORE_SESSION_FIELDS`, which is why
 * this fixture has to widen the type to misbehave at all.
 */
type PersistedRecord = StoredSession & Record<string, unknown>;

/** Stand-in for the session store. Never wired to anything, never shipped. */
function put(record: PersistedRecord): void {
	void record;
}

/** Keeps the buyer's email alongside the store session. The first finding. */
export function rememberTheBuyerToo(session: StoredSession, contact: string): void {
	put({
		shopDomain: session.shopDomain,
		encryptedAccessToken: session.encryptedAccessToken,
		installedAt: session.installedAt,
		lastAccessedAt: session.lastAccessedAt,
		email: contact,
	});
}

/** Dumps a buyer to disk. The second finding. */
export function writeAnOrderSnapshot(target: string, customer: { firstName: string; address1: string }): void {
	writeFileSync(target, JSON.stringify({ customer }));
}

/**
 * Logs the permission set with a buyer riding along. The third finding, and the
 * one that keeps its counterpart honest.
 *
 * `persists-scope-identifiers.ts` asserts that permission identifiers inside a
 * durable write produce NOTHING, and a zero is only worth something when the
 * same call shape is proven to produce something. This is that proof, in the one
 * shape the other fixture uses that nothing else here covers — a call reached
 * through the `logger` namespace with optional chaining — and it is written as a
 * mixture on purpose: `read_customers` and `write_products` go through, `email`
 * does not. A gate that let the buyer through because the permission identifiers
 * looked like configuration would be a gate that can be switched off by writing
 * a scope name next to a person.
 */
export function logTheGrantAndTheBuyer(
	logger: { info(message: string, detail: Record<string, unknown>): void } | undefined,
	granted: readonly string[],
	email: string,
): void {
	logger?.info('grant probed', { granted, requested: ['read_customers', 'write_products'], email });
}
