/**
 * Self-check fixture: permission identifiers inside durable writes, none of
 * which is a finding.
 *
 * A permission identifier is CONFIGURATION TEXT. `read_customers` names a
 * capability the merchant granted this application; it is not a buyer, does not
 * identify one, and writing it to a log line or to a file says nothing about any
 * natural person. The same goes for the four other members of the set that
 * contain a word the vocabulary also uses in another sense — `write_products`,
 * `write_inventory`, `write_merchant_managed_fulfillment_orders`,
 * `write_third_party_fulfillment_orders` — and for `read_orders` and
 * `write_orders`.
 *
 * This matters now and did not before. The set used to be two read permissions;
 * it is seven, five of them writes, and every surface this change adds — the
 * settings screen's permission block, the `app/scopes_update` receiver, the
 * start-up probe — has a legitimate reason to say out loud which permissions are
 * present and which are missing. If the gate reddened on any of that, the honest
 * code would be the code that turns the gate red, and a gate that goes red on the
 * correct code is a gate somebody eventually bypasses. Which protects nothing.
 *
 * What makes it work is that the sweep matches WHOLE IDENTIFIERS: `read_customers`
 * is one token, because `_` is a word character, and one token is compared whole
 * against the vocabulary. It is not `read` + `customers`, and it never yields
 * `customer`. A substring scanner would report every line below.
 *
 * The result asserted against this file is zero findings, and it is not a vacuous
 * zero: the two call shapes that carry the permission identifiers here —
 * `writeFileSync(...)` and the session store's `put(...)` — are the same two that
 * `persists-buyer-field.ts` proves the gate DOES report when a buyer field rides
 * in them. The two fixtures are opposites on purpose: one shows the gate biting,
 * the other shows it not biting the code it exists to protect.
 */

import { writeFileSync } from 'node:fs';

/** The four fields the real app keeps, copied so this fixture stands alone. */
interface StoredSession {
	readonly shopDomain: string;
	readonly encryptedAccessToken: string;
	readonly installedAt: string;
	readonly lastAccessedAt: string;
}

/** The activity log, in the shape the gate recognises through a variable named `logger`. */
interface ActivityLog {
	info(message: string, detail: Record<string, unknown>): void;
}

/** Stand-in for the session store. Never wired to anything, never shipped. */
function put(record: StoredSession): void {
	void record;
}

/**
 * The record the app really writes — four fields — while the permission set it
 * asked for goes to the log beside it.
 *
 * The grant is NOT a fifth key on the record, and `types-with-persisted-grant.ts`
 * is the fixture that proves the gate would say so if it were (D12). What the log
 * line carries is the seven identifiers, written out in full so that each one is
 * swept.
 */
export function rememberTheStoreAndLogTheGrant(session: StoredSession, logger?: ActivityLog): void {
	put({
		shopDomain: session.shopDomain,
		encryptedAccessToken: session.encryptedAccessToken,
		installedAt: session.installedAt,
		lastAccessedAt: session.lastAccessedAt,
	});

	logger?.info('grant probed', {
		shopDomain: session.shopDomain,
		requested: [
			'read_orders',
			'read_customers',
			'write_products',
			'write_inventory',
			'write_merchant_managed_fulfillment_orders',
			'write_third_party_fulfillment_orders',
			'write_orders',
		],
	});
}

/**
 * The permissions still missing, written to disk as a file.
 *
 * Two shapes on purpose: the identifiers as object KEYS, which is how a coverage
 * map is written, and as string values inside a nested object, which is how a
 * list of them is written. `read_customers` appears as a key because it is the
 * one member of the set that a substring scanner would turn into `customer`, and
 * a fixture that omitted the hard case would prove nothing.
 */
export function writeTheCoverageReport(target: string, missing: readonly string[]): void {
	writeFileSync(
		target,
		JSON.stringify({
			covered: {
				read_orders: true,
				read_customers: true,
				write_products: false,
				write_inventory: false,
			},
			detail: { missing, worst: 'write_third_party_fulfillment_orders' },
		}),
	);
}

/**
 * The same identifiers reaching a durable write inside the TEXT of a template
 * literal, which is the form a message composed for an operator takes.
 *
 * Template text is swept for words exactly like a quoted string is — a field
 * name written into a message persists as much as one written as a key — so this
 * is a third place the identifiers have to survive, not a repetition.
 */
export function writeTheReauthorisationNote(target: string, shopDomain: string): void {
	writeFileSync(target, `${shopDomain} must re-authorise before write_products and write_inventory take effect`);
}
