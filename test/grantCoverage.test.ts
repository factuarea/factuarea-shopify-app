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
	const coverage = coverageOf(['read_order', 'read_orders_all', 'READ_ORDERS', ...declaredWithout('read_orders')]);

	assert.equal(coverage.covered, false);
	assert.deepEqual(coverage.missing, ['read_orders']);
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

test("Shopify's write-implies-read is NOT assumed: the declared read must be present by name", () => {
	// `write_x` grants `read_x` in Shopify's own terms. This comparison does not
	// see that implication, and that is CORRECT rather than a gap: it requires
	// every REQUESTED name to be present, which is the only question the app has.
	//
	// The demonstration uses real names, because the declared set contains both
	// halves of exactly one such pair: `read_orders` and `write_orders`. A store
	// holding `write_orders` may read orders as far as Shopify is concerned, and
	// still does not cover a declared set that names `read_orders`.
	const granted = declaredWithout('read_orders');

	assert.ok(granted.includes('write_orders'), 'the grant under test must carry the write half');

	const coverage = coverageOf(granted);

	assert.equal(coverage.covered, false);
	assert.deepEqual(coverage.missing, ['read_orders']);
});

test('a lone write permission credits no read permission at all', () => {
	// The same rule stated the way task 2.7 names it — a grant of `write_products`
	// against a request naming `read_products`. It cannot be asked of the declared
	// set directly, because `read_products` is DELIBERATELY not requested (writing
	// products already carries the read the catalogue push needs, `constants.ts`),
	// so what is asserted is the assertion behind it: holding the write half
	// credits nothing but itself.
	const coverage = coverageOf(['write_products']);

	assert.equal(coverage.covered, false);
	assert.deepEqual(coverage.missing, declaredWithout('write_products'));
	assert.ok(
		!coverage.missing.includes('write_products'),
		'the one permission the store does hold must not be reported missing',
	);
});
