import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { SHOP_SETTINGS_DOCUMENT, type ShopSettingsResult } from '../src/admin/documents.js';
import { AdminHttpError, AdminRequestTimedOut, type AdminGraphQLClient } from '../src/admin/graphqlClient.js';
import { ROUTES, STATUS } from '../src/contract/constants.js';
import { CredentialRevoked } from '../src/contract/errors.js';
import type { StoreSession } from '../src/contract/types.js';
import { TokenCipherError } from '../src/sessions/encryption.js';
import { FileSessionStore, type SessionStore } from '../src/sessions/sessionStore.js';
import {
	createEmbeddedScreenHandler,
	type AdminApiAccessRecord,
	type EmbeddedScreenDependencies,
	type EmbeddedScreenRequest,
	type EmbeddedScreenResponse,
} from '../src/ui/embedded.js';
import {
	APP_BRIDGE_SCRIPT_SRC,
	escapeHtml,
	renderSettingsScreen,
	type LinkState,
	type SettingsScreenState,
} from '../src/ui/render.js';
import { allScreenStrings, SCREEN_STRINGS } from '../src/ui/strings.js';

/**
 * Phase 12: the embedded settings screen and the admin bridge.
 *
 * Every token in this file comes from `test/vectors/session-token.json`, the same
 * golden vectors phase 5 verifies its own module against. Nothing here signs a
 * JWT: a test that minted its own tokens would be asserting that this file and the
 * verifier agree with EACH OTHER, which they always would, and a broken signature
 * check would keep passing.
 *
 * The session store is a real `FileSessionStore` over a real temporary directory,
 * because the "does this app hold a session for that store" predicate is a
 * filesystem probe and a fake store would not exercise it.
 */

/** The golden vectors, and what they were minted with. */
interface SessionTokenVectors {
	readonly secret: string;
	readonly clientId: string;
	readonly now: number;
	readonly knownShops: readonly string[];
	readonly cases: readonly {
		readonly name: string;
		readonly expected: 'valid' | 'rejected';
		/** `null` for the case that presents no token at all. */
		readonly token: string | null;
	}[];
}

const VECTORS: SessionTokenVectors = JSON.parse(
	readFileSync(new URL('./vectors/session-token.json', import.meta.url), 'utf8'),
) as SessionTokenVectors;

/** The instant the vectors were minted for. Every test runs on this clock. */
const NOW = VECTORS.now;

/** {@link NOW} as the handler writes it into a session and into an access record. */
const NOW_ISO = new Date(NOW).toISOString();

/** The store the `valid` vector is for. */
const SHOP = 'factuarea-dev.myshopify.com';

/** The store the second valid vector is for. Both are in `knownShops`. */
const OTHER_SHOP = 'factuarea-second.myshopify.com';

/** Name Shopify returns for {@link SHOP} in these tests. */
const SHOP_NAME = 'Factuarea Development Store';

/** Name Shopify returns for {@link OTHER_SHOP}. */
const OTHER_SHOP_NAME = 'Second Development Store';

/** A ciphertext-shaped value. Never decrypted here: the Admin client is a double. */
const ENCRYPTED_TOKEN = 'v1.AAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBB.CCCCCCCCCCCCCCCCCCCCCCCC';

/** @returns The token of a named vector case. */
function tokenOf(name: string): string {
	const token = VECTORS.cases.find((entry) => entry.name === name)?.token;

	if (typeof token !== 'string') {
		throw new Error(`vector case has no token: ${name}`);
	}

	return token;
}

/** A stored session for a store, with the instants pinned so nothing drifts. */
function sessionFor(shopDomain: string): StoreSession {
	return {
		shopDomain,
		encryptedAccessToken: ENCRYPTED_TOKEN,
		installedAt: '2025-12-01T00:00:00.000Z',
		lastAccessedAt: '2025-12-01T00:00:00.000Z',
	};
}

/** An Admin client that answers with a name, or throws whatever it was given. */
function adminClientReturning(names: Readonly<Record<string, string>>): AdminGraphQLClient {
	return {
		async query<T>(session: StoreSession, document: string): Promise<T> {
			assert.equal(document, SHOP_SETTINGS_DOCUMENT, 'the screen runs only the one enumerated document');

			const name = names[session.shopDomain];

			assert.ok(name !== undefined, `no name configured for ${session.shopDomain}`);

			const result: ShopSettingsResult = { shop: { name, myshopifyDomain: session.shopDomain } };

			return result as unknown as T;
		},
	};
}

