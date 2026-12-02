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
 * EXACT NAMES, ONE CREDIT, AND CONTAINMENT, not equality. A permission counts
 * only when the grant carries its name character for character — or, for a `read_`
 * permission, the `write_` permission that includes it, see the next section — and
 * a grant that is WIDER than the declared set covers it. The last half is not
 * leniency: a store that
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
 * ## Shopify's `write_x` includes `read_x`, and this comparison DOES see it
 *
 * Decided on 2026-12-02 against Shopify's own documentation, reversing the rule
 * this module was written with. The documentation of the authorisation code grant
 * (the "Confirm the granted scopes" section) says that a `write_*` scope includes
 * its matching `read_*` scope, so that "when you check the granted `scope` list,
 * look for the write scope you requested rather than a separate read scope", and
 * its own sample code says "Shopify may return only the write scope. Treat a
 * requested read_* as satisfied by its write_*".
 *
 * That matters here because the declared set names BOTH halves of exactly one
 * pair: `read_orders` and `write_orders`. A store that consented to all seven may
 * be answered with a list that carries `write_orders` and no `read_orders`. The
 * earlier rule — exact names only, on the grounds that the comparison asks "did
 * the store consent to the set the application registered" — compared the list
 * Shopify ANSWERS WITH and not the consent, and it would have read that complete
 * grant as short: the token exchange would refuse the install, the install probe
 * would redirect the merchant to the permission screen on every launch, the
 * settings screen would list as missing a permission that can never be granted
 * separately, and the `app/scopes_update` receiver would delete the session on
 * every notice. Nothing would have reported it, because every one of those is the
 * app doing what it was written to do.
 *
 * So a declared `read_x` is covered by `read_x` or by `write_x`, and that is the
 * whole of the rule. It is deliberately ONE direction and ONE shape: a `read_`
 * name is credited by the `write_` name that follows the same pattern, as
 * Shopify's sample does, and a `write_` name is never credited by anything but
 * itself. The implication is not encoded as a table of Shopify's pairs: the
 * declared set is the only place a name has to be looked up, and a pair Shopify
 * adds later that this app does not request is not this module's business.
 *
 * Not measured against a real store: the documentation says Shopify MAY return
 * only the write scope, and which of the two answers a given store gets has not
 * been observed. The rule is correct under both, which is why it is the one to
 * hold.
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

/** Opening of a permission that only reads, and the opening of the one that also writes. */
const READ_PREFIX = 'read_';
const WRITE_PREFIX = 'write_';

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
	const missing = REQUESTED_SCOPES.filter((scope) => !holds(held, scope));

	return Object.freeze({
		covered: missing.length === 0,
		missing: Object.freeze(missing),
	});
}

/**
 * Whether the held names carry one declared permission: by its own name, or, for
 * a `read_` permission, through the `write_` permission that includes it.
 *
 * One direction only — see the section above. `write_` names, and every name that
 * does not start with `read_`, are looked up as themselves.
 */
function holds(held: ReadonlySet<string>, declared: string): boolean {
	if (held.has(declared)) {
		return true;
	}

	return declared.startsWith(READ_PREFIX) && held.has(`${WRITE_PREFIX}${declared.slice(READ_PREFIX.length)}`);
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
