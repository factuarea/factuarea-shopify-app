import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { SHOP_AND_GRANT_DOCUMENT, type ShopAndGrantResult } from '../src/admin/documents.js';
import { AdminHttpError, AdminRequestTimedOut, type AdminGraphQLClient } from '../src/admin/graphqlClient.js';
import type { AppConfig } from '../src/config/env.js';
import { REQUESTED_SCOPES, ROUTES, STATUS } from '../src/contract/constants.js';
import { CredentialRevoked } from '../src/contract/errors.js';
import type { StoreSession } from '../src/contract/types.js';
import {
	createInstallEntryHandler,
	type InstallEntryHandler,
	type InstallEntryResponse,
} from '../src/oauth/installEntry.js';
import { TokenCipherError } from '../src/sessions/encryption.js';
import type { SessionStore } from '../src/sessions/sessionStore.js';

/**
 * Every path the App Store review walks, asserted against the handler that has to
 * survive them.
 *
 * There are SIX of them now, and the last two arrived with the write-permission
 * extension:
 *
 *   1. a first install — no stored session, so the answer is the permission
 *      screen;
 *   2. a reinstall, on both of its paths — the uninstall notice deleted the
 *      session, or the stored credential is refused;
 *   3. an authorised store whose grant COVERS what this app declares — the
 *      embedded screen, with the signed query forwarded verbatim;
 *   4. an authorised store whose grant is SHORT — the permission screen again,
 *      because a live credential is no longer proof that the app may serve
 *      anything (`design.md` D5);
 *   5. a MERCHANT-INITIATED arrival: the re-authorisation link, pressed from the
 *      settings screen, which carries a shop domain and no signature at all
 *      (`design.md` D11, correction D-E127.7);
 *   6. a tampered launch — a signature that is present and does not verify — which
 *      is rejected with an empty body, exactly as it always was.
 *
 * Two things in this file are arranged the way they are on purpose, and both are
 * about not passing for the wrong reason.
 *
 * FIRST, the signed launches come from `test/vectors/browser-request-signature.json`,
 * the same golden constants phase 2 froze. A test that signed its own launches
 * with a helper written here would agree with itself no matter what the rule
 * actually is. The one launch that cannot come from the vectors — a VALID
 * signature over a query whose `shop` is not a store domain, which is what the
 * domain branch needs — is signed locally, and the local signer is pinned against
 * the golden digest before it is used. If the two ever disagree, the pinning test
 * fails rather than the domain test passing for the wrong reason.
 *
 * SECOND, every case asserts what was NOT served as well as what was. "It
 * answered a redirect" is half the requirement; "it served nothing of its own
 * first" is the half a reviewer actually checks, and the half an accidental
 * welcome screen would break while every status code stayed correct.
 */

// --------------------------------------------------------------------------
// Fixtures
// --------------------------------------------------------------------------

interface SignatureVectorFile {
	readonly secret: string;
	readonly cases: readonly {
		readonly name: string;
		readonly expected: string;
		readonly query: Readonly<Record<string, string>>;
	}[];
}

const VECTORS: SignatureVectorFile = JSON.parse(
	readFileSync(new URL('./vectors/browser-request-signature.json', import.meta.url), 'utf8'),
) as SignatureVectorFile;

/** One golden case by name, or a failure that says which name is missing. */
function vector(name: string): Readonly<Record<string, string>> {
	const found = VECTORS.cases.find((candidate) => candidate.name === name);

	assert.ok(found !== undefined, `the vector file has no case named "${name}"`);

	return found.query;
}

const SHOP = 'factuarea-dev.myshopify.com';

/**
 * What a store installed BEFORE the extension holds: the two read permissions and
 * nothing else.
 *
 * Spelled out rather than sliced off `REQUESTED_SCOPES`, because this is not "the
 * first two of the declared set" — it is the set a real installation was granted
 * under the old manifest, and it has to keep meaning that if the declared order
 * ever changes.
 */
const READ_ONLY_GRANT = ['read_orders', 'read_customers'] as const;

/** A whole valid environment whose secret is the one the golden vectors were signed with. */
function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
	return {
		environment: 'test',
		appUrl: 'https://shopify.example.test',
		port: 8080,
		shopifyClientId: 'client-id-for-tests',
		shopifyClientSecret: VECTORS.secret,
		requestedScopes: [...REQUESTED_SCOPES],
		adminApiVersion: '2026-01',
		sessionEncryptionKey: 'a'.repeat(64),
		sessionStoreDir: '/var/lib/factuarea-shopify-app/sessions',
		factuareaBaseUrl: 'https://staging.example.test',
		...overrides,
	};
}

/** A stored session for a store, with a token this file never has to decrypt. */
function storedSession(shopDomain = SHOP): StoreSession {
	return {
		shopDomain,
		encryptedAccessToken: 'v1.aaaaaaaaaaaaaaaa.bbbbbbbbbbbbbbbbbbbbbb.cccccccccccccccccccc',
		installedAt: '2026-01-01T00:00:00.000Z',
		lastAccessedAt: '2026-01-02T00:00:00.000Z',
	};
}

/** A request target built from a query map, in the map's own key order. */
function launchUrl(query: Readonly<Record<string, string>>): string {
	const parameters = new URLSearchParams();

	for (const [key, value] of Object.entries(query)) {
		parameters.append(key, value);
	}

	return `${ROUTES.installEntry}?${parameters.toString()}`;
}

// --------------------------------------------------------------------------
// Doubles
// --------------------------------------------------------------------------

/**
 * A session store in memory that also records what was asked of it.
 *
 * The recording is what lets a test assert "nothing happened", which is the
 * assertion that matters after a rejection: a handler that rejected and deleted
 * a session would answer the right status and still be wrong.
 */
class RecordingSessionStore implements SessionStore {
	public readonly sessions = new Map<string, StoreSession>();
	public readonly calls: string[] = [];