/** An Admin client that always fails the same way. */
function adminClientThrowing(error: Error): AdminGraphQLClient {
	return {
		query<T>(): Promise<T> {
			return Promise.reject(error);
		},
	};
}

/** What one run of the handler recorded and answered. */
interface Harness {
	readonly handle: (request: EmbeddedScreenRequest) => Promise<EmbeddedScreenResponse>;
	readonly store: SessionStore;
	readonly directory: string;
	readonly records: AdminApiAccessRecord[];
	readonly linkStateRequests: string[];
	readonly cleanUp: () => void;
}

/** Everything a test may vary. */
interface HarnessOptions {
	readonly adminClient?: AdminGraphQLClient;
	readonly linkState?: LinkState | (() => Promise<LinkState>);
	readonly linkAccountUrl?: (shopDomain: string) => string;
	readonly adminApiVersion?: string;
}

/** Builds the handler over a real temporary session directory. */
function harness(options: HarnessOptions = {}): Harness {
	const directory = mkdtempSync(join(tmpdir(), 'factuarea-embedded-'));
	const store = new FileSessionStore(directory);
	const records: AdminApiAccessRecord[] = [];
	const linkStateRequests: string[] = [];
	const linkState = options.linkState ?? 'not_linked';

	const dependencies: EmbeddedScreenDependencies = {
		config: {
			shopifyClientId: VECTORS.clientId,
			shopifyClientSecret: VECTORS.secret,
			sessionStoreDir: directory,
			adminApiVersion: options.adminApiVersion ?? '2026-01',
		},
		sessionStore: store,
		adminClient:
			options.adminClient ??
			adminClientReturning({ [SHOP]: SHOP_NAME, [OTHER_SHOP]: OTHER_SHOP_NAME }),
		resolveLinkState: async (shopDomain) => {
			linkStateRequests.push(shopDomain);

			return typeof linkState === 'function' ? await linkState() : linkState;
		},
		linkAccountUrl: options.linkAccountUrl ?? ((shopDomain) => `https://app.factuarea.test/link?shop=${shopDomain}`),
		logger: {
			adminApiAccess(record) {
				records.push(record);
			},
		},
		now: () => NOW,
	};

	return {
		handle: createEmbeddedScreenHandler(dependencies),
		store,
		directory,
		records,
		linkStateRequests,
		cleanUp: () => rmSync(directory, { recursive: true, force: true }),
	};
}

/** A request carrying a session token in the `Authorization` header. */
function requestWithHeaderToken(token: string, query = ''): EmbeddedScreenRequest {
	return { url: `${ROUTES.embeddedScreen}${query}`, headers: { authorization: `Bearer ${token}` } };
}

/* -------------------------------------------------------------------------- */
/* 12.6 — nothing is served without a valid session token                      */
/* -------------------------------------------------------------------------- */

test('no token at all serves nothing', async () => {
	const app = harness();

	try {
		await app.store.put(sessionFor(SHOP));

		const response = await app.handle({ url: ROUTES.embeddedScreen, headers: {} });

		assert.equal(response.status, STATUS.embeddedScreenRejected);
		assert.equal(response.body, '');
		assert.deepEqual(response.headers, {});
	} finally {
		app.cleanUp();
	}
});

test('a rejected token serves nothing, whatever the reason, and says nothing about which check failed', async () => {
	const rejectedCases = VECTORS.cases.filter(
		(entry) => entry.expected === 'rejected' && typeof entry.token === 'string',
	);

	assert.ok(rejectedCases.length >= 10, 'the vectors should cover every rejection reason');

	const app = harness();

	try {
		await app.store.put(sessionFor(SHOP));

		for (const entry of rejectedCases) {
			const response = await app.handle(requestWithHeaderToken(tokenOf(entry.name)));

			assert.equal(
				response.status,
				STATUS.embeddedScreenRejected,
				`${entry.name} should be refused with ${STATUS.embeddedScreenRejected}`,
			);
			assert.equal(response.body, '', `${entry.name} must answer with an empty body`);
			assert.deepEqual(response.headers, {}, `${entry.name} must answer with no headers`);
		}

		assert.deepEqual(app.records, [], 'a refused request never reaches Shopify, so it records no access');
	} finally {
		app.cleanUp();
	}
});

