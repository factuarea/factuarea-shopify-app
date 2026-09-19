import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
	ADMIN_API_VERSION_PATTERN,
	API_VERSION_FRESHNESS_WARNING_DAYS,
	BROWSER_SIGNATURE_PARAMETER,
	COMPLIANCE_WEBHOOK_ROUTES,
	DEFAULT_ADMIN_API_VERSION,
	REQUESTED_SCOPES,
	ROUTES,
	SCOPE_JUSTIFICATIONS,
	SESSION_TOKEN_AUTHORIZATION_SCHEME,
	SHOPIFY_HEADERS,
	SHOPIFY_REQUEST_HEADERS,
	STATUS,
	WEBHOOK_ROUTES,
	WEBHOOK_TOPICS,
} from '../src/contract/constants.js';
import {
	STORE_SESSION_FIELDS,
	STORE_SESSION_FIELD_COUNT,
	STORE_SESSION_KEYS_ARE_CLOSED,
	type SessionTokenVerificationResult,
	type SignatureVerificationResult,
	type StoreSession,
	type WebhookReceiverResponse,
} from '../src/contract/types.js';
import {
	ConfigurationIncomplete,
	CredentialRevoked,
	InstallStateRejected,
	InvalidSignature,
	SessionTokenRejected,
	ShopDomainRejected,
	ShopifyAppError,
	UnknownApiVersion,
} from '../src/contract/errors.js';

test('every route is an absolute path and the set has no duplicates', () => {
	const paths = Object.values(ROUTES);

	for (const path of paths) {
		assert.ok(path.startsWith('/'), `${path} is not an absolute path`);
	}

	assert.equal(new Set(paths).size, paths.length, 'two routes share a path');
});

test('the three compliance routes are the three mandatory topics and nothing else', () => {
	assert.deepEqual([...COMPLIANCE_WEBHOOK_ROUTES], [
		'/webhooks/customers/data_request',
		'/webhooks/customers/redact',
		'/webhooks/shop/redact',
	]);
});

test('the webhook routes are the three compliance topics plus the two lifecycle notices', () => {
	assert.deepEqual(
		[...WEBHOOK_ROUTES],
		[...COMPLIANCE_WEBHOOK_ROUTES, ROUTES.appUninstalled, ROUTES.appScopesUpdate],
	);
	assert.deepEqual(Object.values(WEBHOOK_TOPICS).sort(), [...WEBHOOK_ROUTES].sort());
});

test('the scope-change notice is signed and routed, but is not a compliance endpoint', () => {
	// It has to be in all three, because each one drives a different thing: the
	// router serves the path, the topic map is what the manifest gate compares
	// against `shopify.app.toml`, and the signed set is what the guard iterates.
	assert.equal(ROUTES.appScopesUpdate, '/webhooks/app/scopes_update');
	assert.equal(WEBHOOK_TOPICS['app/scopes_update'], ROUTES.appScopesUpdate);
	assert.ok(
		([...WEBHOOK_ROUTES] as string[]).includes(ROUTES.appScopesUpdate),
		'the scope-change notice is signed, so it must go through the same guard as the other four',
	);

	// And it must NOT be in the compliance set. That list is the promise the
	// submission makes about which endpoints answer exactly 401 to the review's
	// deliberately wrong signature; adding a fourth would change what that
	// promise covers without anyone deciding to.
	assert.ok(
		!([...COMPLIANCE_WEBHOOK_ROUTES] as string[]).includes(ROUTES.appScopesUpdate),
		'the compliance set is the three topics the review probes, and it stays at three',
	);
	assert.equal(COMPLIANCE_WEBHOOK_ROUTES.length, 3);
});

test('no order topic is served by this app', () => {
	for (const topic of Object.keys(WEBHOOK_TOPICS)) {
		assert.ok(!topic.startsWith('orders/'), `${topic} belongs to the backend connector`);
		assert.ok(!topic.startsWith('refunds/'), `${topic} belongs to the backend connector`);
	}
});