	public async put(session: StoreSession): Promise<void> {
		this.calls.push(`put:${session.shopDomain}`);
		this.sessions.set(session.shopDomain, session);
	}

	public async get(shopDomain: string): Promise<StoreSession | null> {
		this.calls.push(`get:${shopDomain}`);

		return this.sessions.get(shopDomain) ?? null;
	}

	public async delete(shopDomain: string): Promise<void> {
		this.calls.push(`delete:${shopDomain}`);
		this.sessions.delete(shopDomain);
	}

	public async purgeExpired(now: Date): Promise<number> {
		this.calls.push(`purgeExpired:${now.toISOString()}`);

		return 0;
	}
}

interface RecordingAdminClient extends AdminGraphQLClient {
	readonly documents: string[];
}

/** An Admin client that records the documents it was asked for and then behaves as told. */
function adminClientThat(behaviour: () => unknown): RecordingAdminClient {
	const documents: string[] = [];

	return {
		documents,
		async query<T>(session: StoreSession, document: string): Promise<T> {
			documents.push(`${session.shopDomain}:${document}`);

			const outcome = behaviour();

			if (outcome instanceof Error) {
				throw outcome;
			}

			return outcome as T;
		},
	};
}

/** The answer the probe gets from a store holding `granted`. */
function shopAndGrant(granted: readonly string[]): ShopAndGrantResult {
	return {
		shop: { name: 'Factuarea Dev Store', myshopifyDomain: SHOP },
		currentAppInstallation: { accessScopes: granted.map((handle) => ({ handle })) },
	};
}

/** A client whose presentation query answers, for a store holding exactly `granted`. */
function adminClientGranting(granted: readonly string[]): RecordingAdminClient {
	return adminClientThat(() => shopAndGrant(granted));
}

/**
 * The client of the happy path: the presentation query answers, and the store
 * granted everything this app declares.
 *
 * It is the DECLARED SET and not a literal list, so that a permission added to
 * `REQUESTED_SCOPES` does not silently turn every test in this file into the
 * short-grant case.
 */
function adminClientThatAnswers(): RecordingAdminClient {
	return adminClientGranting(REQUESTED_SCOPES);
}

/** A handler over a given store and client, with a deterministic clock. */
function handlerOver(
	sessionStore: SessionStore,
	adminClient: AdminGraphQLClient,
	config: AppConfig = testConfig(),
): InstallEntryHandler {
	return createInstallEntryHandler({ config, sessionStore, adminClient, now: () => 1_756_900_000_000 });
}

// --------------------------------------------------------------------------
// Assertions shared by every case
// --------------------------------------------------------------------------

/**
 * Nothing of this app's own was served.
 *
 * This is requirement 8.3 as an assertion, and it is applied to EVERY response
 * in this file rather than to one test of its own: a sign-in page, a welcome
 * screen or an account check would arrive as a body, and the only way to be sure
 * none of the four paths grew one is to look on all four.
 */
function assertServedNoScreen(response: InstallEntryResponse, path: string): void {
	assert.equal(response.body, '', `${path} served a body, so something was rendered before the redirect`);
	assert.ok(!response.body.includes('<'), `${path} served markup`);

	for (const name of Object.keys(response.headers)) {
		assert.notEqual(
			name.toLowerCase(),
			'content-type',
			`${path} declared a content type, so it intended to serve a document`,
		);
		assert.notEqual(name.toLowerCase(), 'set-cookie', `${path} set a cookie, and this app has no session of its own`);
	}
}

/** The response is the authorisation redirect for `shop`, and nothing else. */
function assertAuthorises(response: InstallEntryResponse, path: string): URL {
	assertServedNoScreen(response, path);
	assert.equal(response.status, STATUS.redirect, `${path} did not redirect`);

	const location = response.headers['Location'];

	assert.ok(location !== undefined, `${path} redirected without a destination`);

	const target = new URL(location);

	assert.equal(target.host, SHOP, `${path} redirected somewhere that is not the store`);
	assert.equal(target.pathname, '/admin/oauth/authorize', `${path} did not redirect to the permission screen`);
	assert.equal(target.searchParams.get('client_id'), 'client-id-for-tests');
	assert.equal(target.searchParams.get('scope'), REQUESTED_SCOPES.join(','));
	assert.equal(target.searchParams.get('redirect_uri'), `https://shopify.example.test${ROUTES.oauthCallback}`);

	const state = target.searchParams.get('state');

	assert.ok(state !== null && /^[A-Za-z0-9_-]{43}$/.test(state), `${path} carried no single-use state: ${state}`);

	return target;
}

/** The response is a rejection: no redirect, no body, no destination. */
function assertRejects(response: InstallEntryResponse, path: string): void {
	assertServedNoScreen(response, path);
	assert.equal(response.status, STATUS.installEntryRejected, `${path} did not reject`);
	assert.equal(response.status, 400);
	assert.deepEqual(Object.keys(response.headers), [], `${path} rejected and still sent headers`);
	assert.equal(response.headers['Location'], undefined, `${path} rejected and still redirected`);
}

// --------------------------------------------------------------------------
// The four paths the review walks
// --------------------------------------------------------------------------

test('a new install: the FIRST response is the authorisation redirect', async () => {
	const sessionStore = new RecordingSessionStore();
	const adminClient = adminClientThatAnswers();

	const response = await handlerOver(sessionStore, adminClient)({ url: launchUrl(vector('valid-launch')) });

	assertAuthorises(response, 'a new install');

	// Nothing was written, and the credential probe was not run: there was no
	// credential to probe.
	assert.deepEqual(sessionStore.calls, [`get:${SHOP}`]);
	assert.deepEqual(adminClient.documents, []);
});

