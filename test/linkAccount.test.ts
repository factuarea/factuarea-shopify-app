import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ShopDomainRejected } from '../src/contract/errors.js';
import {
	LINK_ACCOUNT_REL,
	LINK_ACCOUNT_TARGET,
	buildLinkAccountUrl,
	linkAccountAnchorAttributes,
	linkStateAfterLaunch,
} from '../src/ui/linkAccount.js';

/**
 * Only the one field the module reads, spelled here so no test needs a real
 * environment or a `loadConfig()` call.
 */
const CONFIG = { factuareaBaseUrl: 'https://app.factuarea.com' } as const;

/**
 * The destination, written out in full rather than recomposed from the module's
 * own pieces.
 *
 * Composing the expectation from the same constants the module composes from
 * would assert that two copies of one decision agree, which they always do. This
 * literal is the contract the Factuarea SPA has to honour, so a change to the
 * path, to a parameter name or to the provider slug has to be made twice — once
 * in the module and once here — which is the point at which somebody remembers
 * that the other side of the contract exists.
 */
const EXPECTED_URL =
	'https://app.factuarea.com/settings/integrations?connect=shopify&shop=mystore.myshopify.com';

test('the URL is composed from the domain the TOKEN asserts, not the one the parameter claims', () => {
	// The defect this test exists for. `queryShop` is what arrived in the
	// request's query string: client data, freely chosen by whoever made the
	// request. `verifiedShopDomain` is the `dest` claim of a session token whose
	// signature verified. Composing from the first would send this merchant off
	// to authorise somebody else's store against their own Factuarea account.
	const queryShop = 'attacker-store.myshopify.com';
	const verifiedShopDomain = 'mystore.myshopify.com';

	const url = buildLinkAccountUrl(CONFIG, verifiedShopDomain);

	assert.equal(url, EXPECTED_URL);
	assert.ok(url.includes('shop=mystore.myshopify.com'));
	assert.ok(
		!url.includes(queryShop),
		`the parameter's store must not appear anywhere in the link: ${url}`,
	);
});

test('the store domain travels in its canonical form, which is what the backend stores', () => {
	// The backend keeps this exact string as the integration's `external_store_id`.
	// A link carrying `HTTPS://MyStore.myshopify.com/` would arrive as a second
	// spelling of the same store, and one merchant would become two records.
	const url = buildLinkAccountUrl(CONFIG, 'HTTPS://MyStore.myshopify.com/');

	assert.equal(url, EXPECTED_URL);
});

test('a base URL that carries a path keeps it', () => {
	// `loadConfig()` accepts a base with a path (it strips only the trailing
	// slash), so a deployment served under a prefix must not lose it.
	const url = buildLinkAccountUrl({ factuareaBaseUrl: 'https://app.factuarea.com/es' }, 'mystore.myshopify.com');

	assert.equal(
		url,
		'https://app.factuarea.com/es/settings/integrations?connect=shopify&shop=mystore.myshopify.com',
	);
});

test('a domain that is not a permanent Shopify store domain composes nothing', () => {
	// Every rejected spelling here is one a link could otherwise be built from:
	// a custom selling domain, a host that merely CONTAINS the suffix, and an
	// extra label that a substring test would read as a handle.
	for (const rejected of ['mystore.com', 'evil.myshopify.com.attacker.net', 'a.b.myshopify.com']) {
		assert.throws(
			() => buildLinkAccountUrl(CONFIG, rejected),
			ShopDomainRejected,
			`must reject ${rejected}`,
		);
	}
});

test('a blank domain composes nothing', () => {
	assert.throws(() => buildLinkAccountUrl(CONFIG, '   '), ShopDomainRejected);
});

test('a domain carrying a query string of its own grafts nothing onto the destination', () => {
	// The normaliser discards everything from the first `?`, `#` or `/`, so a
	// value like this cannot append a parameter of its own to the link. Asserted
	// on the WHOLE URL rather than on the absence of a word: the failure being
	// prevented is an extra parameter arriving at Factuarea, not a substring.
	const url = buildLinkAccountUrl(CONFIG, 'mystore.myshopify.com?connect=stripe');

	assert.equal(url, EXPECTED_URL);
});

test('the navigation is top level, and is neither the app frame nor its parent', () => {
	// Written as literals on purpose: `_self` stays in this app's frame, where
	// Shopify refuses to run an authorisation at all, and `_parent` climbs one
	// level to the admin's frame rather than to the top window. Both leave the
	// merchant inside the admin, which is the failure this constant prevents.
	assert.equal(LINK_ACCOUNT_TARGET, '_top');
	assert.notEqual(LINK_ACCOUNT_TARGET as string, '_self');
	assert.notEqual(LINK_ACCOUNT_TARGET as string, '_parent');
	assert.notEqual(LINK_ACCOUNT_TARGET as string, '');
});

test('the anchor attributes carry the URL, the top-level target and noopener', () => {
	const attributes = linkAccountAnchorAttributes(EXPECTED_URL);

	assert.deepEqual({ ...attributes }, {
		href: EXPECTED_URL,
		target: '_top',
		rel: 'noopener',
	});
	assert.equal(LINK_ACCOUNT_REL, 'noopener');
});

test('the anchor attributes are frozen, so no caller can retarget the link', () => {
	const attributes = linkAccountAnchorAttributes(EXPECTED_URL);

	assert.ok(Object.isFrozen(attributes));
	assert.throws(() => {
		// The one edit this module exists to prevent, attempted through the value
		// it hands out. Frozen in strict mode — which every ES module is — this
		// throws rather than failing quietly.
		(attributes as { target: string }).target = '_self';
	}, TypeError);
});

test('the state after launching the link is the waiting one, and never the connected one', () => {
	// Pressing the button proves the merchant opened a page and nothing else.
	// This app never receives the callback, so it cannot observe whether the link
	// completed; claiming `linked` here would be a claim about something
	// unobserved.
	const state = linkStateAfterLaunch();

	assert.equal(state, 'link_pending');
	assert.notEqual(state as string, 'linked');
	assert.notEqual(state as string, 'not_linked');
});
