import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AppConfig } from '../src/config/env.js';
import {
	REQUESTED_SCOPES,
	ROUTES,
	SCOPE_JUSTIFICATIONS,
	type ScopeJustification,
} from '../src/contract/constants.js';
import { ShopDomainRejected } from '../src/contract/errors.js';
import { buildAuthorizeUrl } from '../src/oauth/authorizeUrl.js';

/**
 * A whole valid environment, built as a literal.
 *
 * The same arrangement `test/apiVersion.test.ts` uses and for the same reason:
 * this file must not depend on a machine having eleven variables set, and the
 * values it does depend on have to be visible in the assertions that read them.
 */
function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
	return {
		environment: 'test',
		appUrl: 'https://shopify.example.test',
		port: 8080,
		shopifyClientId: 'client-id-for-tests',
		shopifyClientSecret: 'client-secret-for-tests',
		// Derived, never written out: `loadConfig()` validates `SHOPIFY_SCOPES`
		// against the frozen set and returns that same set, so a literal here would
		// be an environment this app refuses to start with.
		requestedScopes: [...REQUESTED_SCOPES],
		adminApiVersion: '2026-01',
		sessionEncryptionKey: 'a'.repeat(64),
		sessionStoreDir: '/var/lib/factuarea-shopify-app/sessions',
		factuareaBaseUrl: 'https://staging.example.test',
		...overrides,
	};
}

const SHOP = 'factuarea-dev.myshopify.com';
const STATE = 'sYFVaBpBLKuI0MBaZ4hzHb0fZKz-Y7oGhZ-zLrCJvOI';

/** The composed address, parsed, so assertions read parts and not substrings. */
function authorizeUrl(overrides: Partial<AppConfig> = {}, shop = SHOP, state = STATE): URL {
	return new URL(buildAuthorizeUrl(shop, state, testConfig(overrides)));
}

test('the address is the requested store own permission screen', () => {
	// The host is the STORE, not this app and not a Shopify-wide address: the
	// consent belongs to one store and the merchant has to see which one.
	const url = authorizeUrl();

	assert.equal(url.protocol, 'https:');
	assert.equal(url.host, SHOP);
	assert.equal(url.pathname, '/admin/oauth/authorize');
});

test('the address carries the application identifier from the configuration', () => {
	assert.equal(authorizeUrl().searchParams.get('client_id'), 'client-id-for-tests');
	assert.equal(
		authorizeUrl({ shopifyClientId: 'another-application' }).searchParams.get('client_id'),
		'another-application',
	);
});

test('the address carries the declared permission list, comma separated', () => {
	// Derived from the frozen set rather than written out. It used to be a literal
	// and the duplication was the point — a widening had to be decided twice — but
	// that second decision now lives where it does more work: `test/contract.test.ts`
	// pins the seven names, the manifest gate compares them against
	// `shopify.app.toml`, and the backend's own test asserts that its adapter
	// requests the same set by name and in the same order. What is left for this
	// file is the half only it can see: that the declared list reaches the merchant
	// whole, and comma separated.
	assert.equal(authorizeUrl().searchParams.get('scope'), REQUESTED_SCOPES.join(','));
});

test('the permission list in the address is exactly the frozen one, in the frozen order', () => {
	const scope = authorizeUrl().searchParams.get('scope');

	assert.ok(scope !== null);
	assert.deepEqual(scope.split(','), [...REQUESTED_SCOPES]);
});

test('the address carries the seven declared permissions and no others', () => {
	const scope = authorizeUrl().searchParams.get('scope');

	assert.ok(scope !== null);

	const travelling = scope.split(',');

	// Seven, and the shape of the seven: two to READ, which is what an invoice is
	// made of, and five to WRITE, which is what the outbound lane publishes back
	// into the store. The count is asserted on purpose instead of being derived
	// away, because every permission added to this address costs a re-consent of
	// EVERY installed store: an eighth one has to arrive as a deliberate edit to
	// this number, not as a quiet diff in a constant. Their order is the
	// neighbouring test's question; this one is about how many and of which kind.
	assert.equal(travelling.length, 7, `the authorisation must request seven permissions: ${scope}`);
	assert.equal(travelling.filter((permission) => permission.startsWith('read_')).length, 2, scope);
	assert.equal(travelling.filter((permission) => permission.startsWith('write_')).length, 5, scope);

	// And none of them twice, which the count alone would not catch: a duplicate
	// would hide a missing permission behind a list of the right length.
	assert.equal(new Set(travelling).size, travelling.length, scope);
});