test('the scopes requested here are exactly the seven the backend adapter requests', () => {
	// By name AND by order: this is the list that travels in the `scope` parameter
	// of the authorisation URL, and the backend connector composes the same one
	// from `ShopifyOAuthAdapter::REQUIRED_SCOPES`. Comparing them as sets would let
	// two orderings through that Shopify presents differently.
	assert.deepEqual(
		[...REQUESTED_SCOPES],
		[
			'read_orders',
			'read_customers',
			'write_products',
			'write_inventory',
			'write_merchant_managed_fulfillment_orders',
			'write_third_party_fulfillment_orders',
			'write_orders',
		],
	);
});

test('every requested scope is justified, and no justification is an orphan', () => {
	const justified = Object.keys(SCOPE_JUSTIFICATIONS);

	// Both directions, because they fail for different reasons and a reader needs
	// to know which one happened: a scope with no entry is a permission nobody can
	// explain to the reviewer, and an entry with no scope is a document describing
	// an app that no longer exists.
	for (const scope of REQUESTED_SCOPES) {
		assert.ok(
			justified.includes(scope),
			`${scope} is requested but has no written justification in SCOPE_JUSTIFICATIONS`,
		);
	}

	for (const scope of justified) {
		assert.ok(
			([...REQUESTED_SCOPES] as string[]).includes(scope),
			`${scope} is justified but no longer requested: the justification is an orphan`,
		);
	}

	assert.equal(justified.length, REQUESTED_SCOPES.length);

	for (const [scope, justification] of Object.entries(SCOPE_JUSTIFICATIONS)) {
		assert.ok(justification.reason.length > 0, `${scope} has an empty reason`);
		assert.ok(justification.exercisedBy.length > 0, `${scope} does not say who exercises it`);
	}
});

test('the pinned API version matches the backend pin and its declared shape', () => {
	assert.equal(DEFAULT_ADMIN_API_VERSION, '2026-01');
	assert.ok(ADMIN_API_VERSION_PATTERN.test(DEFAULT_ADMIN_API_VERSION));
	assert.equal(API_VERSION_FRESHNESS_WARNING_DAYS, 90);
});

test('incoming header names are lowercase and the outgoing one keeps its casing', () => {
	for (const name of Object.values(SHOPIFY_HEADERS)) {
		assert.equal(name, name.toLowerCase(), `${name} must be lowercase to be looked up in Node`);
	}

	assert.equal(SHOPIFY_REQUEST_HEADERS.adminAccessToken, 'X-Shopify-Access-Token');
	assert.equal(SESSION_TOKEN_AUTHORIZATION_SCHEME, 'Bearer');
	assert.equal(BROWSER_SIGNATURE_PARAMETER, 'hmac');
});

test('a rejected compliance notice answers exactly 401', () => {
	assert.equal(STATUS.complianceWebhookRejected, 401);
	assert.notEqual(STATUS.complianceWebhookRejected, 403);
	assert.notEqual(STATUS.complianceWebhookRejected, 422);
	assert.equal(STATUS.webhookAccepted, 200);
	assert.equal(STATUS.redirect, 302);
	assert.equal(STATUS.installEntryRejected, 400);
});

test('the stored session record is closed at four fields', () => {
	assert.equal(STORE_SESSION_FIELD_COUNT, 4);
	assert.equal(STORE_SESSION_FIELDS.length, 4);
	assert.equal(STORE_SESSION_KEYS_ARE_CLOSED, true);
	assert.deepEqual([...STORE_SESSION_FIELDS], [
		'shopDomain',
		'encryptedAccessToken',
		'installedAt',
		'lastAccessedAt',
	]);
});

