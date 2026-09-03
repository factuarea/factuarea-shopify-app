import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { BROWSER_SIGNATURE_PARAMETER, ROUTES, STATUS } from '../src/contract/constants.js';
import type { StoreSession } from '../src/contract/types.js';
import { issueInstallState } from '../src/security/installState.js';
import { decryptToken } from '../src/sessions/encryption.js';
import { FileSessionStore, type SessionStore } from '../src/sessions/sessionStore.js';
import {
	createOAuthCallbackHandler,
	STATUS_INSTALL_FAILED,
	STATUS_TOKEN_EXCHANGE_FAILED,
	type OAuthCallbackRequest,
} from '../src/oauth/callback.js';
import { TokenExchangeRejected, type TokenExchange } from '../src/oauth/tokenExchange.js';

/**
 * Phase 9, second half: the authorisation return.
 *
 * What every test here is really asserting is an ORDER. The handler has five
 * steps and the whole security of the file is that none of them runs before the
 * one above it, so the interesting assertion is almost never the status code: it
 * is that THE EXCHANGE WAS NOT CALLED and THE STORE WAS NOT WRITTEN. Both are
 * recorded by the doubles below, and both are asserted on every rejection path
 * — a 400 with a credential quietly stored behind it would satisfy a status
 * assertion and would be the exact failure this file exists to catch.
 *
 * The signature is computed here, by hand, from the rule Shopify documents. That
 * is deliberate and it is not a second implementation of the check: what proves
 * the RULE is `test/vectors/browser-request-signature.json`, whose digests were
 * produced once outside this repository and which
 * `test/browserRequestSignature.test.ts` reads rather than recomputes. Here the
 * signature is a fixture — the thing under test is what the handler does with a
 * return that carries a good one, and with one that does not.
 */

const SHOP = 'store-alpha.myshopify.com';
const OTHER_SHOP = 'store-beta.myshopify.com';

/** Shaped like a real one-time authorisation code. Never expected in any output. */
const CODE = 'c0de-1a2b3c4d5e6f708192a3b4c5d6e7f8';

/** Shaped like a real Shopify offline access token. Never expected in any output. */
const TOKEN = 'shpat_invented_for_tests_not_a_real_token';

const CLIENT_ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const CLIENT_SECRET = 'shpss_invented_for_tests_second_secret';

/** 32 bytes of key material, invented for this file. */
const ENCRYPTION_KEY = '3f8b1c9d2e4a6075b8d3f1e0a9c7b5d4e2f0a8c6b4d2e0f8a6c4b2d0e8f6a4c2';

const CONFIG = {
	appUrl: 'https://shopify.factuarea.com',
	shopifyClientId: CLIENT_ID,
	shopifyClientSecret: CLIENT_SECRET,
	sessionEncryptionKey: ENCRYPTION_KEY,
};

/** The instant every session record in this file is stamped with. */
const NOW = new Date('2026-09-03T10:15:00.000Z');

/**
 * The browser-request signature, transcribed from the rule Shopify documents.
 *
 * Sort by RAW KEY, escape `%`, `&` and `=` in keys and `%` and `&` in values
 * (`%` first, both times), join as `key=value` with `&`, digest with HMAC-SHA256
 * in lowercase hexadecimal. See the file header for why this is a fixture
 * generator and not a second implementation.
 */
function sign(parameters: Readonly<Record<string, string>>, secret: string): string {
	const message = Object.entries(parameters)
		.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
		.map(
			([key, value]) =>
				`${key.replaceAll('%', '%25').replaceAll('&', '%26').replaceAll('=', '%3D')}=` +
				`${value.replaceAll('%', '%25').replaceAll('&', '%26')}`,
		)
		.join('&');

	return createHmac('sha256', secret).update(message, 'utf8').digest('hex');
}

/** A return URL carrying the given parameters and a valid signature over them. */
function signedReturn(parameters: Readonly<Record<string, string>>): OAuthCallbackRequest {
	return returnCarrying({ ...parameters, [BROWSER_SIGNATURE_PARAMETER]: sign(parameters, CLIENT_SECRET) });
}

/** A return URL carrying exactly the given parameters, signature included or not. */
function returnCarrying(parameters: Readonly<Record<string, string>>): OAuthCallbackRequest {
	const query = new URLSearchParams(parameters);

	return { url: `${ROUTES.oauthCallback}?${query.toString()}` };
}

/** The parameters a genuine return from Shopify carries, minus the signature. */
function returnParameters(shop: string, state: string): Record<string, string> {
	return {
		code: CODE,
		host: 'YWRtaW4uc2hvcGlmeS5jb20vc3RvcmUvc3RvcmUtYWxwaGE',
		shop,
		state,
		timestamp: '1788436500',
	};
}