test('a reinstall whose session the uninstall notice already deleted: it authorises', async () => {
	// Path one of the two (`design.md` D10): the store session is gone, so the
	// launch is indistinguishable from a first install, which is the requirement.
	const sessionStore = new RecordingSessionStore();

	await sessionStore.put(storedSession());
	await sessionStore.delete(SHOP);
	sessionStore.calls.length = 0;

	const adminClient = adminClientThatAnswers();
	const response = await handlerOver(sessionStore, adminClient)({ url: launchUrl(vector('valid-launch')) });

	assertAuthorises(response, 'a reinstall with no stored session');
	assert.deepEqual(adminClient.documents, []);
});

test('a stored session whose credential Shopify refuses: it authorises again', async () => {
	// Path two, and the one a webhook cannot simulate. The uninstall notice can be
	// lost, retried and expired; without this check the merchant would be served a
	// screen backed by a credential that is already dead.
	const sessionStore = new RecordingSessionStore();

	await sessionStore.put(storedSession());
	sessionStore.calls.length = 0;

	const adminClient = adminClientThat(() => new CredentialRevoked(SHOP));
	const response = await handlerOver(sessionStore, adminClient)({ url: launchUrl(vector('valid-launch')) });

	assertAuthorises(response, 'a stored session with a revoked credential');
	assert.deepEqual(adminClient.documents, [`${SHOP}:${SHOP_AND_GRANT_DOCUMENT}`]);
});

test('an invalid launch signature: rejected, with no redirect and no side effect', async () => {
	const sessionStore = new RecordingSessionStore();

	await sessionStore.put(storedSession());
	sessionStore.calls.length = 0;

	const adminClient = adminClientThatAnswers();
	const before = new Map(sessionStore.sessions);

	const response = await handlerOver(sessionStore, adminClient)({ url: launchUrl(vector('tampered-parameter')) });

	assertRejects(response, 'a tampered launch');

	// Nothing was read, written or asked of Shopify. "It answered 400" is not what
	// has to be demonstrated; "it did nothing" is.
	assert.deepEqual(sessionStore.calls, []);
	assert.deepEqual(adminClient.documents, []);
	assert.deepEqual([...sessionStore.sessions], [...before]);
});

// --------------------------------------------------------------------------
// The rest of the rejection surface
// --------------------------------------------------------------------------

// A launch with NO signature at all used to be asserted here, as a rejection. It
// is not one any more: an absent signature is a merchant-initiated arrival and
// starts an authorisation, which is the whole of `design.md` D11 correction
// D-E127.7. Its cases — including the two that still reject — live in their own
// section below, so that the inversion is read in one place rather than inferred
// from a test that quietly disappeared.

test('a launch whose signature is not a digest is rejected the same way', async () => {
	const sessionStore = new RecordingSessionStore();
	const response = await handlerOver(sessionStore, adminClientThatAnswers())({
		url: launchUrl(vector('signature-not-hexadecimal')),
	});

	assertRejects(response, 'a launch with an unreadable signature');
	assert.deepEqual(sessionStore.calls, []);
});

test('a launch with no query string at all is rejected', async () => {
	const sessionStore = new RecordingSessionStore();
	const response = await handlerOver(sessionStore, adminClientThatAnswers())({ url: ROUTES.installEntry });

	assertRejects(response, 'a bare launch');
	assert.deepEqual(sessionStore.calls, []);
});

/**
 * A locally computed signature, transcribed from the rule phase 2 documents.
 *
 * It exists only to sign launches the golden vectors do not contain, and it is
 * pinned against a golden digest in the test below before any other test relies
 * on it. Without that pinning, a mistake here would make the domain test reject
 * for the wrong reason and pass anyway.
 */
function signQuery(query: Readonly<Record<string, string>>, secret: string): string {
	const message = Object.keys(query)
		.filter((key) => key !== 'hmac' && key !== 'signature')
		.sort()
		.map((key) => {
			const value = query[key] ?? '';
			const escapedKey = key.replaceAll('%', '%25').replaceAll('&', '%26').replaceAll('=', '%3D');
			const escapedValue = value.replaceAll('%', '%25').replaceAll('&', '%26');

			return `${escapedKey}=${escapedValue}`;
		})
		.join('&');

	return createHmac('sha256', secret).update(message, 'utf8').digest('hex');
}

test('the local signer agrees with the golden digest, so the tests below mean what they say', () => {
	const golden = vector('valid-launch');

	assert.equal(signQuery(golden, VECTORS.secret), golden['hmac']);
});

test('a correctly signed launch for a value that is not a store domain is rejected without redirecting', async () => {
	// The signature holds — this really is a launch this app would otherwise act
	// on — and the domain does not. Composing an authorisation against it would
	// send the merchant to a host that is not a Shopify store, or to somebody
	// else's store, and would look like it worked.
	const sessionStore = new RecordingSessionStore();
	const adminClient = adminClientThatAnswers();
	const handler = handlerOver(sessionStore, adminClient);

	for (const shop of ['mystore.com', 'evil.myshopify.com.attacker.net', '-mystore.myshopify.com', '']) {
		const query: Record<string, string> = { embedded: '1', shop, timestamp: '1756900000' };

		query['hmac'] = signQuery(query, VECTORS.secret);

		const response = await handler({ url: launchUrl(query) });

		assertRejects(response, `a signed launch declaring "${shop}"`);
	}

	assert.deepEqual(sessionStore.calls, []);
	assert.deepEqual(adminClient.documents, []);
});

