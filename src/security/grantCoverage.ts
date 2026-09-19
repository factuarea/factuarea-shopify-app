import { REQUESTED_SCOPES } from '../contract/constants.js';
import type { GrantCoverage } from '../contract/types.js';

/**
 * The one place that answers whether what a store GRANTED covers what this app
 * DECLARES, and which permissions are absent when it does not.
 *
 * Three callers ask that question and none of them may answer it themselves: the
 * install probe (`src/oauth/installEntry.ts`) turns the answer into a redirect to
 * the permission screen, the embedded screen (`src/ui/embedded.ts`) turns it into
 * what the merchant reads, and the scope-change receiver
 * (`src/webhooks/appScopesUpdate.ts`) turns it into a decision about whether the
 * session survives. Written inline it would be three comparisons, and the one
 * that drifted would be the one nobody looks at — a store told "everything is
 * granted" on one screen and sent to re-authorise by another (`design.md` D4).
 *
 *
 * ## The two rules that govern the comparison
 *
 * EXACT NAMES AND CONTAINMENT, not equality. A permission counts only when the
 * grant carries its name character for character; and a grant that is WIDER than
 * the declared set covers it. The second half is not leniency: a store that
 * authorised a wider set earlier keeps it, and Shopify may hand back more than was
 * asked for, so treating "more" as a failure would send a merchant to re-authorise
 * over a token that works perfectly. What may not pass is the other direction. A
 * credential that is alive but short produces an app that installs cleanly and
 * then publishes nothing, which is the support ticket this module exists to turn
 * into a redirect. It is the same rule `assertScopesCoverRequest` applies at the
 * token exchange, and this module is where it now lives once.
 *
 * MISSING COMES BACK IN DECLARED ORDER — the order `REQUESTED_SCOPES` enumerates
 * them — and never in the order the grant happened to arrive in. The list becomes
 * a sentence a merchant reads and a support conversation quotes, so two runs over
 * the same grant have to produce the same sentence. Sorting by the grant's order
 * would make that sentence depend on something neither the merchant nor the app
 * controls.
 *
 *
 * ## Shopify's `write_x` implies `read_x`, and this comparison does not see it
 *
 * Measured, and stated here because it looks like a bug on first reading. In
 * Shopify's own terms a store that granted `write_orders` may also read orders:
 * the write permission carries its read. This comparison gives no credit for that
 * implication — a grant of `write_orders` alone leaves `read_orders` in `missing`.
 *
 * That is CORRECT rather than a gap, and the reason is what the comparison asks:
 * every name the app REQUESTED must be present, not "is the app able to do what
 * the requested names would allow". The app's question is the first one, because
 * the manifest, the environment and the backend connector all declare the same
 * seven names and the second authorisation leg asks the merchant to consent to
 * those same seven; a grant that omits one of them is a store whose consent does
 * not match what the application registered, and the honest answer is to ask for
 * it rather than to infer it. Inferring it would also mean encoding Shopify's
 * implication table here and keeping it in step with their releases, which is a
 * second truth this repository would then have to maintain in order to accept
 * fewer names than it asked for.
 *
 * The sentence this note replaces lives in `src/oauth/tokenExchange.ts`, in the
 * docblock of `assertScopesCoverRequest`: it justified the same exact-name
 * comparison by saying that `REQUESTED_SCOPES` was two READ permissions, so "there
 * is no configuration this app accepts in which the implication could arise". With
 * five write permissions in the set that sentence stopped being true — the
 * implication CAN arise now — and correcting it belongs to the phase that owns
 * that file, not to this one. The comparison it describes is unchanged and stays
 * right for the reason written above.
 *
 *
 * ## One gateway for the comma-separated form, and one form that must not use it
 *
 * `parseGrantedScopes` is the only place in this package that turns Shopify's
 * comma-separated `scope` string into names. It belongs to the TOKEN EXCHANGE,
 * which is the one answer that arrives in that shape.
 *
 * The `app/scopes_update` webhook does NOT arrive in that shape and must not be
 * read with it: its body carries the currently granted set as a JSON ARRAY under
 * `current` (measured against Shopify's published payload for the pinned version
 * on 2026-09-19). Feeding a JSON array through a comma splitter — or, worse,
 * joining it first — would leave the whole list as a single element, no name would
 * match, every notice would read as a short grant, and the receiver would delete
 * the session of every store that WIDENED its permissions, which is the exact
 * opposite of what it is for (`design.md` D6). The receiver hands the array to
 * `coverageOf` directly.
 */

/** How Shopify separates permission names in the exchange answer. Never a space. */
const GRANT_SEPARATOR = ',';

/**
 * The names carried by a list of grant entries, with padding and blanks removed.
 *
 * One cleaning rule for both entry points, because both see the same untidiness
 * from the same source: the exchange answers with spaces after its commas and
 * occasionally with a trailing one, and a JSON array is only as tidy as whoever
 * built it. Removing surrounding whitespace is not a relaxation of the exact-name
 * rule — there is no Shopify permission whose name begins with a space — while
 * keeping it would report a permission missing that the store actually holds, and
 * send a merchant to re-authorise over a blank character.
 *
 * Order and repetition are preserved: this cleans the shape of the container, and
 * never decides anything about the names inside it.
 */
function cleanedNames(entries: readonly string[]): readonly string[] {
	return entries.map((entry) => entry.trim()).filter((name) => name !== '');
}

/**
 * Whether a grant covers every permission this app declares, and what is absent.
 *
 * `granted` is the list of permission names the store holds, however it was
 * obtained: read out of the Admin query's `currentAppInstallation`, taken from the
 * `current` array of a scope-change notice, or produced by `parseGrantedScopes`
 * from the token exchange's answer.
 *
 * `missing` is empty exactly when `covered` is true, and carries the declared
 * permissions that are absent, in declared order.
 */
export function coverageOf(granted: readonly string[]): GrantCoverage {
	const held = new Set(cleanedNames(granted));
	const missing = REQUESTED_SCOPES.filter((scope) => !held.has(scope));

	return Object.freeze({
		covered: missing.length === 0,
		missing: Object.freeze(missing),
	});
}

/**
 * Read Shopify's comma-separated `scope` value into permission names.
 *
 * For the TOKEN EXCHANGE answer only — see the note above about the shape the
 * `app/scopes_update` notice uses instead. Surrounding whitespace, a trailing
 * comma and empty elements are all shapes the value legitimately arrives in and
 * none of them is an error: an empty value is simply no permissions, never one
 * permission with no name.
 */
export function parseGrantedScopes(value: string): readonly string[] {
	return Object.freeze(cleanedNames(value.split(GRANT_SEPARATOR)));
}