test('a token for a store this app holds no session for serves nothing', async () => {
	// The vector is cryptographically perfect and names a store that was never
	// installed. This is the window an uninstall leaves open, closed.
	const app = harness();

	try {
		await app.store.put(sessionFor(SHOP));

		const response = await app.handle(requestWithHeaderToken(tokenOf('destination-is-another-store')));

		assert.equal(response.status, STATUS.embeddedScreenRejected);
		assert.equal(response.body, '');
	} finally {
		app.cleanUp();
	}
});

test('a valid token whose session was deleted between the check and the read serves nothing', async () => {
	const app = harness();

	try {
		await app.store.put(sessionFor(SHOP));

		// The predicate answered from the file that existed a moment ago; the record
		// is gone by the time it is read. Same 401 as an unknown store, not a 500.
		const store = app.store;
		const removingStore: SessionStore = {
			get: async (shopDomain) => {
				await store.delete(shopDomain);

				return null;
			},
			put: store.put.bind(store),
			delete: store.delete.bind(store),
			purgeExpired: store.purgeExpired.bind(store),
		};

		const handle = createEmbeddedScreenHandler({
			config: {
				shopifyClientId: VECTORS.clientId,
				shopifyClientSecret: VECTORS.secret,
				sessionStoreDir: app.directory,
				adminApiVersion: '2026-01',
			},
			sessionStore: removingStore,
			adminClient: adminClientReturning({ [SHOP]: SHOP_NAME }),
			resolveLinkState: async () => 'not_linked',
			linkAccountUrl: () => 'https://app.factuarea.test/link',
			logger: { adminApiAccess: () => undefined },
			now: () => NOW,
		});

		const response = await handle(requestWithHeaderToken(tokenOf('valid')));

		assert.equal(response.status, STATUS.embeddedScreenRejected);
		assert.equal(response.body, '');
	} finally {
		app.cleanUp();
	}
});

/* -------------------------------------------------------------------------- */
/* 12.6 — a token of another store never serves this one                       */
/* -------------------------------------------------------------------------- */

test('the store served is the one the token asserts, never the one the query parameter claims', async () => {
	// The vector is a valid token for the SECOND store, presented on a request
	// whose `shop` parameter names the first. Believing the parameter would hand
	// whoever holds any valid token the choice of which store to be served.
	const app = harness();

	try {
		await app.store.put(sessionFor(SHOP));
		await app.store.put(sessionFor(OTHER_SHOP));

		const response = await app.handle(
			requestWithHeaderToken(tokenOf('valid-shop-parameter-names-another-store'), `?shop=${SHOP}`),
		);

		assert.equal(response.status, STATUS.embeddedScreenServed);
		assert.ok(response.body.includes(OTHER_SHOP), 'the screen shows the store the token asserts');
		assert.ok(response.body.includes(OTHER_SHOP_NAME));
		assert.ok(!response.body.includes(SHOP_NAME), 'nothing about the parameter store may reach the page');
		assert.equal(app.records.length, 1);
		assert.equal(app.records[0]?.shopDomain, OTHER_SHOP);
		assert.equal(
			response.headers['Content-Security-Policy'],
			`frame-ancestors https://${OTHER_SHOP} https://admin.shopify.com;`,
			'the framing header names the token store too',
		);
		assert.deepEqual(app.linkStateRequests, [OTHER_SHOP]);
	} finally {
		app.cleanUp();
	}
});

/* -------------------------------------------------------------------------- */
/* 12.3, 12.4, 12.5 — a valid token serves the right state                     */
/* -------------------------------------------------------------------------- */

test('a valid token is served the screen, with this store name, framing headers and content type', async () => {
	const app = harness();

	try {
		await app.store.put(sessionFor(SHOP));

		const response = await app.handle(requestWithHeaderToken(tokenOf('valid')));

		assert.equal(response.status, STATUS.embeddedScreenServed);
		assert.equal(response.headers['Content-Type'], 'text/html; charset=utf-8');
		assert.equal(
			response.headers['Content-Security-Policy'],
			`frame-ancestors https://${SHOP} https://admin.shopify.com;`,
		);
		assert.equal(response.headers['X-Frame-Options'], undefined, 'never the header that contradicts framing');
		assert.ok(response.body.includes(SHOP_NAME));
		assert.ok(response.body.includes(SHOP));
	} finally {
		app.cleanUp();
	}
});