test('a launch declaring an uppercase domain is normalised before anything is composed', async () => {
	// The counterpart of the test above, and the reason it is here: a spelling the
	// normaliser ACCEPTS has to reach the authorisation as the canonical value.
	// Without this, a stricter rejection would look like a passing test suite and
	// would refuse a legitimate merchant.
	const sessionStore = new RecordingSessionStore();
	const query: Record<string, string> = {
		embedded: '1',
		shop: 'FACTUAREA-DEV.myshopify.com',
		timestamp: '1756900000',
	};

	query['hmac'] = signQuery(query, VECTORS.secret);

	const response = await handlerOver(sessionStore, adminClientThatAnswers())({ url: launchUrl(query) });

	assertServedNoScreen(response, 'an uppercase launch');
	assert.equal(response.status, STATUS.redirect);
	assert.equal(new URL(response.headers['Location'] ?? '').host, SHOP);
	assert.deepEqual(sessionStore.calls, [`get:${SHOP}`]);
});

// --------------------------------------------------------------------------
// A live credential, and a Shopify that did not answer
// --------------------------------------------------------------------------

test('a stored session whose credential still holds goes to the embedded screen, not to a second consent', async () => {
	const sessionStore = new RecordingSessionStore();

	await sessionStore.put(storedSession());

	const adminClient = adminClientThatAnswers();
	const response = await handlerOver(sessionStore, adminClient)({ url: launchUrl(vector('valid-launch')) });

	assertServedNoScreen(response, 'a live session');
	assert.equal(response.status, STATUS.redirect);

	const location = response.headers['Location'] ?? '';

	assert.ok(location.startsWith(`${ROUTES.embeddedScreen}?`), `expected the embedded screen, got ${location}`);
	assert.ok(!location.includes('/admin/oauth/authorize'), 'an authorised store must not be asked to consent again');

	// The signed launch travels on verbatim, so the App Bridge gets its `host` and
	// the signature downstream is still the one Shopify produced.
	assert.ok(location.includes('host=YWRtaW4uc2hvcGlmeS5jb20vc3RvcmUvZmFjdHVhcmVhLWRldg'), location);
	assert.ok(location.includes(`hmac=${vector('valid-launch')['hmac']}`), location);
});

test('a probe that could not be answered is not read as a revocation', async () => {
	// A timeout and an HTTP error are Shopify not answering, which is no evidence
	// that the credential is dead. Authorising on them would push every merchant
	// through a consent redirect for the length of an incident that is not theirs.
	for (const failure of [
		new AdminRequestTimedOut(SHOP, 15_000),
		new AdminHttpError(SHOP, 503),
	]) {
		const sessionStore = new RecordingSessionStore();

		await sessionStore.put(storedSession());

		const response = await handlerOver(sessionStore, adminClientThat(() => failure))({
			url: launchUrl(vector('valid-launch')),
		});

		assertServedNoScreen(response, `a probe that failed with ${failure.name}`);
		assert.equal(response.status, STATUS.redirect);

		const location = response.headers['Location'] ?? '';

		assert.ok(location.startsWith(`${ROUTES.embeddedScreen}?`), failure.name);

		// And specifically NOT read as a short grant. A query that did not answer
		// says nothing about what the store granted, so turning it into a consent
		// redirect would manufacture a re-authorisation the merchant never asked
		// for out of somebody else's outage (`design.md` D5).
		assert.ok(!location.includes('/admin/oauth/authorize'), `${failure.name} was read as a short grant`);
	}
});

test('an answer whose shape cannot be read is unproven, never a short grant', async () => {
	// The other way the grant can be unknown while the token is alive: Shopify
	// answers, the credential is clearly fine, and the part this app reads is not
	// there — a field renamed, a null where a list was promised, a version pinned
	// to something older than the query. It is the same event as a timeout, and it
	// gets the same treatment, because "I could not read what was granted" is not
	// evidence that little was granted.
	const sessionStore = new RecordingSessionStore();

	await sessionStore.put(storedSession());

	const malformed = { shop: { name: 'Factuarea Dev Store', myshopifyDomain: SHOP } } as unknown as ShopAndGrantResult;
	const response = await handlerOver(sessionStore, adminClientThat(() => malformed))({
		url: launchUrl(vector('valid-launch')),
	});

	assertServedNoScreen(response, 'a probe whose answer could not be read');
	assert.equal(response.status, STATUS.redirect);

	const location = response.headers['Location'] ?? '';

	assert.ok(location.startsWith(`${ROUTES.embeddedScreen}?`), location);
	assert.ok(!location.includes('/admin/oauth/authorize'), 'an unreadable answer must not be read as a short grant');
});

// --------------------------------------------------------------------------
// A live credential whose GRANT is what decides
// --------------------------------------------------------------------------

test('a live credential granting only the two read permissions goes to the permission screen', async () => {
	// The case the whole extension exists for, and the one no other check catches.
	// A store installed before the write permissions were requested passes the
	// credential probe forever — `query ShopAndGrant` works perfectly with a
	// read-only token — so without this the widened set would never reach a single
	// installed store and the outbound lane would stay silent (`design.md` D5).
	const sessionStore = new RecordingSessionStore();

	await sessionStore.put(storedSession());
	sessionStore.calls.length = 0;

	const adminClient = adminClientGranting(READ_ONLY_GRANT);
	const response = await handlerOver(sessionStore, adminClient)({ url: launchUrl(vector('valid-launch')) });

	assertAuthorises(response, 'a live credential with a short grant');

	// It was the GRANT that decided, not a refused credential: the probe ran, the
	// answer came back, and the session was left exactly as it was.
	assert.deepEqual(adminClient.documents, [`${SHOP}:${SHOP_AND_GRANT_DOCUMENT}`]);
	assert.deepEqual(sessionStore.calls, [`get:${SHOP}`]);
	assert.deepEqual([...sessionStore.sessions.keys()], [SHOP]);
});

