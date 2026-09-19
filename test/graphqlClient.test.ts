import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SHOPIFY_REQUEST_HEADERS } from '../src/contract/constants.js';
import { CredentialRevoked } from '../src/contract/errors.js';
import type { StoreSession } from '../src/contract/types.js';
import { SHOP_AND_GRANT_DOCUMENT, type ShopAndGrantResult } from '../src/admin/documents.js';
import {
	ADMIN_REQUEST_TIMEOUT_MS,
	AdminApiError,
	AdminGraphQLError,
	AdminHttpError,
	AdminRequestTimedOut,
	AdminTransportError,
	createAdminGraphQLClient,
	type AdminFetch,
	type AdminFetchInit,
} from '../src/admin/graphqlClient.js';

/**
 * The store this file talks to.
 *
 * The token is stored ENCRYPTED, and this file never pretends otherwise: the
 * client is given a `resolveAccessToken` that turns the stored ciphertext into the
 * value to send, which is exactly how `decryptToken` is wired in production. The
 * two strings are deliberately different so a test can tell which one travelled.
 */
const SESSION: StoreSession = {
	shopDomain: 'mystore.myshopify.com',
	encryptedAccessToken: 'stored-ciphertext-not-a-token',
	installedAt: '2026-09-01T09:00:00.000Z',
	lastAccessedAt: '2026-09-03T09:00:00.000Z',
};

/** What `resolveAccessToken` hands back. Never expected in any message. */
const DECRYPTED_TOKEN = 'shpat-decrypted-token-value';

/** A recorded call, so the request can be asserted on after the fact. */
interface RecordedCall {
	url: string;
	init: AdminFetchInit;
}

/** A transport that answers with one canned status and body, and records the call. */
function transportAnswering(status: number, body: string, calls: RecordedCall[]): AdminFetch {
	return (url, init) => {
		calls.push({ url, init });

		return Promise.resolve({
			status,
			text: () => Promise.resolve(body),
		});
	};
}

/** Build a client over a given transport, with the version pinned by hand. */
function clientOver(transport: AdminFetch, timeoutMs?: number) {
	return createAdminGraphQLClient({
		// In production this is `(session) => decryptToken(session.encryptedAccessToken, key)`.
		// Injected, so this module never holds key material and no test needs an environment.
		resolveAccessToken: (session) => {
			assert.equal(session.shopDomain, SESSION.shopDomain);
			assert.equal(session.encryptedAccessToken, SESSION.encryptedAccessToken);

			return DECRYPTED_TOKEN;
		},
		apiVersion: '2026-01',
		fetch: transport,
		...(timeoutMs === undefined ? {} : { timeoutMs }),
	});
}

test('OUTCOME 1 — a correct answer returns the data of the query', async () => {
	const calls: RecordedCall[] = [];
	const answer: ShopAndGrantResult = {
		shop: { name: 'My Store', myshopifyDomain: 'mystore.myshopify.com' },
		currentAppInstallation: { accessScopes: [{ handle: 'read_orders' }, { handle: 'write_products' }] },
	};
	const client = clientOver(transportAnswering(200, JSON.stringify({ data: answer }), calls));

	const result = await client.query<ShopAndGrantResult>(SESSION, SHOP_AND_GRANT_DOCUMENT);

	assert.deepEqual(result, answer);
	assert.equal(calls.length, 1);
});

test('the request is composed with the pinned version, the store credential and a deadline', async () => {
	const calls: RecordedCall[] = [];
	const client = clientOver(transportAnswering(200, JSON.stringify({ data: { shop: null } }), calls));

	await client.query(SESSION, SHOP_AND_GRANT_DOCUMENT, { first: 1 });

	const call = calls[0];
	assert.ok(call !== undefined);

	// The path carries the pinned version. This is the single emitter, so this is
	// the only URL in the app that has to be right.
	assert.equal(call.url, 'https://mystore.myshopify.com/admin/api/2026-01/graphql.json');
	assert.equal(call.init.method, 'POST');
	assert.equal(call.init.headers['Content-Type'], 'application/json');

	// The credential travels in Shopify's header and in nothing else, and it is the
	// DECRYPTED value, not the stored ciphertext.
	assert.equal(call.init.headers[SHOPIFY_REQUEST_HEADERS.adminAccessToken], DECRYPTED_TOKEN);
	assert.equal(SHOPIFY_REQUEST_HEADERS.adminAccessToken, 'X-Shopify-Access-Token');
	assert.ok(!call.url.includes(DECRYPTED_TOKEN), 'the credential must never travel in the URL');
	assert.ok(!call.init.body.includes(DECRYPTED_TOKEN), 'the credential must never travel in the body');

	assert.deepEqual(JSON.parse(call.init.body), { query: SHOP_AND_GRANT_DOCUMENT, variables: { first: 1 } });
	assert.equal(call.init.signal.aborted, false, 'a live deadline is attached to every call');
});