test('the session token may also arrive as the id_token parameter of the first embedded load', async () => {
	const app = harness();

	try {
		await app.store.put(sessionFor(SHOP));

		const response = await app.handle({
			url: `${ROUTES.embeddedScreen}?shop=${SHOP}&id_token=${tokenOf('valid')}`,
			headers: {},
		});

		assert.equal(response.status, STATUS.embeddedScreenServed);
		assert.ok(response.body.includes(SHOP_NAME));
	} finally {
		app.cleanUp();
	}
});

test('an unverifiable id_token parameter is refused exactly like an unverifiable header', async () => {
	const app = harness();

	try {
		await app.store.put(sessionFor(SHOP));

		const response = await app.handle({
			url: `${ROUTES.embeddedScreen}?id_token=${tokenOf('signature-altered-by-one-byte')}`,
			headers: {},
		});

		assert.equal(response.status, STATUS.embeddedScreenRejected);
		assert.equal(response.body, '');
	} finally {
		app.cleanUp();
	}
});

test('each of the three connection states is served with its own status, explanation and next step', async () => {
	const states: readonly LinkState[] = ['not_linked', 'link_pending', 'linked'];

	for (const state of states) {
		const app = harness({ linkState: state });

		try {
			await app.store.put(sessionFor(SHOP));

			const response = await app.handle(requestWithHeaderToken(tokenOf('valid')));
			const strings = SCREEN_STRINGS.states[state];

			assert.equal(response.status, STATUS.embeddedScreenServed);
			assert.ok(response.body.includes(escapeHtml(strings.status)), `${state}: status line`);
			assert.ok(response.body.includes(escapeHtml(strings.explanation)), `${state}: explanation`);
			assert.ok(response.body.includes(escapeHtml(strings.nextStep)), `${state}: next step`);

			// No two states may share a status line, or "distinguishable" is a claim
			// about the code rather than about what the merchant reads.
			for (const other of states) {
				if (other !== state) {
					assert.ok(
						!response.body.includes(escapeHtml(SCREEN_STRINGS.states[other].status)),
						`${state} must not also show the status of ${other}`,
					);
				}
			}
		} finally {
			app.cleanUp();
		}
	}
});

test('neither unlinked state claims that invoicing is running, and both offer the link action', async () => {
	for (const state of ['not_linked', 'link_pending'] as const) {
		const app = harness({ linkState: state });

		try {
			await app.store.put(sessionFor(SHOP));

			const response = await app.handle(requestWithHeaderToken(tokenOf('valid')));

			assert.ok(
				SCREEN_STRINGS.states[state].explanation.includes('is being invoiced'),
				`${state}: the message has to say what is happening to the orders`,
			);
			assert.ok(
				/nothing is being invoiced|none of your orders is being invoiced/i.test(
					SCREEN_STRINGS.states[state].explanation,
				),
				`${state}: it has to say that nothing is being invoiced`,
			);
			assert.ok(response.body.includes(escapeHtml(SCREEN_STRINGS.linkAction)), `${state}: link action`);
		} finally {
			app.cleanUp();
		}
	}
});

test('a linked account whose plan lacks the integrations module is explained with its next step', async () => {
	const app = harness({ linkState: 'linked_without_module' });

	try {
		await app.store.put(sessionFor(SHOP));

		const response = await app.handle(requestWithHeaderToken(tokenOf('valid')));
		const strings = SCREEN_STRINGS.states.linked_without_module;

		assert.equal(response.status, STATUS.embeddedScreenServed);
		assert.ok(response.body.includes(escapeHtml(strings.status)));
		assert.ok(response.body.includes(escapeHtml(strings.explanation)));
		assert.ok(response.body.includes(escapeHtml(strings.nextStep)));
		assert.ok(strings.nextStep.length > 0, 'a state without a next step leaves the merchant guessing');
		assert.ok(
			response.body.includes(escapeHtml(SCREEN_STRINGS.noChargeNote)),
			'the plan case is the one where a merchant most needs to be told nothing is paid inside Shopify',
		);
	} finally {
		app.cleanUp();
	}
});