test('a grant that covers the declared set is served the screen, with the signed query forwarded', async () => {
	const sessionStore = new RecordingSessionStore();

	await sessionStore.put(storedSession());

	const adminClient = adminClientGranting(REQUESTED_SCOPES);
	const response = await handlerOver(sessionStore, adminClient)({ url: launchUrl(vector('valid-launch')) });

	assertServedNoScreen(response, 'a covered grant');
	assert.equal(response.status, STATUS.redirect);

	const location = response.headers['Location'] ?? '';

	assert.ok(location.startsWith(`${ROUTES.embeddedScreen}?`), `expected the embedded screen, got ${location}`);
	assert.ok(!location.includes('/admin/oauth/authorize'), 'a store that granted everything must not be asked again');

	// Verbatim, as it always was: the forwarded query is the signed material, and
	// it carries the `host` the App Bridge boots from.
	assert.ok(location.endsWith(`?${new URLSearchParams(vector('valid-launch')).toString()}`), location);
	assert.deepEqual(adminClient.documents, [`${SHOP}:${SHOP_AND_GRANT_DOCUMENT}`]);
});

test('a grant WIDER than the declared set is accepted, not sent back to consent', async () => {
	// Containment, not equality (`src/security/grantCoverage.ts`). A store that
	// authorised a wider set earlier keeps it, and Shopify may hand back more than
	// was asked for; refusing that would send a merchant to re-authorise over a
	// token that works perfectly.
	const sessionStore = new RecordingSessionStore();

	await sessionStore.put(storedSession());

	const response = await handlerOver(
		sessionStore,
		adminClientGranting([...REQUESTED_SCOPES, 'read_products', 'write_draft_orders']),
	)({ url: launchUrl(vector('valid-launch')) });

	assertServedNoScreen(response, 'a wider grant');
	assert.equal(response.status, STATUS.redirect);
	assert.ok((response.headers['Location'] ?? '').startsWith(`${ROUTES.embeddedScreen}?`));
});

test('a grant missing ONE write permission is short, whichever one it is', async () => {
	// One test per declared permission, because "covered" is a containment check
	// and a comparison that had drifted into a prefix, a length or a subset of the
	// set would still pass a single-permission case.
	for (const withheld of REQUESTED_SCOPES) {
		// `read_orders` is covered by the `write_orders` that stays in the grant
		// (Shopify's write-includes-read), so withholding it alone is not a short
		// grant. The test below asserts exactly that.
		if (withheld === 'read_orders') {
			continue;
		}

		const sessionStore = new RecordingSessionStore();

		await sessionStore.put(storedSession());

		const response = await handlerOver(
			sessionStore,
			adminClientGranting(REQUESTED_SCOPES.filter((scope) => scope !== withheld)),
		)({ url: launchUrl(vector('valid-launch')) });

		assertAuthorises(response, `a grant without ${withheld}`);
	}
});

test('a grant that carries write_orders and no read_orders is not short: the write includes the read', async () => {
	// Shopify's documentation says a write_* scope includes its read_* scope and
	// that the granted list may carry only the write one. A store that consented to
	// all seven must reach its screen, not be sent round the permission screen on
	// every launch.
	const sessionStore = new RecordingSessionStore();

	await sessionStore.put(storedSession());

	const granted = REQUESTED_SCOPES.filter((scope) => scope !== 'read_orders');

	assert.ok(granted.includes('write_orders'), 'the grant under test must carry the write half');

	const response = await handlerOver(
		sessionStore,
		adminClientGranting(granted),
	)({ url: launchUrl(vector('valid-launch')) });

	assertServedNoScreen(response, 'a grant without read_orders but with write_orders');
	assert.equal(response.status, STATUS.redirect);
	assert.ok((response.headers['Location'] ?? '').startsWith(`${ROUTES.embeddedScreen}?`));
});

// --------------------------------------------------------------------------
// The merchant-initiated arrival: a shop domain, and no signature at all
// --------------------------------------------------------------------------

/**
 * `design.md` D11, correction D-E127.7.
 *
 * The re-authorisation link on the settings screen — and the revoked-credential
 * redirect of the embedded screen before it — is composed by this app and pressed
 * by the merchant. Shopify never sees it, so it carries NO signature, and until
 * this correction it arrived here and got a 400 with an empty body: the one path
 * the whole re-authorisation story depends on ended in a dead end.
 *
 * What an unsigned arrival is allowed to do is exactly one thing, and the
 * narrowness is the safety argument. A `shop` nobody signed is a CLAIM, so it is
 * normalised, required to be a permanent Shopify store domain, and then used for
 * the only act that is harmless to perform on a claim: sending the browser to THAT
 * store's own permission screen, which nobody reaches without an admin session in
 * it. No session record is read, none is written, no query is sent to Shopify, and
 * the return leg still verifies a signature and spends a state before a single
 * credential is stored (`src/oauth/callback.ts`).
 */

test('an unsigned arrival carrying a store domain starts an authorisation', async () => {
	const sessionStore = new RecordingSessionStore();
	const adminClient = adminClientThatAnswers();

	const response = await handlerOver(sessionStore, adminClient)({
		url: launchUrl({ shop: SHOP }),
	});

	assertAuthorises(response, 'a merchant-initiated arrival');

	// The half that makes it safe: nothing of this app's state was touched, and
	// Shopify was not called at all.
	assert.deepEqual(sessionStore.calls, []);
	assert.deepEqual(adminClient.documents, []);
});

test('an unsigned arrival does not read the record even when there IS one', async () => {
	// The stored session is the tempting shortcut — "it is installed, let it in" —
	// and taking it would let an unsigned claim decide what a stored record is used
	// for. The arrival is answered the same way whether the store is known or not.
	const sessionStore = new RecordingSessionStore();

	await sessionStore.put(storedSession());
	sessionStore.calls.length = 0;

	const adminClient = adminClientThatAnswers();
	const before = new Map(sessionStore.sessions);

	const response = await handlerOver(sessionStore, adminClient)({ url: launchUrl({ shop: SHOP }) });

	assertAuthorises(response, 'a merchant-initiated arrival for an installed store');
	assert.deepEqual(sessionStore.calls, []);
	assert.deepEqual(adminClient.documents, []);
	assert.deepEqual([...sessionStore.sessions], [...before]);
});

