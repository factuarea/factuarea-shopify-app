import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ShopDomainRejected } from '../src/contract/errors.js';
import { normalizeShopDomain } from '../src/security/shopDomain.js';

test('a permanent store domain is accepted and returned unchanged', () => {
	assert.equal(normalizeShopDomain('mystore.myshopify.com'), 'mystore.myshopify.com');
});

test('a domain pasted from the browser address bar is normalised, not rejected', () => {
	// Scheme and trailing slash: the shape a merchant produces by copying the URL
	// out of the admin. It is a spelling of the right store, so it normalises.
	assert.equal(normalizeShopDomain('https://mystore.myshopify.com/'), 'mystore.myshopify.com');
	assert.equal(normalizeShopDomain('  HTTPS://MyStore.MyShopify.com/admin  '), 'mystore.myshopify.com');
	assert.equal(normalizeShopDomain('http://mystore.myshopify.com/?utm=x#frag'), 'mystore.myshopify.com');
});

test('a handle with digits and hyphens is accepted', () => {
	assert.equal(normalizeShopDomain('my-store-42.myshopify.com'), 'my-store-42.myshopify.com');
});

test('a domain that is not a Shopify store is rejected instead of being reshaped', () => {
	// The custom selling domain points at the same storefront for a buyer, and
	// Shopify does not authorise against it. Trimming it until it looked valid
	// would attach the merchant to a store that is not theirs, silently.
	assert.throws(() => normalizeShopDomain('mystore.com'), ShopDomainRejected);
	assert.throws(() => normalizeShopDomain('mystore.example.org'), ShopDomainRejected);
});

test('a domain that only CONTAINS the Shopify suffix is rejected', () => {
	// The case an unanchored substring test would let through, which is why the
	// expression is anchored at both ends.
	assert.throws(() => normalizeShopDomain('evil.myshopify.com.attacker.net'), ShopDomainRejected);
	assert.throws(() => normalizeShopDomain('https://attacker.net/mystore.myshopify.com'), ShopDomainRejected);
});

test('a port is rejected rather than stripped', () => {
	// Shopify never sends one: the shop parameter and the shop-domain header are
	// always the bare permanent domain. A port arriving here did not come from
	// Shopify, so it is refused rather than repaired.
	assert.throws(() => normalizeShopDomain('mystore.myshopify.com:8443'), ShopDomainRejected);
	assert.throws(() => normalizeShopDomain('https://mystore.myshopify.com:443/'), ShopDomainRejected);
});

test('embedded credentials in the value are rejected', () => {
	assert.throws(() => normalizeShopDomain('https://user@mystore.myshopify.com/'), ShopDomainRejected);
	assert.throws(() => normalizeShopDomain('https://user:pw@attacker.net@mystore.myshopify.com/'), ShopDomainRejected);
});

test('an extra label cannot pass as a handle', () => {
	assert.throws(() => normalizeShopDomain('a.b.myshopify.com'), ShopDomainRejected);
});

test('a handle that is not a legal host label is rejected', () => {
	assert.throws(() => normalizeShopDomain('-mystore.myshopify.com'), ShopDomainRejected);
	assert.throws(() => normalizeShopDomain('.myshopify.com'), ShopDomainRejected);
	assert.throws(() => normalizeShopDomain('my_store.myshopify.com'), ShopDomainRejected);
	assert.throws(() => normalizeShopDomain('my store.myshopify.com'), ShopDomainRejected);
});

test('the 60-character handle ceiling measured in the backend is enforced here', () => {
	const atCeiling = 'a'.repeat(60);
	const overCeiling = 'a'.repeat(61);

	assert.equal(normalizeShopDomain(`${atCeiling}.myshopify.com`), `${atCeiling}.myshopify.com`);
	assert.throws(() => normalizeShopDomain(`${overCeiling}.myshopify.com`), ShopDomainRejected);
});

test('a scheme other than http or https is rejected, not silently dropped', () => {
	assert.throws(() => normalizeShopDomain('ftp://mystore.myshopify.com'), ShopDomainRejected);
	assert.throws(() => normalizeShopDomain('javascript:alert(1)'), ShopDomainRejected);
});

test('an absent or empty value is reported as MISSING, not as malformed', () => {
	// The two are different events for whoever reads the message: nothing was
	// supplied, versus something was supplied and is not a store.
	for (const value of [undefined, '', '   ']) {
		assert.throws(
			() => normalizeShopDomain(value),
			(error: unknown) => {
				assert.ok(error instanceof ShopDomainRejected);
				assert.equal(error.code, 'shop_domain_rejected');
				assert.match(error.message, /did not carry a store domain/);

				return true;
			},
		);
	}
});

test('every rejection is the typed error and carries a next step', () => {
	assert.throws(
		() => normalizeShopDomain('mystore.com'),
		(error: unknown) => {
			assert.ok(error instanceof ShopDomainRejected);
			assert.equal(error.code, 'shop_domain_rejected');
			assert.match(error.message, /\.myshopify\.com/);

			return true;
		},
	);
});

test('no rejection message echoes the value that was rejected', () => {
	// The shop domain is not a secret, but a message that echoes arbitrary input
	// puts attacker-controlled text into a log line an operator reads.
	const hostile = 'evil.myshopify.com.attacker.net';

	assert.throws(
		() => normalizeShopDomain(hostile),
		(error: unknown) => {
			assert.ok(error instanceof ShopDomainRejected);
			assert.ok(!error.message.includes(hostile), 'the rejected value leaked into the message');

			return true;
		},
	);
});