/** A session store that records every write and never touches a disk. */
interface RecordingStore extends SessionStore {
	readonly writes: StoreSession[];
	readonly deletes: string[];
}

function recordingStore(): RecordingStore {
	const sessions = new Map<string, StoreSession>();
	const writes: StoreSession[] = [];
	const deletes: string[] = [];

	return {
		writes,
		deletes,
		put(session) {
			writes.push(session);
			sessions.set(session.shopDomain, session);

			return Promise.resolve();
		},
		get(shopDomain) {
			return Promise.resolve(sessions.get(shopDomain) ?? null);
		},
		delete(shopDomain) {
			deletes.push(shopDomain);
			sessions.delete(shopDomain);

			return Promise.resolve();
		},
		purgeExpired() {
			return Promise.resolve(0);
		},
	};
}

/** A recorded exchange call. */
interface ExchangeCall {
	shop: string;
	code: string;
}

/** An exchange that records what it was asked and answers with the token. */
function recordingExchange(calls: ExchangeCall[]): TokenExchange {
	return (shop, code) => {
		calls.push({ shop, code });

		return Promise.resolve(TOKEN);
	};
}

/** Build the handler over the doubles, with the clock pinned. */
function handlerOver(sessionStore: SessionStore, exchange: TokenExchange) {
	return createOAuthCallbackHandler({ config: CONFIG, sessionStore, exchange, now: () => NOW });
}

test('OUTCOME 1 — a valid return stores an encrypted session and redirects into the admin', async () => {
	const store = recordingStore();
	const calls: ExchangeCall[] = [];
	const state = issueInstallState(SHOP);

	const response = await handlerOver(store, recordingExchange(calls))(
		signedReturn(returnParameters(SHOP, state)),
	);

	assert.equal(response.status, STATUS.redirect);
	assert.equal(response.headers['Location'], `https://${SHOP}/admin/apps/${CLIENT_ID}`);
	assert.equal(response.body, '');

	assert.deepEqual(calls, [{ shop: SHOP, code: CODE }]);
	assert.equal(store.writes.length, 1);

	const written = store.writes[0];

	assert.ok(written !== undefined);
	assert.equal(written.shopDomain, SHOP);
	assert.equal(written.installedAt, NOW.toISOString());
	assert.equal(written.lastAccessedAt, NOW.toISOString());

	// Encrypted, and encrypted with the configured key: a record holding the
	// token in the clear would satisfy every other assertion in this test.
	assert.ok(!written.encryptedAccessToken.includes(TOKEN));
	assert.equal(decryptToken(written.encryptedAccessToken, ENCRYPTION_KEY), TOKEN);
});

test('the redirect goes to the app INSIDE the admin, never to this app own screen', async () => {
	const store = recordingStore();
	const state = issueInstallState(SHOP);

	const response = await handlerOver(store, recordingExchange([]))(signedReturn(returnParameters(SHOP, state)));

	const location = response.headers['Location'];

	assert.ok(location !== undefined);

	const target = new URL(location);

	// Outside the admin there is no App Bridge, so there is no session token and
	// the embedded screen could only answer a rejection. The admin is what loads
	// this app in a frame and supplies the token.
	assert.equal(target.host, SHOP);
	assert.equal(target.pathname, `/admin/apps/${CLIENT_ID}`);
	assert.notEqual(target.origin, CONFIG.appUrl);
	assert.notEqual(target.pathname, ROUTES.embeddedScreen);
});

test('OUTCOME 2 — an invalid signature exchanges nothing and stores nothing', async () => {
	const store = recordingStore();
	const calls: ExchangeCall[] = [];
	const state = issueInstallState(SHOP);
	const parameters = returnParameters(SHOP, state);

	const response = await handlerOver(store, recordingExchange(calls))(
		// A signature over the right shape and the wrong secret: the only thing
		// wrong with this return is the one thing that matters.
		returnCarrying({ ...parameters, [BROWSER_SIGNATURE_PARAMETER]: sign(parameters, 'not-the-secret') }),
	);

	assert.equal(response.status, STATUS.installEntryRejected);
	assert.deepEqual(calls, []);
	assert.deepEqual(store.writes, []);
	assert.deepEqual(store.deletes, []);
});

test('a return with no signature at all is rejected the same way, and still exchanges nothing', async () => {
	const store = recordingStore();
	const calls: ExchangeCall[] = [];

	const response = await handlerOver(store, recordingExchange(calls))(
		returnCarrying(returnParameters(SHOP, issueInstallState(SHOP))),
	);

	assert.equal(response.status, STATUS.installEntryRejected);
	assert.deepEqual(calls, []);
	assert.deepEqual(store.writes, []);
});