test('a query with no variables sends no variables key', async () => {
	const calls: RecordedCall[] = [];
	const client = clientOver(transportAnswering(200, JSON.stringify({ data: { shop: null } }), calls));

	await client.query(SESSION, SHOP_AND_GRANT_DOCUMENT);

	const call = calls[0];
	assert.ok(call !== undefined);
	assert.deepEqual(JSON.parse(call.init.body), { query: SHOP_AND_GRANT_DOCUMENT });
});

test('OUTCOME 2 — HTTP 200 with errors in the body is a failure, not an empty store', async () => {
	// The failure that looks like a success: GraphQL reports a refused query with
	// status 200 and an `errors` array. A client that branched on the status alone
	// would read the absent data as "this store has no name".
	const client = clientOver(
		transportAnswering(
			200,
			JSON.stringify({
				errors: [{ message: 'Field "myshopifyDomain" doesn\'t exist on type "Shop"' }, { message: 'Throttled' }],
				data: null,
			}),
			[],
		),
	);

	const error = await captureRejection(() => client.query(SESSION, SHOP_AND_GRANT_DOCUMENT));

	assert.ok(error instanceof AdminGraphQLError);
	assert.equal(error.code, 'admin_graphql_error');
	assert.equal(error.shopDomain, SESSION.shopDomain);
	assert.deepEqual(error.errorMessages, ['Field "myshopifyDomain" doesn\'t exist on type "Shop"', 'Throttled']);
	assert.match(error.message, /Throttled/);
});

test('errors alongside partial data are still a failure', async () => {
	// GraphQL may answer with both. Treating a partial answer as a whole one is how
	// a screen renders half a store as if it were all of it.
	const client = clientOver(
		transportAnswering(200, JSON.stringify({ errors: [{ message: 'Access denied for field' }], data: { shop: {} } }), []),
	);

	const error = await captureRejection(() => client.query(SESSION, SHOP_AND_GRANT_DOCUMENT));

	assert.ok(error instanceof AdminGraphQLError);
});

test('OUTCOME 3 — an authorisation rejection is the typed revoked-credential signal', async () => {
	// 401 and 403 are NOT reported as a generic failure: they are the signal that
	// triggers a fresh authorisation (design.md D10). Swallowing them into a 500
	// turns a self-healing case into an app the merchant cannot reopen.
	for (const status of [401, 403]) {
		const client = clientOver(transportAnswering(status, '{"errors":[{"message":"Invalid API key or access token"}]}', []));

		const error = await captureRejection(() => client.query(SESSION, SHOP_AND_GRANT_DOCUMENT));

		assert.ok(error instanceof CredentialRevoked, `HTTP ${status} must produce CredentialRevoked`);
		assert.equal(error.code, 'credential_revoked');
		assert.match(error.message, /mystore\.myshopify\.com/);
	}
});

test('OUTCOME 4 — a request that outlives its deadline fails as a timeout', async () => {
	// The transport behaves like a real one: it never answers, and it rejects when
	// the deadline aborts it. That exercises the actual AbortSignal path rather
	// than a fabricated error shape.
	const hanging: AdminFetch = (_url, init) =>
		new Promise((_resolve, reject) => {
			init.signal.addEventListener('abort', () => {
				reject(init.signal.reason);
			});
		});

	const client = clientOver(hanging, 20);

	const error = await captureRejection(() => client.query(SESSION, SHOP_AND_GRANT_DOCUMENT));

	assert.ok(error instanceof AdminRequestTimedOut);
	assert.equal(error.code, 'admin_timed_out');
	assert.equal(error.timeoutMs, 20);
	assert.match(error.message, /within 20 ms/);
});

