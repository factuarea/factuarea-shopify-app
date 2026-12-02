import assert from 'node:assert/strict';
import { test } from 'node:test';

import { REQUESTED_SCOPES } from '../src/contract/constants.js';
import { coverageOf, parseGrantedScopes } from '../src/security/grantCoverage.js';

/**
 * The declared set, as a plain array of names.
 *
 * Every expectation below is DERIVED from `REQUESTED_SCOPES` rather than spelled
 * out as a literal, so the next extension of the set moves these tests with it
 * instead of breaking them by copy — which is the failure the contract phase had
 * to repair in five other files.
 */
const DECLARED: readonly string[] = [...REQUESTED_SCOPES];

/** The declared set minus the named permissions, in declared order. */
function declaredWithout(...absent: readonly string[]): readonly string[] {
	return DECLARED.filter((scope) => !absent.includes(scope));
}

test('a grant that is exactly the declared set covers it', () => {
	const coverage = coverageOf(DECLARED);

	assert.equal(coverage.covered, true);
	assert.deepEqual(coverage.missing, []);
});

test('a grant WIDER than the declared set covers it', () => {
	// Containment and not equality: a store that authorised a wider set earlier
	// keeps it, and refusing that would send a merchant to re-authorise over a
	// token that works. The extra names here are real Shopify scopes this app
	// deliberately does not request.
	const coverage = coverageOf([...DECLARED, 'read_products', 'write_assigned_fulfillment_orders']);

	assert.equal(coverage.covered, true);
	assert.deepEqual(coverage.missing, []);
});

test('the order the grant arrives in does not change the answer', () => {
	const coverage = coverageOf([...DECLARED].reverse());

	assert.equal(coverage.covered, true);
	assert.deepEqual(coverage.missing, []);
});

test('a grant missing ONE declared permission does not cover it, and names that one', () => {
	const coverage = coverageOf(declaredWithout('write_inventory'));

	assert.equal(coverage.covered, false);
	assert.deepEqual(coverage.missing, ['write_inventory']);
});

test('a grant missing SEVERAL declared permissions names all of them', () => {
	// The grant every store installed before the extension holds: the two reads
	// and none of the five writes. It is the case the install probe turns into a
	// redirect and the screen turns into five sentences.
	const readsOnly = DECLARED.filter((scope) => scope.startsWith('read_'));

	const coverage = coverageOf(readsOnly);

	assert.equal(coverage.covered, false);
	assert.deepEqual(coverage.missing, DECLARED.filter((scope) => !scope.startsWith('read_')));
	assert.equal(coverage.missing.length, 5);
});

test('the missing list comes back in DECLARED order, whatever order the grant had', () => {
	// Two runs have to produce the same sentence, because a merchant reads it and
	// a support conversation quotes it. The grant here is scrambled on purpose and
	// the three absent names are given in an order that is not the declared one.
	const absent = ['write_orders', 'read_customers', 'write_inventory'];
	const granted = [...declaredWithout(...absent)].reverse();

	const first = coverageOf(granted);
	const second = coverageOf([...granted].reverse());

	assert.deepEqual(first.missing, ['read_customers', 'write_inventory', 'write_orders']);
	assert.deepEqual(second.missing, first.missing);
});

test('a grant that carries nothing at all is missing the whole declared set', () => {
	const coverage = coverageOf([]);

	assert.equal(coverage.covered, false);
	assert.deepEqual(coverage.missing, DECLARED);
});

test('covered is true exactly when the missing list is empty', () => {
	// The two fields cannot disagree: the screen branches on one and prints the
	// other, so a coverage where they did would say "all granted" above a list of
	// what is not.
	for (const granted of [DECLARED, declaredWithout('read_orders'), [], ['nothing_we_asked_for']]) {
		const coverage = coverageOf(granted);

		assert.equal(coverage.covered, coverage.missing.length === 0);
	}
});

test('a permission granted under a different name does not count', () => {
	// Exact names. A prefix, a suffix or a near-miss is a different permission,
	// and crediting it would report a coverage the store does not have.
	//
	// `write_orders` is taken out together with `read_orders` on purpose: while it
	// is held it credits `read_orders` (see the write-includes-read tests below),
	// and what this test is about is that the near-misses credit nothing.
	const coverage = coverageOf([
		'read_order',
		'read_orders_all',
		'READ_ORDERS',
		...declaredWithout('read_orders', 'write_orders'),
	]);

	assert.equal(coverage.covered, false);
	assert.deepEqual(coverage.missing, ['read_orders', 'write_orders']);
});