test('a signature that covers a DIFFERENT shop than the one sent is rejected', async () => {
	const store = recordingStore();
	const calls: ExchangeCall[] = [];
	const state = issueInstallState(OTHER_SHOP);
	const parameters = returnParameters(OTHER_SHOP, state);

	// Signed for the other store, then the shop swapped in the query. This is the
	// return a third party composes, and it is why the signature is step 1.
	const response = await handlerOver(store, recordingExchange(calls))(
		returnCarrying({
			...parameters,
			shop: SHOP,
			[BROWSER_SIGNATURE_PARAMETER]: sign(parameters, CLIENT_SECRET),
		}),
	);

	assert.equal(response.status, STATUS.installEntryRejected);
	assert.deepEqual(calls, []);
	assert.deepEqual(store.writes, []);
});

test('OUTCOME 3 — a state that was already spent exchanges nothing the second time', async () => {
	const store = recordingStore();
	const calls: ExchangeCall[] = [];
	const handler = handlerOver(store, recordingExchange(calls));
	const request = signedReturn(returnParameters(SHOP, issueInstallState(SHOP)));

	const first = await handler(request);

	assert.equal(first.status, STATUS.redirect);
	assert.equal(calls.length, 1);
	assert.equal(store.writes.length, 1);

	// The same URL again: a genuine replay, signature and all. Only the state has
	// changed, because spending it is what the first call did.
	const second = await handler(request);

	assert.equal(second.status, STATUS.installEntryRejected);
	assert.equal(calls.length, 1, 'the replayed return exchanged a second code');
	assert.equal(store.writes.length, 1, 'the replayed return wrote a second session');
});

test('a state that was never minted exchanges nothing', async () => {
	const store = recordingStore();
	const calls: ExchangeCall[] = [];

	const response = await handlerOver(store, recordingExchange(calls))(
		signedReturn(returnParameters(SHOP, 'JQNzn7Ck0lMrgg-J3xL8s7Ph1kkQ2CPKPmrjmzM_bBM')),
	);

	assert.equal(response.status, STATUS.installEntryRejected);
	assert.deepEqual(calls, []);
	assert.deepEqual(store.writes, []);
});

test('a return carrying no state at all exchanges nothing', async () => {
	const store = recordingStore();
	const calls: ExchangeCall[] = [];
	const { state: _state, ...withoutState } = returnParameters(SHOP, issueInstallState(SHOP));

	const response = await handlerOver(store, recordingExchange(calls))(signedReturn(withoutState));

	assert.equal(response.status, STATUS.installEntryRejected);
	assert.deepEqual(calls, []);
	assert.deepEqual(store.writes, []);
});

test('OUTCOME 4 — a state minted for ANOTHER store exchanges nothing', async () => {
	const store = recordingStore();
	const calls: ExchangeCall[] = [];

	// The state is genuine and unspent; it just does not belong to this store.
	// Without this check, a return composed by a third party becomes a stored
	// credential for a store that never authorised anything.
	const response = await handlerOver(store, recordingExchange(calls))(
		signedReturn(returnParameters(SHOP, issueInstallState(OTHER_SHOP))),
	);

	assert.equal(response.status, STATUS.installEntryRejected);
	assert.deepEqual(calls, []);
	assert.deepEqual(store.writes, []);
});

test('a mismatched state is BURNT, so it cannot be retried until the right store is found', async () => {
	const store = recordingStore();
	const calls: ExchangeCall[] = [];
	const handler = handlerOver(store, recordingExchange(calls));
	const state = issueInstallState(OTHER_SHOP);

	await handler(signedReturn(returnParameters(SHOP, state)));

	// Presented again, this time to the store it was actually minted for. It must
	// still fail: one presentation of a state, one outcome, whatever the outcome.
	const second = await handler(signedReturn(returnParameters(OTHER_SHOP, state)));

	assert.equal(second.status, STATUS.installEntryRejected);
	assert.deepEqual(calls, []);
	assert.deepEqual(store.writes, []);
});

test('a shop domain that is not a Shopify store domain exchanges nothing', async () => {
	const store = recordingStore();
	const calls: ExchangeCall[] = [];

	for (const shop of ['evil.example.com', 'store-alpha.myshopify.com.evil.example', '', 'store alpha']) {
		const response = await handlerOver(store, recordingExchange(calls))(
			signedReturn({ ...returnParameters(SHOP, issueInstallState(SHOP)), shop }),
		);

		assert.equal(response.status, STATUS.installEntryRejected, `"${shop}" was not rejected`);
	}

	assert.deepEqual(calls, []);
	assert.deepEqual(store.writes, []);
});

test('a return carrying no code exchanges nothing and stores nothing', async () => {
	const store = recordingStore();
	const calls: ExchangeCall[] = [];
	const { code: _code, ...withoutCode } = returnParameters(SHOP, issueInstallState(SHOP));

	const response = await handlerOver(store, recordingExchange(calls))(signedReturn(withoutCode));

	assert.equal(response.status, STATUS.installEntryRejected);
	assert.deepEqual(calls, []);
	assert.deepEqual(store.writes, []);
});