test('no stored field is named after buyer data', () => {
	const forbidden = ['name', 'email', 'phone', 'address', 'taxid', 'customer', 'buyer'];

	for (const field of STORE_SESSION_FIELDS) {
		for (const fragment of forbidden) {
			assert.ok(!field.toLowerCase().includes(fragment), `${field} looks like buyer data`);
		}
	}
});

test('the cross-module result types are usable as declared', () => {
	const session: StoreSession = {
		shopDomain: 'example.myshopify.com',
		encryptedAccessToken: 'ciphertext',
		installedAt: '2026-09-03T00:00:00.000Z',
		lastAccessedAt: '2026-09-03T00:00:00.000Z',
	};
	assert.equal(Object.keys(session).length, STORE_SESSION_FIELD_COUNT);

	const signature: SignatureVerificationResult = { outcome: 'invalid' };
	assert.equal(signature.outcome, 'invalid');

	const token: SessionTokenVerificationResult = {
		outcome: 'valid',
		shopDomain: 'example.myshopify.com',
		expiresAt: '2026-09-03T00:01:00.000Z',
	};
	assert.equal(token.outcome === 'valid' ? token.shopDomain : null, 'example.myshopify.com');

	const rejection: WebhookReceiverResponse = { status: STATUS.complianceWebhookRejected, headers: {}, body: '' };
	assert.equal(rejection.body, '');
});

const errors: ReadonlyArray<readonly [ShopifyAppError, string]> = [
	[InvalidSignature.webhookBody(), 'invalid_signature'],
	[InvalidSignature.browserRequest(), 'invalid_signature'],
	[InstallStateRejected.unknownOrAlreadyUsed('example.myshopify.com'), 'install_state_rejected'],
	[InstallStateRejected.shopMismatch('example.myshopify.com'), 'install_state_rejected'],
	[ShopDomainRejected.missing(), 'shop_domain_rejected'],
	[ShopDomainRejected.malformed(), 'shop_domain_rejected'],
	[new SessionTokenRejected('expired'), 'session_token_rejected'],
	[new CredentialRevoked('example.myshopify.com'), 'credential_revoked'],
	[new UnknownApiVersion('2019-04'), 'unknown_api_version'],
	[new ConfigurationIncomplete('APP_URL', 'is not set, and this app cannot run without it.'), 'configuration_incomplete'],
];

test('every error is a typed Error carrying its stable code', () => {
	for (const [error, code] of errors) {
		assert.ok(error instanceof Error);
		assert.ok(error instanceof ShopifyAppError);
		assert.equal(error.code, code);
		assert.equal(error.name, error.constructor.name);
	}
});

test('every error message names a cause and a next step, in English', () => {
	for (const [error] of errors) {
		assert.ok(error.message.length > 80, `${error.name} message is too short to say what to do`);
		assert.match(error.message, /[.]$/, `${error.name} message is not a finished sentence`);
		// Spanish-only characters would mean the English-only gate has something to
		// find in the one file it must never find anything in.
		assert.ok(!/[áéíóúñ¿¡]/i.test(error.message), `${error.name} message is not in English`);
	}
});

test('no error message can leak a secret, because none interpolates one', () => {
	const secrets = ['shpss_', 'shpat_', 'Bearer ', 'hmac='];

	for (const [error] of errors) {
		for (const secret of secrets) {
			assert.ok(!error.message.includes(secret), `${error.name} message looks like it carries a credential`);
		}
	}
});

test('a rejected session token carries its reason and never the token', () => {
	const rejected = new SessionTokenRejected('audience');

	assert.equal(rejected.reason, 'audience');
	assert.ok(!rejected.message.includes('audience'), 'the message must not tell a caller which check failed');
});

test('an incomplete configuration names its key', () => {
	const error = new ConfigurationIncomplete('SESSION_ENCRYPTION_KEY', 'is not set, and this app cannot run without it.');

	assert.equal(error.key, 'SESSION_ENCRYPTION_KEY');
	assert.match(error.message, /SESSION_ENCRYPTION_KEY/);
});