test('the comma-separated grant Shopify answers with is read into names', () => {
	assert.deepEqual(parseGrantedScopes(DECLARED.join(',')), DECLARED);
});

test('a single permission is read as a list of one', () => {
	assert.deepEqual(parseGrantedScopes('read_orders'), ['read_orders']);
});

test('surrounding whitespace is removed from the value and from every element', () => {
	assert.deepEqual(parseGrantedScopes('  read_orders , read_customers  '), ['read_orders', 'read_customers']);
	assert.deepEqual(parseGrantedScopes('\tread_orders,\nread_customers\t'), ['read_orders', 'read_customers']);
});

test('a trailing comma does not produce a nameless permission', () => {
	assert.deepEqual(parseGrantedScopes('read_orders,read_customers,'), ['read_orders', 'read_customers']);
	assert.deepEqual(parseGrantedScopes(',read_orders'), ['read_orders']);
});

test('empty elements between commas are dropped', () => {
	assert.deepEqual(parseGrantedScopes('read_orders,,read_customers'), ['read_orders', 'read_customers']);
	assert.deepEqual(parseGrantedScopes('read_orders, ,read_customers'), ['read_orders', 'read_customers']);
});

test('an empty grant string is read as no permissions, not as one nameless permission', () => {
	// The difference matters: a list holding `''` would report every declared
	// permission missing AND would put an empty name in front of whoever reads it.
	for (const value of ['', '   ', ',', ' , , ']) {
		assert.deepEqual(parseGrantedScopes(value), []);
	}
});

test('what the reader returns is what the comparison accepts', () => {
	// The round trip the token exchange makes: Shopify answers with one string,
	// and the answer to "is this enough?" comes out of it with nothing in between.
	const dirty = ` ${DECLARED.join(' , ')} ,`;

	assert.equal(coverageOf(parseGrantedScopes(dirty)).covered, true);
	assert.equal(coverageOf(parseGrantedScopes('read_orders, read_customers')).covered, false);
});

test("Shopify's write-includes-read IS credited: a declared read is covered by the write that includes it", () => {
	// Shopify's documentation of the authorisation code grant says a `write_*` scope
	// includes its matching `read_*` scope and that the answer MAY carry only the
	// write one ("treat a requested read_* as satisfied by its write_*"). The
	// declared set contains both halves of exactly one such pair, `read_orders` and
	// `write_orders`, so a store that consented to all seven may be answered
	// without `read_orders` and still has to count as covered: reading it as short
	// would refuse the install and send the merchant round the permission screen
	// forever.
	const granted = declaredWithout('read_orders');

	assert.ok(granted.includes('write_orders'), 'the grant under test must carry the write half');
	assert.ok(!granted.includes('read_orders'), 'the grant under test must not carry the read half');

	const coverage = coverageOf(granted);

	assert.equal(coverage.covered, true);
	assert.deepEqual(coverage.missing, []);
});

test('the credit goes one way: a read permission never covers its write permission', () => {
	// Holding `read_orders` says nothing about `write_orders`, and the refund of an
	// accepted return needs the second. With `write_orders` withheld and
	// `read_orders` present, the write is still reported missing.
	const granted = declaredWithout('write_orders');

	assert.ok(granted.includes('read_orders'), 'the grant under test must carry the read half');

	const coverage = coverageOf(granted);

	assert.equal(coverage.covered, false);
	assert.deepEqual(coverage.missing, ['write_orders']);
});

test('the credit reaches only the read that matches the write by name', () => {
	// `write_orders` includes `read_orders` and nothing else: it must not stand in
	// for `read_customers`, which is a different resource, and a write permission
	// whose read half is not declared (`write_products`) credits nothing but itself.
	const onlyWriteOrders = coverageOf(['write_orders']);

	assert.equal(onlyWriteOrders.covered, false);
	assert.deepEqual(onlyWriteOrders.missing, declaredWithout('read_orders', 'write_orders'));
	assert.ok(onlyWriteOrders.missing.includes('read_customers'), 'a write on orders cannot cover reading customers');

	const onlyWriteProducts = coverageOf(['write_products']);

	assert.equal(onlyWriteProducts.covered, false);
	assert.deepEqual(onlyWriteProducts.missing, declaredWithout('write_products'));
	assert.ok(
		!onlyWriteProducts.missing.includes('write_products'),
		'the one permission the store does hold must not be reported missing',
	);
});
