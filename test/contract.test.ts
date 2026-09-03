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

test('the webhook routes are the three compliance topics plus the uninstall notice', () => {
	assert.deepEqual([...WEBHOOK_ROUTES], [...COMPLIANCE_WEBHOOK_ROUTES, ROUTES.appUninstalled]);
	assert.deepEqual(Object.values(WEBHOOK_TOPICS).sort(), [...WEBHOOK_ROUTES].sort());
});

test('no order topic is served by this app', () => {
	for (const topic of Object.keys(WEBHOOK_TOPICS)) {
		assert.ok(!topic.startsWith('orders/'), `${topic} belongs to the backend connector`);
		assert.ok(!topic.startsWith('refunds/'), `${topic} belongs to the backend connector`);
	}
});

test('the scopes requested here are exactly the two the backend adapter requests', () => {
	assert.deepEqual([...REQUESTED_SCOPES], ['read_orders', 'read_customers']);
	assert.ok(REQUESTED_SCOPES.every((scope) => scope.startsWith('read_')), 'no write scope may be requested');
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