test('the link action is a top-level navigation to the destination the seam composed', async () => {
	const app = harness({ linkAccountUrl: (shopDomain) => `https://app.factuarea.test/connect?store=${shopDomain}` });

	try {
		await app.store.put(sessionFor(SHOP));

		const response = await app.handle(requestWithHeaderToken(tokenOf('valid')));

		assert.ok(
			response.body.includes(`href="https://app.factuarea.test/connect?store=${SHOP}"`),
			'the destination reaching the markup is the one the seam composed for the token store',
		);
		assert.ok(response.body.includes('target="_top"'), 'the navigation leaves the admin frame');
	} finally {
		app.cleanUp();
	}
});

/* -------------------------------------------------------------------------- */
/* 12.3 — the session, the access record and the upstream failures             */
/* -------------------------------------------------------------------------- */

test('serving the screen renews the last access instant of that store and of no other', async () => {
	const app = harness();

	try {
		await app.store.put(sessionFor(SHOP));
		await app.store.put(sessionFor(OTHER_SHOP));

		await app.handle(requestWithHeaderToken(tokenOf('valid')));

		const served = await app.store.get(SHOP);
		const untouched = await app.store.get(OTHER_SHOP);

		assert.equal(served?.lastAccessedAt, NOW_ISO);
		assert.equal(served?.installedAt, '2025-12-01T00:00:00.000Z', 'nothing else about the record changes');
		assert.equal(served?.encryptedAccessToken, ENCRYPTED_TOKEN);
		assert.equal(untouched?.lastAccessedAt, '2025-12-01T00:00:00.000Z');
	} finally {
		app.cleanUp();
	}
});

test('every screen load records the access with four fields and a result, and never the data', async () => {
	const app = harness();

	try {
		await app.store.put(sessionFor(SHOP));

		await app.handle(requestWithHeaderToken(tokenOf('valid')));

		assert.equal(app.records.length, 1);

		const record = app.records[0];

		if (record === undefined) {
			throw new Error('the screen was served and recorded no access');
		}

		assert.deepEqual(Object.keys(record).sort(), ['actor', 'at', 'document', 'outcome', 'shopDomain']);
		assert.equal(record.at, NOW_ISO);
		assert.equal(record.shopDomain, SHOP);
		assert.equal(record.document, 'ShopSettings');
		assert.equal(record.outcome, 'succeeded');
		assert.ok(record.actor.includes(SHOP), 'who or what: the screen, and the store the token asserts');

		// The store name is what came back. It must not be anywhere in the record.
		assert.ok(
			!JSON.stringify(record).includes(SHOP_NAME),
			'the access log says a query ran, never what it returned',
		);
	} finally {
		app.cleanUp();
	}
});

test('a revoked credential sends the store back through authorisation instead of serving a screen', async () => {
	const app = harness({ adminClient: adminClientThrowing(new CredentialRevoked(SHOP)) });

	try {
		await app.store.put(sessionFor(SHOP));

		const response = await app.handle(requestWithHeaderToken(tokenOf('valid')));

		assert.equal(response.status, STATUS.redirect);
		assert.equal(response.headers['Location'], `${ROUTES.installEntry}?shop=${encodeURIComponent(SHOP)}`);
		assert.equal(response.body, '');
		assert.equal(app.records[0]?.outcome, 'revoked');
	} finally {
		app.cleanUp();
	}
});

test('a stored credential that no longer decrypts is treated exactly as a revoked one', async () => {
	const app = harness({ adminClient: adminClientThrowing(TokenCipherError.undecryptable()) });

	try {
		await app.store.put(sessionFor(SHOP));

		const response = await app.handle(requestWithHeaderToken(tokenOf('valid')));

		assert.equal(response.status, STATUS.redirect);
		assert.equal(response.headers['Location'], `${ROUTES.installEntry}?shop=${encodeURIComponent(SHOP)}`);
		assert.equal(app.records[0]?.outcome, 'revoked');
	} finally {
		app.cleanUp();
	}
});

