import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ROUTES } from '../src/contract/constants.js';
import { ShopDomainRejected } from '../src/contract/errors.js';
import {
	REAUTHORISE_REL,
	REAUTHORISE_TARGET,
	buildReauthoriseUrl,
	reauthoriseAnchorAttributes,
} from '../src/ui/reauthorise.js';

/**
 * Only the one field the module reads, spelled here so no test needs a real
 * environment or a `loadConfig()` call.
 */
const CONFIG = { appUrl: 'https://shopify.factuarea.com' } as const;

/**
 * The destination, written out in full rather than recomposed from the module's
 * own pieces.
 *
 * Both halves are asserted, and they catch different mistakes. THIS literal
 * catches a silent change of shape — a renamed parameter, a lost host, a path
 * that stopped being the install entry — because it has to be edited twice
 * before a test goes green again. The separate assertion against
 * `ROUTES.installEntry` below catches the opposite mistake: a link that keeps
 * pointing at `/auth` after the router moved it somewhere else.
 */
const EXPECTED_URL = 'https://shopify.factuarea.com/auth?shop=mystore.myshopify.com';

test('the destination is composed from the domain the TOKEN asserts, not the one the query claims', () => {
	// The defect this test exists for, and the same one `test/linkAccount.test.ts`
	// guards for the account link. `queryShop` is what arrived in the request's
	// query string: client data, freely chosen by whoever made the request.
	// `verifiedShopDomain` is the `dest` claim of a session token whose signature
	// verified. Composing from the first would walk this merchant into the
	// permission screen of SOMEBODY ELSE'S store.
	const queryShop = 'attacker-store.myshopify.com';
	const verifiedShopDomain = 'mystore.myshopify.com';

	const url = buildReauthoriseUrl(verifiedShopDomain, CONFIG);

	assert.equal(url, EXPECTED_URL);
	assert.ok(
		!url.includes(queryShop),
		`the parameter's store must not appear anywhere in the link: ${url}`,
	);
});

test("the destination is this app's own install entry, so the link cannot drift from the router", () => {
	// The install entry is where an authorisation starts, and it is served by this
	// same app. Asserting the path against `ROUTES` rather than against a second
	// literal means that moving the route moves the link with it: the router and
	// the link read one constant, so they cannot end up pointing at two places.
	const target = new URL(buildReauthoriseUrl('mystore.myshopify.com', CONFIG));

	assert.equal(target.pathname, ROUTES.installEntry);
	assert.equal(target.origin, CONFIG.appUrl);
});

test('the store domain travels in its canonical form', () => {
	// The canonical spelling is the store key everywhere else in this app — the
	// session-store key, the Admin API host, the `dest` claim it was checked
	// against. A link carrying `HTTPS://MyStore.myshopify.com/` would ask Shopify
	// to authorise a second spelling of the same store.
	const url = buildReauthoriseUrl('HTTPS://MyStore.myshopify.com/', CONFIG);

	assert.equal(url, EXPECTED_URL);
});

test('an app base URL that carries a path keeps it', () => {
	// `loadConfig()` accepts a base with a path and strips only the trailing
	// slash, so a deployment served under a prefix must not lose it on the way
	// into the link.
	const url = buildReauthoriseUrl('mystore.myshopify.com', { appUrl: 'https://factuarea.example/shopify' });

	assert.equal(url, 'https://factuarea.example/shopify/auth?shop=mystore.myshopify.com');
});

test('the shop travels as a single percent-encoded query parameter', () => {
	// Parsed with a real URL parser rather than matched as a substring: what
	// matters is what the install entry will read out of `searchParams`, which is
	// the decoded value, and that nothing else rode along beside it.
	const target = new URL(buildReauthoriseUrl('mystore.myshopify.com', CONFIG));

	assert.equal(target.searchParams.get('shop'), 'mystore.myshopify.com');
	assert.equal([...target.searchParams].length, 1);
	// Encoded one value at a time, so a space would be `%20` and never `+`. The
	// normalised domain has nothing in it that needs encoding, which is exactly
	// why the encoding has to be asserted rather than assumed: it is the defence
	// that is still standing on the day the normaliser accepts one more character.
	assert.ok(!target.search.includes('+'), `no parameter may be form-encoded: ${target.search}`);
});

test('a domain carrying a query string of its own grafts nothing onto the destination', () => {
	// The normaliser discards everything from the first `?`, `#` or `/`, so a
	// value like this cannot append a parameter of its own. Asserted on the WHOLE
	// URL rather than on the absence of a word: the failure being prevented is an
	// extra parameter arriving at the install entry, not a substring.
	const url = buildReauthoriseUrl('mystore.myshopify.com?shop=attacker-store.myshopify.com', CONFIG);

	assert.equal(url, EXPECTED_URL);
});

test('a blank domain composes nothing', () => {
	for (const blank of ['', '   ']) {
		assert.throws(
			() => buildReauthoriseUrl(blank, CONFIG),
			ShopDomainRejected,
			`must reject ${JSON.stringify(blank)}`,
		);
	}
});

test('a domain that is not a permanent Shopify store domain composes nothing', () => {
	// Every rejected spelling here is one a link could otherwise be built from: a
	// custom selling domain, a host that merely CONTAINS the suffix, an extra
	// label that a substring test would read as a handle, and a handle that is not
	// a legal host label.
	for (const rejected of [
		'mystore.com',
		'evil.myshopify.com.attacker.net',
		'a.b.myshopify.com',
		'-mystore.myshopify.com',
	]) {
		assert.throws(
			() => buildReauthoriseUrl(rejected, CONFIG),
			ShopDomainRejected,
			`must reject ${rejected}`,
		);
	}
});

test('the navigation is top level, and is neither the app frame nor its parent', () => {
	// Written as literals on purpose. Shopify's permission screen refuses to be
	// framed, so `_self` — this app's own frame — produces a blank panel with
	// nothing in it that explains why, and `_parent` climbs exactly one level, to
	// the admin's frame rather than to the top window.
	assert.equal(REAUTHORISE_TARGET, '_top');
	assert.notEqual(REAUTHORISE_TARGET as string, '_self');
	assert.notEqual(REAUTHORISE_TARGET as string, '_parent');
	assert.notEqual(REAUTHORISE_TARGET as string, '');
});

test('the anchor attributes carry the URL, the top-level target and noopener', () => {
	const attributes = reauthoriseAnchorAttributes(EXPECTED_URL);

	assert.deepEqual({ ...attributes }, {
		href: EXPECTED_URL,
		target: '_top',
		rel: 'noopener',
	});
	assert.equal(REAUTHORISE_REL, 'noopener');
});

test('the anchor attributes are frozen, so no caller can retarget the link', () => {
	const attributes = reauthoriseAnchorAttributes(EXPECTED_URL);

	assert.ok(Object.isFrozen(attributes));
	assert.throws(() => {
		// The one edit this module exists to prevent, attempted through the value
		// it hands out. Frozen in strict mode — which every ES module is — this
		// throws rather than failing quietly.
		(attributes as { target: string }).target = '_self';
	}, TypeError);
});