test('an unsigned arrival with no shop, or one that is not a store domain, is rejected', async () => {
	const sessionStore = new RecordingSessionStore();
	const adminClient = adminClientThatAnswers();
	const handler = handlerOver(sessionStore, adminClient);

	const responses = [
		await handler({ url: launchUrl({ embedded: '1' }) }),
		await handler({ url: launchUrl({ shop: '' }) }),
		await handler({ url: launchUrl({ shop: 'mystore.com' }) }),
		await handler({ url: launchUrl({ shop: 'evil.myshopify.com.attacker.net' }) }),
		await handler({ url: launchUrl({ shop: '-mystore.myshopify.com' }) }),
		await handler({ url: launchUrl({ shop: 'a.b.myshopify.com' }) }),
	];

	for (const response of responses) {
		assertRejects(response, 'an unsigned arrival with no usable store domain');
	}

	assert.deepEqual(sessionStore.calls, []);
	assert.deepEqual(adminClient.documents, []);
});

test('a signature that is PRESENT and does not verify is still rejected, store domain or not', async () => {
	// The distinction the correction rests on. "No signature" is a merchant who
	// pressed a link this app composed; "a signature that does not verify" is a
	// launch somebody edited, and the shop domain in it being well-formed is
	// exactly what makes it worth rejecting — `tampered-parameter` names a real
	// store that the signer never named.
	const sessionStore = new RecordingSessionStore();
	const adminClient = adminClientThatAnswers();
	const handler = handlerOver(sessionStore, adminClient);

	for (const name of ['tampered-parameter', 'extra-parameter-added', 'signature-not-hexadecimal']) {
		assertRejects(await handler({ url: launchUrl(vector(name)) }), `a launch with a ${name} signature`);
	}

	assert.deepEqual(sessionStore.calls, []);
	assert.deepEqual(adminClient.documents, []);
});

test('an unsigned arrival forwards nothing of its own query to the permission screen', async () => {
	// The destination is composed from the application identifier, the declared
	// set, the registered return address and a freshly minted state, and from
	// NOTHING that arrived. A parameter copied across from an unsigned query would
	// be an unsigned claim reaching Shopify's authorisation with this app's name on
	// it.
	const sessionStore = new RecordingSessionStore();

	const response = await handlerOver(sessionStore, adminClientThatAnswers())({
		url: launchUrl({
			shop: SHOP,
			redirect_uri: 'https://attacker.example/collect',
			client_id: 'another-application',
			scope: 'write_everything',
			state: 'a-state-the-caller-chose',
			host: 'YWRtaW4uc2hvcGlmeS5jb20vc3RvcmUvZmFjdHVhcmVh',
		}),
	});

	const target = assertAuthorises(response, 'a merchant-initiated arrival with extra parameters');

	assert.deepEqual([...target.searchParams.keys()].sort(), ['client_id', 'redirect_uri', 'scope', 'state']);
	assert.notEqual(target.searchParams.get('state'), 'a-state-the-caller-chose');
	assert.equal(target.searchParams.get('redirect_uri'), `https://shopify.example.test${ROUTES.oauthCallback}`);
	assert.deepEqual(sessionStore.calls, []);
});

test('an unsigned arrival is normalised before anything is composed', async () => {
	const sessionStore = new RecordingSessionStore();

	const response = await handlerOver(sessionStore, adminClientThatAnswers())({
		url: launchUrl({ shop: 'https://FACTUAREA-DEV.myshopify.com/admin' }),
	});

	assertAuthorises(response, 'an unsigned arrival spelled with a scheme and a path');
	assert.deepEqual(sessionStore.calls, []);
});

// --------------------------------------------------------------------------
// The THIRD case of the signature classification: a parameter that is there
// twice, or there and empty
// --------------------------------------------------------------------------

/**
 * Measured on 2026-09-19, and pinned here because it is a security frontier the
 * write-permission extension created rather than one it inherited.
 *
 * The handler reads its query with `Object.fromEntries(target.searchParams)`,
 * which keeps the LAST occurrence of a repeated key. So `?hmac=` — present and
 * empty — and `?…&hmac=` appended to a genuine launch both collapse to an empty
 * signature, `verifyBrowserRequestSignature` answers `absent`, and the arrival is
 * classified as merchant-initiated: a redirect to that store's own permission
 * screen, with the record untouched and no query sent to Shopify.
 *
 * THAT DIRECTION IS ACCEPTABLE, AND THE REASON IS THE WHOLE POINT OF THIS BLOCK.
 * The collapse can only ever move an arrival from a MORE trusted class to a LESS
 * trusted one, because the only way to reach `shopify-launch` is for the surviving
 * value to be a digest that verifies, and producing one requires the application
 * secret. Somebody who neuters a launch's signature this way gets exactly what
 * they would have got by sending `?shop=<store>` with no signature at all — a
 * redirect to a consent screen nobody reaches without an administrator session in
 * that store — so there is nothing here that is not already, deliberately, public
 * (`design.md` D11, correction D-E127.7).
 *
 * THE OPPOSITE DIRECTION WOULD NOT BE ACCEPTABLE, and the last case below is what
 * makes it impossible: the verification and the use read THE SAME collapsed map.
 * A repeated `shop` therefore changes the message the digest is checked against as
 * well as the value the handler acts on, so a launch cannot be made to verify over
 * one store and authorise against another. If those two ever read different
 * sources — a hand-rolled parser for one of them, a `searchParams.get()` beside a
 * `fromEntries` — that is the day this file has to go red, and this is the test
 * that would do it.
 *
 * None of this changes `src/oauth/installEntry.ts` or
 * `src/security/browserRequestSignature.ts`: the behaviour is already the right
 * one, and what was missing was a test that says so out loud.
 */