test('a transient Shopify failure still serves the screen, with the domain and a notice saying why', async () => {
	for (const [error, outcome] of [
		[new AdminRequestTimedOut(SHOP, 15_000), 'timed-out'],
		[new AdminHttpError(SHOP, 503), 'failed'],
	] as const) {
		const app = harness({ adminClient: adminClientThrowing(error) });

		try {
			await app.store.put(sessionFor(SHOP));

			const response = await app.handle(requestWithHeaderToken(tokenOf('valid')));

			assert.equal(response.status, STATUS.embeddedScreenServed);
			assert.ok(response.body.includes(escapeHtml(SCREEN_STRINGS.notices.storeNameUnavailable)));
			assert.ok(response.body.includes(SHOP), 'the permanent domain stands in for the name');
			assert.ok(response.body.includes(escapeHtml(SCREEN_STRINGS.states.not_linked.status)));
			assert.equal(app.records[0]?.outcome, outcome);
		} finally {
			app.cleanUp();
		}
	}
});

test('a link check that cannot be answered falls back to "not linked" and says the question went unanswered', async () => {
	const app = harness({
		linkState: () => Promise.reject(new Error('Factuarea did not answer.')),
	});

	try {
		await app.store.put(sessionFor(SHOP));

		const response = await app.handle(requestWithHeaderToken(tokenOf('valid')));

		assert.equal(response.status, STATUS.embeddedScreenServed);
		assert.ok(response.body.includes(escapeHtml(SCREEN_STRINGS.notices.linkStateUnavailable)));
		assert.ok(
			response.body.includes(escapeHtml(SCREEN_STRINGS.states.not_linked.status)),
			'the fallback is the state that cannot claim invoicing is running',
		);
	} finally {
		app.cleanUp();
	}
});

/* -------------------------------------------------------------------------- */
/* 12.2 — the admin bridge, and only from Shopify                              */
/* -------------------------------------------------------------------------- */

test('the page loads the admin bridge from Shopify and declares the application id before it', () => {
	const document = renderSettingsScreen(baseState());

	assert.equal(APP_BRIDGE_SCRIPT_SRC, 'https://cdn.shopify.com/shopifycloud/app-bridge.js');
	assert.ok(document.includes(`<script src="${APP_BRIDGE_SCRIPT_SRC}"></script>`));
	assert.ok(document.includes('<meta name="shopify-api-key" content="a-client-id">'));
	assert.ok(
		document.indexOf('shopify-api-key') < document.indexOf(APP_BRIDGE_SCRIPT_SRC),
		'the bridge reads the meta tag while it initialises, so the tag comes first',
	);
});

test('the page carries no second script and no copy of the bridge', () => {
	const document = renderSettingsScreen(baseState());
	const scripts = document.match(/<script\b[^>]*>/g) ?? [];

	assert.equal(scripts.length, 1, 'exactly one script tag, and it is the one served by Shopify');
	assert.equal(scripts[0], `<script src="${APP_BRIDGE_SCRIPT_SRC}">`);
	assert.ok(
		!/app-bridge[^"']*\.js/.test(document.replace(APP_BRIDGE_SCRIPT_SRC, '')),
		'no second address that looks like a vendored bridge',
	);
});

/* -------------------------------------------------------------------------- */
/* 12.6 — no string of the screen lives outside the strings module             */
/* -------------------------------------------------------------------------- */

/**
 * Every piece of visible text on the rendered page, in document order.
 *
 * "Visible" is the text a merchant reads: the character data between tags, with
 * the contents of `<script>` and `<style>` removed first — a stylesheet is not
 * copy, and the bridge is Shopify's. Attribute values are not text a merchant
 * reads either, and the two that could become one (`title`, `aria-label`) are
 * asserted absent below rather than being swept, which is the stronger statement.
 */
function visibleTextOf(document: string): readonly string[] {
	const withoutRawBlocks = document.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/g, '');

	return withoutRawBlocks
		.split(/<[^>]*>/)
		.map((piece) => unescapeHtml(piece).trim())
		.filter((piece) => piece.length > 0);
}

/** The inverse of `escapeHtml`, for the five entities it can produce. */
function unescapeHtml(value: string): string {
	return value
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, '&');
}