test('the permissions are separated by commas in the query string, never by spaces', () => {
	// Read as raw text, because the parsed value cannot show this. Shopify takes
	// the list comma separated; the OAuth2 convention most libraries assume is a
	// space, and a space-separated list arrives there as one unknown permission
	// name. `URLSearchParams` writes the comma as `%2C`, which decodes back to a
	// comma — a `+` or a `%20` between two names would be the space, and it would
	// fail on the first screen a merchant ever sees of this app.
	const raw = buildAuthorizeUrl(SHOP, STATE, testConfig());
	const rawScope = raw
		.slice(raw.indexOf('?') + 1)
		.split('&')
		.find((parameter) => parameter.startsWith('scope='))
		?.slice('scope='.length);

	assert.ok(rawScope !== undefined, raw);
	assert.ok(!rawScope.includes('+'), `a space separated permission list reaches Shopify as one name: ${raw}`);
	assert.ok(!rawScope.includes('%20'), `a space separated permission list reaches Shopify as one name: ${raw}`);
	assert.equal(rawScope.split('%2C').length, REQUESTED_SCOPES.length, raw);
});

test('every write permission in the address has an entry in SCOPE_JUSTIFICATIONS', () => {
	// The guardian this replaces asserted that NO permission in the address began
	// with `write_`. It was a real defence, and the outbound lane makes it
	// impossible to keep: the app asks for five write permissions because five
	// named mutations require them. Deleting it would leave this file with no
	// defence at all against the next widening, so it changes question instead of
	// disappearing — not "never ask for write", but NEVER ASK FOR ANYTHING NOBODY
	// WROTE A REASON FOR. That is also the answer the App Store review wants when
	// it sees an app requesting write permissions it does not itself exercise.
	//
	// Asked of EVERY permission that travels and not only of the write ones, so it
	// cannot pass by having nothing to check: a set that went back to read-only
	// would leave a `write_`-only loop vacuously green.
	const scope = authorizeUrl().searchParams.get('scope') ?? '';
	const travelling = scope.split(',');
	const justified = new Map<string, ScopeJustification>(Object.entries(SCOPE_JUSTIFICATIONS));

	for (const permission of travelling) {
		const justification = justified.get(permission);

		assert.ok(
			justification !== undefined,
			`${permission} travels in the authorisation address with no entry in SCOPE_JUSTIFICATIONS: ` +
				'neither the merchant on the consent screen nor the reviewer can be told what it is for',
		);
		assert.ok(justification.reason.length > 0, `${permission} is requested with an empty reason`);
		assert.ok(
			justification.exercisedBy.length > 0,
			`${permission} does not name the deployment that exercises it, which is the question a write ` +
				'permission gets asked',
		);
	}

	// The other direction, because it fails for a different reason: a justification
	// for a permission that no longer travels is a document describing an app that
	// no longer exists.
	assert.deepEqual([...travelling].sort(), [...justified.keys()].sort());
});

test('the return address is this app own callback path on its configured base', () => {
	assert.equal(
		authorizeUrl().searchParams.get('redirect_uri'),
		`https://shopify.example.test${ROUTES.oauthCallback}`,
	);
	assert.equal(ROUTES.oauthCallback, '/auth/callback');
});

test('the return address follows the configured base and is not a literal', () => {
	// A deployment on another address has to produce another return address, or
	// Shopify refuses the authorisation for a redirect that is not registered.
	assert.equal(
		authorizeUrl({ appUrl: 'https://shopify-eu.example.test' }).searchParams.get('redirect_uri'),
		'https://shopify-eu.example.test/auth/callback',
	);
});