/** A launch target from a RAW query string, so a parameter can appear twice. */
function rawLaunchUrl(query: string): string {
	return `${ROUTES.installEntry}?${query}`;
}

/** The genuine signed launch, as the query string it arrives as. */
function signedLaunchQuery(): string {
	return new URLSearchParams(vector('valid-launch')).toString();
}

test('an EMPTY hmac is read as no signature at all, and starts an authorisation', async () => {
	const sessionStore = new RecordingSessionStore();
	const adminClient = adminClientThatAnswers();

	await sessionStore.put(storedSession());
	sessionStore.calls.length = 0;

	const response = await handlerOver(sessionStore, adminClient)({ url: rawLaunchUrl(`hmac=&shop=${SHOP}`) });

	assertAuthorises(response, 'a launch carrying an empty hmac');

	// The half that makes it harmless: the store record was not read and Shopify
	// was not called, exactly as for an arrival that carried no `hmac` key at all.
	assert.deepEqual(sessionStore.calls, []);
	assert.deepEqual(adminClient.documents, []);
	assert.deepEqual([...sessionStore.sessions.keys()], [SHOP]);
});

test('an empty hmac does not excuse a value that is not a store domain', async () => {
	// The normalisation still runs, and still rejects. "Treated as unsigned" widens
	// what is accepted by exactly one thing — the signature — and nothing else.
	const sessionStore = new RecordingSessionStore();
	const handler = handlerOver(sessionStore, adminClientThatAnswers());

	for (const shop of ['', 'mystore.com', 'evil.myshopify.com.attacker.net', 'a.b.myshopify.com']) {
		assertRejects(await handler({ url: rawLaunchUrl(`hmac=&shop=${shop}`) }), `an empty hmac declaring "${shop}"`);
	}

	assert.deepEqual(sessionStore.calls, []);
});

test('appending an empty hmac to a genuine launch degrades it to the merchant-initiated case', async () => {
	// The repeated-parameter collapse, measured: the LAST occurrence wins, so the
	// genuine digest is dropped and what survives is the empty one. The arrival
	// stops being a launch and becomes a claim, which costs the caller the two
	// things a launch buys — the record is not read and the credential is not
	// probed — and buys them nothing they could not have had from `?shop=`.
	const sessionStore = new RecordingSessionStore();
	const adminClient = adminClientThatAnswers();

	await sessionStore.put(storedSession());
	sessionStore.calls.length = 0;

	const response = await handlerOver(sessionStore, adminClient)({ url: rawLaunchUrl(`${signedLaunchQuery()}&hmac=`) });

	assertAuthorises(response, 'a genuine launch with an empty hmac appended');
	assert.deepEqual(sessionStore.calls, [], 'the degraded arrival read the store record');
	assert.deepEqual(adminClient.documents, [], 'the degraded arrival probed the credential');
});

test('a tampered digest with an empty hmac appended degrades the same way, and gains nothing', async () => {
	// The one that reads like an escalation and is not. `tampered-parameter` is the
	// genuine launch with `shop` rewritten to ANOTHER store, and on its own it is a
	// 400. Neutering its signature turns it into the 302 that
	// `?shop=someone-elses-store.myshopify.com` already answers unsigned — a
	// redirect to THAT store's own permission screen, which nobody reaches without
	// an administrator session in it. So the store named in the destination is the
	// rewritten one, and that is the measured, correct behaviour rather than a
	// leak: the record of the store the signer DID name is not read, nothing is
	// written, and the caller ends up exactly where an unsigned claim puts them.
	const sessionStore = new RecordingSessionStore();
	const adminClient = adminClientThatAnswers();

	await sessionStore.put(storedSession());
	sessionStore.calls.length = 0;

	const tampered = new URLSearchParams(vector('tampered-parameter')).toString();
	const response = await handlerOver(sessionStore, adminClient)({ url: rawLaunchUrl(`${tampered}&hmac=`) });

	assertServedNoScreen(response, 'a tampered launch with an empty hmac appended');
	assert.equal(response.status, STATUS.redirect, 'a neutered signature is the unsigned case, not the tampered one');

	const target = new URL(response.headers['Location'] ?? '');

	assert.equal(target.host, vector('tampered-parameter')['shop'], 'the destination is the store the CLAIM names');
	assert.equal(target.pathname, '/admin/oauth/authorize', 'and it is that store’s permission screen, nothing else');
	assert.deepEqual(sessionStore.calls, [], 'a neutered launch read a store record');
	assert.deepEqual(adminClient.documents, [], 'a neutered launch probed a credential');
	assert.deepEqual([...sessionStore.sessions.keys()], [SHOP], 'and the signer’s own store was left exactly as it was');
});

test('an empty hmac BEFORE a genuine one does not neuter it: the last occurrence decides', async () => {
	// The other side of the collapse, and the case that proves the rule is "the last
	// one wins" rather than "any empty occurrence wins". A caller who already holds
	// a verifying digest is still a Shopify launch, and is still served the screen.
	const sessionStore = new RecordingSessionStore();
	const adminClient = adminClientThatAnswers();

	await sessionStore.put(storedSession());
	sessionStore.calls.length = 0;

	const response = await handlerOver(sessionStore, adminClient)({ url: rawLaunchUrl(`hmac=&${signedLaunchQuery()}`) });

	assertServedNoScreen(response, 'a genuine launch with an empty hmac in front');
	assert.equal(response.status, STATUS.redirect);
	assert.ok((response.headers['Location'] ?? '').startsWith(`${ROUTES.embeddedScreen}?`));
	assert.deepEqual(sessionStore.calls, [`get:${SHOP}`]);
	assert.deepEqual(adminClient.documents, [`${SHOP}:${SHOP_AND_GRANT_DOCUMENT}`]);
});