test('every visible piece of text on the screen comes from the strings module or from the store itself', async () => {
	// The whole point of the assertion is that it holds for every state, not for a
	// convenient one, so the page is rendered once per state through the real
	// handler and swept.
	for (const state of ['not_linked', 'link_pending', 'linked', 'linked_without_module'] as const) {
		const app = harness({ linkState: state });

		try {
			await app.store.put(sessionFor(SHOP));

			const response = await app.handle(requestWithHeaderToken(tokenOf('valid')));
			const allowed = new Set<string>([...allScreenStrings(), SHOP_NAME, SHOP]);

			for (const piece of visibleTextOf(response.body)) {
				assert.ok(
					allowed.has(piece),
					`${state}: this text is on the screen and not in src/ui/strings.ts: ${JSON.stringify(piece)}`,
				);
			}
		} finally {
			app.cleanUp();
		}
	}
});

test('the sweep of visible text would catch a string written outside the strings module', () => {
	// The gate proving itself. A hand-written sentence spliced into the same
	// document has to be reported, or the assertion above is green by not looking.
	const document = renderSettingsScreen(baseState()).replace(
		'</main>',
		'<p>Everything is connected and your orders are being invoiced.</p></main>',
	);

	const allowed = new Set<string>([...allScreenStrings(), 'A Store', SHOP]);
	const strays = visibleTextOf(document).filter((piece) => !allowed.has(piece));

	assert.deepEqual(strays, ['Everything is connected and your orders are being invoiced.']);
});

test('the screen paints no text into an attribute a merchant would read', () => {
	const document = renderSettingsScreen(baseState());

	for (const attribute of ['title=', 'aria-label=', 'placeholder=', 'alt=']) {
		assert.ok(
			!document.includes(attribute),
			`${attribute} would put a sentence where the visible-text sweep does not look`,
		);
	}
});

/* -------------------------------------------------------------------------- */
/* Rendering: escaping and the notices                                         */
/* -------------------------------------------------------------------------- */

/** A state with values a test can recognise. */
function baseState(): SettingsScreenState {
	return {
		apiKey: 'a-client-id',
		shopName: 'A Store',
		shopDomain: SHOP,
		link: 'not_linked',
		linkAccountUrl: 'https://app.factuarea.test/link',
		notices: [],
	};
}

test('a store name that carries markup is escaped, not rendered', () => {
	const document = renderSettingsScreen({
		...baseState(),
		shopName: '<script>alert(1)</script> & "quotes"',
	});

	assert.ok(!document.includes('<script>alert(1)</script>'));
	assert.ok(document.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot;'));
});

test('a destination that is not absolute HTTPS is not rendered as a link at all', () => {
	const document = renderSettingsScreen({
		...baseState(),
		linkAccountUrl: 'javascript:alert(1)',
	});

	assert.ok(!document.includes('javascript:'));
	assert.ok(!document.includes(SCREEN_STRINGS.linkAction));
});

test('the linked states do not offer the link action again', () => {
	for (const state of ['linked', 'linked_without_module'] as const) {
		const document = renderSettingsScreen({ ...baseState(), link: state });

		assert.ok(!document.includes(SCREEN_STRINGS.linkAction), `${state} must not offer the action again`);
	}
});

test('a pinned API version inside its warning margin puts a quiet notice on the screen', async () => {
	// The clock cannot move — the tokens are golden vectors minted for one instant —
	// so the VERSION moves instead: `2025-01` is inside its margin on that clock and
	// `2026-01` is not. Both dates come from the calendar, and neither is restated
	// here.
	const app = harness({ adminApiVersion: '2025-01' });

	try {
		await app.store.put(sessionFor(SHOP));

		const response = await app.handle(requestWithHeaderToken(tokenOf('valid')));

		assert.ok(response.body.includes(escapeHtml(SCREEN_STRINGS.notices.apiVersionExpiringSoon)));
	} finally {
		app.cleanUp();
	}
});

test('a pinned API version with plenty of support left puts no notice on the screen', async () => {
	const app = harness({ adminApiVersion: '2026-01' });

	try {
		await app.store.put(sessionFor(SHOP));

		const response = await app.handle(requestWithHeaderToken(tokenOf('valid')));

		assert.ok(!response.body.includes(SCREEN_STRINGS.notices.apiVersionExpiringSoon));
	} finally {
		app.cleanUp();
	}
});
