import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ShopDomainRejected } from '../src/contract/errors.js';
import { securityHeadersFor } from '../src/http/securityHeaders.js';

/**
 * The exact set of header names this app sends, written out here rather than
 * imported from the module under test.
 *
 * Comparing the module against a constant the module exports would assert that
 * two copies of the same decision agree, which they always would. The list is
 * duplicated on purpose so that adding a header — `X-Frame-Options` above all —
 * turns this file red and forces the decision to be made twice.
 */
const EXPECTED_HEADER_NAMES = [
	'Content-Security-Policy',
	'Referrer-Policy',
	'Strict-Transport-Security',
	'X-Content-Type-Options',
];

test('the framing directive names the requested store and the Shopify admin, and nothing else', () => {
	const headers = securityHeadersFor('mystore.myshopify.com');

	assert.equal(
		headers['Content-Security-Policy'],
		'frame-ancestors https://mystore.myshopify.com https://admin.shopify.com;',
	);
});

test('the framing directive carries no wildcard of any kind', () => {
	// The two spellings that would pass a "does it mention frame-ancestors?" check
	// and still let a stranger, or another merchant, frame this store's screen.
	const policy = securityHeadersFor('mystore.myshopify.com')['Content-Security-Policy'];

	assert.ok(policy !== undefined);
	assert.ok(!policy.includes('*'), `the framing directive must not contain a wildcard: ${policy}`);
	assert.ok(!policy.includes('https://*.myshopify.com'));
});

test('two different stores get two different framing directives', () => {
	// The whole reason the function takes an argument. A single cached policy, or
	// one computed from configuration instead of from the request, would serve
	// every merchant the first merchant's directive.
	const first = securityHeadersFor('first-store.myshopify.com')['Content-Security-Policy'];
	const second = securityHeadersFor('second-store.myshopify.com')['Content-Security-Policy'];

	assert.notEqual(first, second);
	assert.ok(first?.includes('https://first-store.myshopify.com'));
	assert.ok(!first?.includes('second-store'));
	assert.ok(second?.includes('https://second-store.myshopify.com'));
	assert.ok(!second?.includes('first-store'));
});

test('no legacy frame-blocking header is emitted', () => {
	// X-Frame-Options cannot express "these two origins", so any value it could
	// carry contradicts the directive above. Browsers do not reconcile the two:
	// the restrictive one wins, the admin renders an empty panel, and nothing
	// reports an error. The lookup is case-insensitive because a header added by
	// hand is as likely to be spelled x-frame-options.
	const headers = securityHeadersFor('mystore.myshopify.com');
	const lowercased = Object.keys(headers).map((name) => name.toLowerCase());

	assert.ok(!lowercased.includes('x-frame-options'));
	assert.ok(!lowercased.includes('frame-options'));
});

test('the set of header names is exactly the declared one', () => {
	// The gate against a silent addition. Any new header — a hardening edit, a
	// framework default copied in, X-Frame-Options coming back — fails here
	// instead of reaching a merchant's admin.
	const headers = securityHeadersFor('mystore.myshopify.com');

	assert.deepEqual(Object.keys(headers).sort(), EXPECTED_HEADER_NAMES);
});

test('no header advertises the server or its version', () => {
	const lowercased = Object.keys(securityHeadersFor('mystore.myshopify.com')).map((name) =>
		name.toLowerCase(),
	);

	assert.ok(!lowercased.includes('server'));
	assert.ok(!lowercased.includes('x-powered-by'));
});

test('the transport and type headers carry the values the review expects', () => {
	const headers = securityHeadersFor('mystore.myshopify.com');

	assert.equal(headers['Strict-Transport-Security'], 'max-age=31536000; includeSubDomains');
	assert.equal(headers['X-Content-Type-Options'], 'nosniff');
	assert.equal(headers['Referrer-Policy'], 'strict-origin-when-cross-origin');
});

test('the returned map is frozen', () => {
	// A caller that can mutate the map can add back the one header this module
	// exists to keep out, after every assertion above has already passed.
	const headers = securityHeadersFor('mystore.myshopify.com');

	assert.ok(Object.isFrozen(headers));
});

test('a value that is not a permanent store domain composes no header at all', () => {
	// Defence in depth: the caller normalises first, and this refuses to build a
	// policy out of whatever arrived if that ever stops being true.
	assert.throws(() => securityHeadersFor('mystore.com'), ShopDomainRejected);
	assert.throws(() => securityHeadersFor('evil.myshopify.com.attacker.net'), ShopDomainRejected);
	assert.throws(() => securityHeadersFor('*'), ShopDomainRejected);
	assert.throws(() => securityHeadersFor(''), ShopDomainRejected);
	assert.throws(() => securityHeadersFor('MyStore.myshopify.com'), ShopDomainRejected);
});

test('a value carrying a line break cannot split the response', () => {
	// A header value with CR or LF in it lets a caller write headers of its own.
	// The anchored expression rejects it before any string is composed.
	assert.throws(
		() => securityHeadersFor('mystore.myshopify.com\r\nX-Frame-Options: DENY'),
		ShopDomainRejected,
	);
	assert.throws(() => securityHeadersFor('mystore.myshopify.com\n'), ShopDomainRejected);
});