test('a refused exchange answers 502 and stores nothing', async () => {
	const store = recordingStore();
	const refusing: TokenExchange = (shop) => Promise.reject(TokenExchangeRejected.providerRefused(shop, 400));

	const response = await handlerOver(store, refusing)(signedReturn(returnParameters(SHOP, issueInstallState(SHOP))));

	// 502 and not 400: the return itself verified, so nothing about the request
	// was malformed. And not 500, which would send an operator to this repository
	// instead of to the status page of the provider.
	assert.equal(response.status, STATUS_TOKEN_EXCHANGE_FAILED);
	assert.deepEqual(store.writes, []);
});

test('a session store that cannot write answers 500 and never redirects', async () => {
	const failing: SessionStore = {
		put: () => Promise.reject(new Error('EACCES: permission denied')),
		get: () => Promise.resolve(null),
		delete: () => Promise.resolve(),
		purgeExpired: () => Promise.resolve(0),
	};

	const response = await handlerOver(failing, recordingExchange([]))(
		signedReturn(returnParameters(SHOP, issueInstallState(SHOP))),
	);

	assert.equal(response.status, STATUS_INSTALL_FAILED);
	assert.equal(response.headers['Location'], undefined);
});

test('an unexpected failure is not flattened into a rejection that blames the merchant', async () => {
	const store = recordingStore();
	const exploding: TokenExchange = () => Promise.reject(new TypeError('a bug in this app'));

	await assert.rejects(
		() => handlerOver(store, exploding)(signedReturn(returnParameters(SHOP, issueInstallState(SHOP)))),
		TypeError,
	);

	assert.deepEqual(store.writes, []);
});

test('a request whose URL cannot be parsed is rejected, not thrown', async () => {
	const store = recordingStore();
	const calls: ExchangeCall[] = [];

	const response = await handlerOver(store, recordingExchange(calls))({ url: 'http://[' });

	assert.equal(response.status, STATUS.installEntryRejected);
	assert.deepEqual(calls, []);
	assert.deepEqual(store.writes, []);
});

test('the stored FILE holds no token in the clear', async () => {
	const directory = mkdtempSync(join(tmpdir(), 'factuarea-shopify-callback-'));

	try {
		const store = new FileSessionStore(directory);
		const handler = createOAuthCallbackHandler({
			config: CONFIG,
			sessionStore: store,
			exchange: recordingExchange([]),
			now: () => NOW,
		});

		const response = await handler(signedReturn(returnParameters(SHOP, issueInstallState(SHOP))));

		assert.equal(response.status, STATUS.redirect);

		const files = readdirSync(directory);

		assert.deepEqual(files, [`${SHOP}.json`]);

		const name = files[0];

		assert.ok(name !== undefined);

		const contents = readFileSync(join(directory, name), 'utf8');

		// The bytes on disk, not the object that was handed to the store: this is
		// the assertion the Protected Customer Data dossier points at when it says
		// the credential is encrypted at rest.
		assert.ok(!contents.includes(TOKEN));
		assert.ok(!contents.includes(CODE));
		assert.ok(!contents.includes(ENCRYPTION_KEY));

		const record = JSON.parse(contents) as StoreSession;

		assert.equal(decryptToken(record.encryptedAccessToken, ENCRYPTION_KEY), TOKEN);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
});

test('NO REJECTION BODY CARRIES THE CODE, THE TOKEN OR THE APPLICATION SECRET', async () => {
	const store = recordingStore();
	const state = issueInstallState(SHOP);
	const parameters = returnParameters(SHOP, state);

	const responses = [
		await handlerOver(store, recordingExchange([]))(
			returnCarrying({ ...parameters, [BROWSER_SIGNATURE_PARAMETER]: sign(parameters, 'wrong') }),
		),
		await handlerOver(store, recordingExchange([]))(signedReturn({ ...parameters, shop: 'evil.example.com' })),
		await handlerOver(store, recordingExchange([]))(signedReturn({ ...parameters, state: 'never-minted' })),
		await handlerOver(store, (shop) => Promise.reject(TokenExchangeRejected.providerRefused(shop, 401)))(
			signedReturn(returnParameters(SHOP, issueInstallState(SHOP))),
		),
	];

	for (const response of responses) {
		assert.notEqual(response.status, STATUS.redirect);
		assert.ok(response.body.length > 0, 'a rejection with no message leaves the merchant with nowhere to go');
		assert.ok(!response.body.includes(CODE));
		assert.ok(!response.body.includes(TOKEN));
		assert.ok(!response.body.includes(CLIENT_SECRET));
		assert.ok(!response.body.includes(ENCRYPTION_KEY));
	}
});