test('the return address is percent encoded inside the query string', () => {
	// Read as raw text, because the parsed value above cannot show this: an
	// unencoded return address would end the query at its own separators and hand
	// Shopify a truncated redirect.
	const raw = buildAuthorizeUrl(SHOP, STATE, testConfig());

	assert.ok(raw.includes('redirect_uri=https%3A%2F%2Fshopify.example.test%2Fauth%2Fcallback'), raw);
});

test('the address carries the single-use state it was given', () => {
	assert.equal(authorizeUrl().searchParams.get('state'), STATE);
});

test('two authorisations of the same store carry two different states', () => {
	// The state is what ties a return to the request that started it. An address
	// that ignored its argument would look correct and would bind nothing.
	const first = authorizeUrl({}, SHOP, 'first-state-value');
	const second = authorizeUrl({}, SHOP, 'second-state-value');

	assert.notEqual(first.href, second.href);
	assert.equal(first.searchParams.get('state'), 'first-state-value');
	assert.equal(second.searchParams.get('state'), 'second-state-value');
});

test('the address carries these four parameters and no others', () => {
	// An extra parameter here is a value nobody decided to send to a third party.
	assert.deepEqual([...authorizeUrl().searchParams.keys()].sort(), [
		'client_id',
		'redirect_uri',
		'scope',
		'state',
	]);
});

/**
 * Values that are not the normalised permanent domain of a Shopify store.
 *
 * Each one reaches this function only if a caller skipped `normalizeShopDomain`,
 * and each one, composed, would produce a working authorisation against the
 * wrong destination or none at all. The reason is the key, so an entry without
 * one does not compile.
 */
const NOT_A_NORMALISED_SHOP_DOMAIN: Readonly<Record<string, readonly string[]>> = {
	'a custom selling domain, which Shopify does not authorise against': ['mystore.com', 'shop.mystore.example'],
	'a foreign host that merely CONTAINS the permanent suffix': [
		'evil.myshopify.com.attacker.net',
		'myshopify.com.attacker.net',
	],
	'not lowercased, so it is not the value the normaliser produces': [
		'MyStore.myshopify.com',
		'FACTUAREA-DEV.myshopify.com',
	],
	'carrying a scheme, a path, a query or a port, none of which a store key has': [
		'https://mystore.myshopify.com',
		'mystore.myshopify.com/admin',
		'mystore.myshopify.com:8443',
	],
	'not a legal host label, or no handle at all': ['-mystore.myshopify.com', '.myshopify.com', ''],
	'a handle past the sixty character ceiling the backend also enforces': [`${'a'.repeat(61)}.myshopify.com`],
};

test('a value that is not a normalised store domain never gets composed into an address', () => {
	for (const [reason, values] of Object.entries(NOT_A_NORMALISED_SHOP_DOMAIN)) {
		for (const value of values) {
			assert.throws(
				() => buildAuthorizeUrl(value, STATE, testConfig()),
				(error: unknown) => {
					assert.ok(
						error instanceof ShopDomainRejected,
						`"${value}" was accepted or failed with the wrong error (${reason})`,
					);
					assert.equal(error.code, 'shop_domain_rejected');

					return true;
				},
				`"${value}" must be refused: ${reason}`,
			);
		}
	}
});

test('the sixty character handle ceiling is a boundary and not a rough limit', () => {
	// One character either side of the measured ceiling, so a rewrite of the
	// expression cannot pass by being merely close.
	assert.doesNotThrow(() => buildAuthorizeUrl(`${'a'.repeat(60)}.myshopify.com`, STATE, testConfig()));
	assert.throws(() => buildAuthorizeUrl(`${'a'.repeat(61)}.myshopify.com`, STATE, testConfig()));
});

test('a refused domain composes nothing at all', () => {
	// The failure is not "an address with a bad host": it is no address. Anything
	// returned here would be a destination somebody could still be redirected to.
	let returned: unknown = 'not called';

	try {
		returned = buildAuthorizeUrl('mystore.com', STATE, testConfig());
	} catch {
		returned = 'threw';
	}

	assert.equal(returned, 'threw');
});