test('the four outcomes are distinguishable, and none of them is an untyped Error', async () => {
	// The point of the whole exercise: a caller has to be able to branch, and the
	// action for each is different. A bare `new Error('request failed')` would make
	// all four the same event.
	const answers: ReadonlyArray<{ readonly transport: AdminFetch; readonly code: string }> = [
		{
			transport: transportAnswering(200, JSON.stringify({ errors: [{ message: 'nope' }] }), []),
			code: 'admin_graphql_error',
		},
		{ transport: transportAnswering(401, '', []), code: 'credential_revoked' },
		{ transport: transportAnswering(500, 'upstream exploded', []), code: 'admin_http_error' },
		{ transport: transportAnswering(200, 'not json at all', []), code: 'admin_transport_failed' },
	];

	const seen: string[] = [];

	for (const answer of answers) {
		const error = await captureRejection(() => clientOver(answer.transport).query(SESSION, SHOP_AND_GRANT_DOCUMENT));

		assert.ok(
			error instanceof AdminApiError || error instanceof CredentialRevoked,
			`every failure is typed; got ${error.constructor.name}`,
		);
		assert.equal(error.code, answer.code);
		assert.notEqual(error.constructor.name, 'Error', 'a bare Error would erase the difference between the outcomes');
		seen.push(error.code);
	}

	assert.equal(new Set(seen).size, answers.length, 'the outcomes must not collapse onto one another');
});

test('an unexpected status is reported with the status, not swallowed', async () => {
	const client = clientOver(transportAnswering(429, '', []));

	const error = await captureRejection(() => client.query(SESSION, SHOP_AND_GRANT_DOCUMENT));

	assert.ok(error instanceof AdminHttpError);
	assert.equal(error.status, 429);
	assert.match(error.message, /HTTP 429/);
});

test('an answer that is not a GraphQL result is a transport failure, never a silent empty result', async () => {
	// An HTML error page from a proxy parses as neither, and returning `undefined`
	// here would surface as "the store has no name" three layers away.
	const cases: ReadonlyArray<{ readonly body: string; readonly hint: RegExp }> = [
		{ body: '<html>502 Bad Gateway</html>', hint: /not JSON/ },
		{ body: '"a bare string"', hint: /not an object/ },
		{ body: '{}', hint: /neither data nor errors/ },
		{ body: '{"data":null}', hint: /neither data nor errors/ },
	];

	for (const answer of cases) {
		const error = await captureRejection(() => clientOver(transportAnswering(200, answer.body, [])).query(SESSION, SHOP_AND_GRANT_DOCUMENT));

		assert.ok(error instanceof AdminTransportError, `body ${answer.body} must not pass as a result`);
		assert.match(error.message, answer.hint);
	}
});

test('a transport that fails before answering is not misreported as a timeout', async () => {
	const refusing: AdminFetch = () => Promise.reject(new Error('getaddrinfo ENOTFOUND mystore.myshopify.com'));

	const error = await captureRejection(() => clientOver(refusing).query(SESSION, SHOP_AND_GRANT_DOCUMENT));

	assert.ok(error instanceof AdminTransportError);
	assert.equal(error.code, 'admin_transport_failed');
	assert.match(error.message, /ENOTFOUND/);
});

test('no failure message ever carries the access token', async () => {
	// Messages reach logs, support tickets and screenshots, all of which have
	// different readers than the token does.
	const transports: readonly AdminFetch[] = [
		transportAnswering(200, JSON.stringify({ errors: [{ message: 'nope' }] }), []),
		transportAnswering(401, '', []),
		transportAnswering(503, '', []),
		transportAnswering(200, 'not json', []),
		() => Promise.reject(new Error('connection reset')),
	];

	for (const transport of transports) {
		const error = await captureRejection(() => clientOver(transport).query(SESSION, SHOP_AND_GRANT_DOCUMENT));

		assert.ok(!error.message.includes(DECRYPTED_TOKEN), 'the decrypted token must never reach a message');
		assert.ok(!error.message.includes(SESSION.encryptedAccessToken), 'the stored ciphertext must not either');
	}
});

test('the default deadline is the one measured against the backend connector', () => {
	assert.equal(ADMIN_REQUEST_TIMEOUT_MS, 15_000);
});

/** Run something that must reject, and hand back what it rejected with. */
async function captureRejection(run: () => Promise<unknown>): Promise<Error & { readonly code: string }> {
	try {
		await run();
	} catch (thrown) {
		assert.ok(thrown instanceof Error, 'everything this module rejects with is an Error');
		assert.ok(
			thrown instanceof AdminApiError || thrown instanceof CredentialRevoked,
			`untyped failure escaped: ${thrown.constructor.name}: ${thrown.message}`,
		);

		return thrown;
	}

	return assert.fail('expected the call to reject');
}