test('a repeated shop cannot make a launch verify over one store and act on another', async () => {
	// THE ASSERTION THAT MAKES THE REST OF THIS BLOCK SAFE. The signature is
	// verified over the same collapsed map the shop is read from, so appending a
	// second `shop` changes the signed message too and the digest stops matching:
	// the arrival is `tampered`, it is rejected, and nothing is read or written. A
	// handler that verified over one view of the query and acted on another would
	// answer 302 here, against `other-store.myshopify.com`.
	const sessionStore = new RecordingSessionStore();
	const adminClient = adminClientThatAnswers();

	await sessionStore.put(storedSession());
	sessionStore.calls.length = 0;

	const response = await handlerOver(sessionStore, adminClient)({
		url: rawLaunchUrl(`${signedLaunchQuery()}&shop=other-store.myshopify.com`),
	});

	assertRejects(response, 'a launch with a second shop appended');
	assert.deepEqual(sessionStore.calls, []);
	assert.deepEqual(adminClient.documents, []);
});

// --------------------------------------------------------------------------
// The guarantee the review measures, on every path there is
// --------------------------------------------------------------------------

test('every path answers a redirect or an empty rejection, and never a document', async () => {
	// Requirement 8.3 swept across the whole surface rather than asserted once.
	// A sign-in page, a welcome screen, a "which plan are you on?" check or a
	// cookie would arrive as a body or a header on ONE of these paths, and the only
	// way to know none of them grew one is to look at all of them — including the
	// two the extension added.
	const paths: readonly { readonly name: string; readonly url: string; readonly client: RecordingAdminClient }[] = [
		{ name: 'a covered grant', url: launchUrl(vector('valid-launch')), client: adminClientThatAnswers() },
		{ name: 'a short grant', url: launchUrl(vector('valid-launch')), client: adminClientGranting(READ_ONLY_GRANT) },
		{
			name: 'a revoked credential',
			url: launchUrl(vector('valid-launch')),
			client: adminClientThat(() => new CredentialRevoked(SHOP)),
		},
		{ name: 'an unproven probe', url: launchUrl(vector('valid-launch')), client: adminClientThat(() => new AdminHttpError(SHOP, 503)) },
		{ name: 'a merchant-initiated arrival', url: launchUrl({ shop: SHOP }), client: adminClientThatAnswers() },
		{ name: 'a tampered launch', url: launchUrl(vector('tampered-parameter')), client: adminClientThatAnswers() },
		{ name: 'an unsigned arrival with no store', url: launchUrl({ embedded: '1' }), client: adminClientThatAnswers() },
	];

	for (const path of paths) {
		const sessionStore = new RecordingSessionStore();

		await sessionStore.put(storedSession());

		const response = await handlerOver(sessionStore, path.client)({ url: path.url });

		assertServedNoScreen(response, path.name);
		assert.ok(
			response.status === STATUS.redirect || response.status === STATUS.installEntryRejected,
			`${path.name} answered ${response.status}, which is neither a redirect nor the rejection`,
		);
	}
});

test('a stored token this app can no longer decrypt is treated as a revoked credential', async () => {
	// What a rotated SESSION_ENCRYPTION_KEY produces. Handling it like a revocation
	// is what makes the rotation self-healing: one silent redirect per store, and
	// nothing to migrate.
	const sessionStore = new RecordingSessionStore();

	await sessionStore.put(storedSession());

	const response = await handlerOver(
		sessionStore,
		adminClientThat(() => new TokenCipherError('the stored token could not be decrypted.')),
	)({ url: launchUrl(vector('valid-launch')) });

	assertAuthorises(response, 'a session encrypted with a retired key');
});

// --------------------------------------------------------------------------
// What the handler must never do
// --------------------------------------------------------------------------

test('the handler never writes and never deletes a session, on any path', async () => {
	const sessionStore = new RecordingSessionStore();

	await sessionStore.put(storedSession());
	sessionStore.calls.length = 0;

	const launches = [
		{ query: vector('valid-launch'), client: adminClientThat(() => new CredentialRevoked(SHOP)) },
		{ query: vector('valid-launch'), client: adminClientThatAnswers() },
		{ query: vector('tampered-parameter'), client: adminClientThatAnswers() },
		{ query: vector('signature-absent'), client: adminClientThatAnswers() },
	];

	for (const launch of launches) {
		await handlerOver(sessionStore, launch.client)({ url: launchUrl(launch.query) });
	}

	// Deleting is the uninstall notice's job and the compliance receivers'; the
	// return leg overwrites the record. A handler that deleted here would turn a
	// refused probe into data loss.
	assert.deepEqual(
		sessionStore.calls.filter((call) => !call.startsWith('get:')),
		[],
	);
	assert.deepEqual([...sessionStore.sessions.keys()], [SHOP]);
});

test('the only document the probe ever asks for is the presentation query', async () => {
	const sessionStore = new RecordingSessionStore();

	await sessionStore.put(storedSession());

	const adminClient = adminClientThatAnswers();

	await handlerOver(sessionStore, adminClient)({ url: launchUrl(vector('valid-launch')) });

	assert.deepEqual(adminClient.documents, [`${SHOP}:${SHOP_AND_GRANT_DOCUMENT}`]);
	assert.ok(!SHOP_AND_GRANT_DOCUMENT.includes('customer'), 'the probe must not reach for buyer data');
	assert.ok(!SHOP_AND_GRANT_DOCUMENT.includes('order'), 'the probe must not reach for orders');
});

test('two launches of the same store mint two different states', async () => {
	const sessionStore = new RecordingSessionStore();
	const handler = handlerOver(sessionStore, adminClientThatAnswers());
	const url = launchUrl(vector('valid-launch'));

	const first = assertAuthorises(await handler({ url }), 'the first launch');
	const second = assertAuthorises(await handler({ url }), 'the second launch');

	assert.notEqual(first.searchParams.get('state'), second.searchParams.get('state'));
});
