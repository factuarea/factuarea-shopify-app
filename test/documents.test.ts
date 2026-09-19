import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ADMIN_GRAPHQL_DOCUMENTS, SHOP_AND_GRANT_DOCUMENT } from '../src/admin/documents.js';

/**
 * What this app asks Shopify for, asserted against the document itself.
 *
 * The Protected Customer Data (Level 2) dossier answers "what data does this app
 * read" with a sentence — one query, three fields, none of them buyer data — and
 * a sentence is only worth what checks it. These tests are that check: they read
 * the document text, not a description of it, so the dossier's claim and the
 * bytes on the wire cannot drift apart.
 */

/**
 * Every identifier the document names, lowercased.
 *
 * Extracted from the text rather than listed by hand: a field added to the query
 * shows up here without anybody remembering to add it, which is the whole point
 * of scanning the document instead of asserting against a copy of it.
 */
function identifiersOf(document: string): readonly string[] {
	return (document.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []).map((token) => token.toLowerCase());
}

/**
 * Buyer vocabulary, spelled the way `scripts/check-no-buyer-pii.mjs` spells it.
 *
 * `name` is deliberately ABSENT from this list, and the reason matters: the
 * document does read a `name`, but it is the STORE's own name — the heading of
 * the settings screen — and a shop is not a natural person. Putting the bare word
 * in here would make this test fail on a field that is not buyer data, and the
 * usual repair for a test that cries wolf is to delete it.
 */
const BUYER_FIELDS = Object.freeze([
	'firstname',
	'first_name',
	'lastname',
	'last_name',
	'customername',
	'customer',
	'customerid',
	'customer_id',
	'buyer',
	'email',
	'phone',
	'address1',
	'address2',
	'billingaddress',
	'shippingaddress',
	'default_address',
	'zip',
	'postalcode',
	'city',
	'province',
	'country',
	'taxid',
	'tax_id',
	'vatnumber',
	'nif',
	'dni',
]);

test('the document reads the three fields the dossier says it reads, and no fourth', () => {
	// The store's own name and its permanent domain, which the settings screen
	// paints, plus the permissions this installation granted, which decides
	// whether the screen may be served at all.
	assert.match(SHOP_AND_GRANT_DOCUMENT, /shop\s*{[^}]*\bname\b/);
	assert.match(SHOP_AND_GRANT_DOCUMENT, /shop\s*{[^}]*\bmyshopifyDomain\b/);
	assert.match(SHOP_AND_GRANT_DOCUMENT, /currentAppInstallation\s*{\s*accessScopes\s*{\s*handle\s*}/);

	// Three leaf fields, counted: `name`, `myshopifyDomain` and `handle`. A fourth
	// would be a widening of what this app reads, and the dossier sentence would
	// stop being true the moment it landed.
	const leaves = identifiersOf(SHOP_AND_GRANT_DOCUMENT).filter(
		(token) => !['query', 'shop', 'currentappinstallation', 'accessscopes'].includes(token),
	);
	assert.deepEqual(leaves, ['shopandgrant', 'name', 'myshopifydomain', 'handle']);
});

test('the granted permissions are asked for as identifiers and nothing else', () => {
	// `AccessScope` also exposes `description`, which is prose written for a human
	// and is of no use to a containment check. Asking for it would put text this
	// app never renders into a response the dossier has to account for.
	assert.ok(
		!identifiersOf(SHOP_AND_GRANT_DOCUMENT).includes('description'),
		'the coverage check compares identifiers; a human-readable description is not part of the answer',
	);
});

test('the document names no buyer field of any kind', () => {
	const identifiers = identifiersOf(SHOP_AND_GRANT_DOCUMENT);

	for (const field of BUYER_FIELDS) {
		assert.ok(
			!identifiers.includes(field),
			`the document names "${field}", which is buyer data this app has no business reading`,
		);
	}

	// Belt and braces over the raw text, because a buyer field can also arrive as
	// part of a longer identifier (`customerJourneySummary`) that the exact-token
	// check above would let through.
	for (const fragment of ['customer', 'buyer', 'email', 'phone', 'address']) {
		assert.ok(
			!SHOP_AND_GRANT_DOCUMENT.toLowerCase().includes(fragment),
			`the document mentions "${fragment}", which is how a buyer field gets in`,
		);
	}
});

test('the document is ONE query, not a batch and not a mutation', () => {
	assert.equal(SHOP_AND_GRANT_DOCUMENT.match(/\bquery\b/g)?.length, 1);
	assert.ok(!/\bmutation\b/.test(SHOP_AND_GRANT_DOCUMENT), 'this app reads; the connector writes');
});

test('the inventory holds exactly one document, and it is this one', () => {
	// One element is the strongest claim the Level 2 dossier can make about what
	// this app sends, and a second document would also be a second round trip on
	// every screen load inside the merchant's admin.
	assert.equal(ADMIN_GRAPHQL_DOCUMENTS.length, 1);
	assert.deepEqual([...ADMIN_GRAPHQL_DOCUMENTS], [SHOP_AND_GRANT_DOCUMENT]);
});
