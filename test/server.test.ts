import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { type IncomingHttpHeaders, request as httpRequest, type Server } from 'node:http';
import { test } from 'node:test';

import {
	ROUTES,
	SHOPIFY_HEADERS,
	STATUS,
	WEBHOOK_ROUTES,
	WEBHOOK_TOPICS,
} from '../src/contract/constants.js';
import type { WebhookReceiverResponse } from '../src/contract/types.js';
import type { EmbeddedScreenResponse } from '../src/ui/embedded.js';
import type { InstallEntryResponse } from '../src/oauth/installEntry.js';
import type { OAuthCallbackResponse } from '../src/oauth/callback.js';
import {
	createServer,
	HEALTH_CHECK_PATH,
	type ServerDependencies,
	type WebhookReceivers,
} from '../src/server.js';
import type { WebhookHandler } from '../src/webhooks/complianceGuard.js';

/**
 * The router, over a real socket: which PATH reaches which HANDLER.
 *
 *
 * ## The hole this file closes, and why the type system cannot
 *
 * `src/server.ts` mounts five webhook receivers from one object
 * ({@link WebhookReceivers}), and `src/index.ts` builds that object. All five
 * fields have the SAME type — `WebhookHandler` — so ANY permutation of them
 * compiles. Nothing else imported `createServer` at all, so until this file
 * existed the whole suite went on passing with the wiring shuffled.
 *
 * That is not a theoretical loss. Swap `appScopesUpdate` with `appUninstalled`
 * and every store that WIDENS its permissions — the re-consent this whole change
 * exists to produce — arrives at the uninstall receiver and has its session
 * DELETED, while the `app/uninstalled` notice arrives at a receiver that reads a
 * `current` field the uninstall payload does not have, learns nothing and deletes
 * nothing. Uninstalled stores keep their credential; re-consenting stores lose
 * theirs. Both receivers answer 200, so Shopify never retries and nothing anywhere
 * reports it. `design.md` D6 is written against exactly that failure.
 *
 * So the assertion here is not "a signed notice is answered 200". It is that a
 * signed notice to route R reaches the receiver handed to the router under R's
 * FIELD NAME and reaches NO OTHER — five receivers that are told apart by what
 * they record, asserted one route at a time, so a permutation shows up as the
 * wrong name in the log rather than as a status code that is right either way.
 *
 * `src/index.ts` itself is not imported and must not be: it calls `start()` at
 * module load, so importing it would read the environment, open the session
 * directory and bind a port. What this file pins is therefore the ROUTER half of
 * the composition — field name to path — and the other half, which real
 * implementation goes under which field name, stays a two-line read of
 * `src/index.ts` against the table below.
 *
 *
 * ## Why a real server and a real socket
 *
 * Every other suite in this repository exercises a handler as a value, which is
 * what makes them fast and what makes them blind to this. The three properties
 * asserted below are properties of the WIRE and of the ORDER things happen in:
 * that the guard sits in front of every receiver, that a wrong method is answered
 * before the guard rather than after it, and that nothing at all sits in front of
 * the launch path. None of the three can be observed from a handler's return
 * value.
 *
 * The port is ephemeral — `listen(0)` on `127.0.0.1` — so nothing collides with a
 * developer's machine or with another test file, and every server is closed in a
 * `finally`, with its sockets destroyed, so a failing assertion cannot leave a
 * listener behind for the rest of the run.
 */

/** Ceiling per test: a request that never answers must fail the suite, not hang it. */
const TEST_TIMEOUT_MS = 5_000;

/** The application secret these tests sign with. Shaped like Shopify's, never a real one. */
const SECRET = 'shpss_invented_for_the_router_tests_0000';

/** The store every notice below names. */
const SHOP = 'router-fixture.myshopify.com';

/**
 * Field name to path, spelled out rather than derived.
 *
 * The duplication IS the test. Deriving this from `WEBHOOK_TOPICS` would assert
 * the router against the same value the router is built from, which is how a
 * wiring test ends up agreeing with whatever the wiring happens to be. The
 * cross-check below then guards the duplication in both directions, so a sixth
 * signed route cannot be added without appearing here.
 */
const WEBHOOK_WIRING: readonly {
	readonly field: keyof WebhookReceivers;
	readonly route: string;
	readonly topic: string;
}[] = [
	{ field: 'customersDataRequest', route: ROUTES.customersDataRequest, topic: 'customers/data_request' },
	{ field: 'customersRedact', route: ROUTES.customersRedact, topic: 'customers/redact' },
	{ field: 'shopRedact', route: ROUTES.shopRedact, topic: 'shop/redact' },
	{ field: 'appUninstalled', route: ROUTES.appUninstalled, topic: 'app/uninstalled' },
	{ field: 'appScopesUpdate', route: ROUTES.appScopesUpdate, topic: 'app/scopes_update' },
];

/**
 * A body for each topic, in the shape Shopify sends it.
 *
 * The scope-change notice deliberately carries NO `shop_domain`: its real payload
 * carries `shop_id` and the grant, and the store is resolved from the unsigned
 * header by the guard's fallback. Handing it a `shop_domain` it does not have
 * would hide the one path this receiver actually takes.
 */
function bodyFor(topic: string): Buffer {
	if (topic === 'app/scopes_update') {
		return Buffer.from(
			JSON.stringify({ id: 1234, shop_id: 548380009, previous: [], current: [], updated_at: '2026-09-19T10:00:00Z' }),
			'utf8',
		);
	}

	return Buffer.from(JSON.stringify({ shop_id: 548380009, shop_domain: SHOP }), 'utf8');
}

/**
 * The webhook signature: base64 HMAC-SHA256 over the RAW bytes.
 *
 * Computed here rather than read from `test/fixtures/compliance/signatures.json`
 * because these bodies are this file's own, and what is under test is the ROUTE a
 * verified notice takes — not the verification rule, which has its own golden
 * vectors in `test/webhookSignature.test.ts` and its own suite in
 * `test/complianceWebhooks.test.ts`. The two 401 cases below are what keeps this
 * shortcut honest: a signature this file computed wrong would make every routing
 * case fail, not pass.
 */
function sign(body: Buffer): string {
	return createHmac('sha256', SECRET).update(body).digest('base64');
}

/* -------------------------------------------------------------------------- */
/* A server, and a client that does not pool connections                       */
/* -------------------------------------------------------------------------- */

interface HttpResponse {
	readonly status: number;
	readonly headers: IncomingHttpHeaders;
	readonly body: string;
	/** Header names exactly as they went on the wire, for "the router adds nothing". */
	readonly headerNames: readonly string[];
}

interface RequestOptions {
	readonly method: string;
	readonly path: string;
	readonly headers?: Readonly<Record<string, string>>;
	readonly body?: Buffer;
}

/**
 * One request, on its own connection.
 *
 * `agent: false` rather than the global agent, and rather than `fetch`: a pooled
 * keep-alive connection outlives the request and keeps `server.close()` waiting,
 * which turns a finished test into a hung suite. A hung job reads as broken
 * infrastructure and gets retried; a red one gets fixed.
 */
function send(port: number, options: RequestOptions): Promise<HttpResponse> {
	return new Promise((resolve, reject) => {
		const request = httpRequest(
			{
				host: '127.0.0.1',
				port,
				method: options.method,
				path: options.path,
				headers: options.headers,
				agent: false,
			},
			(response) => {
				const chunks: Buffer[] = [];

				response.on('data', (chunk: Buffer) => chunks.push(chunk));
				response.on('error', reject);
				response.on('end', () => {
					const headerNames: string[] = [];

					for (let index = 0; index < response.rawHeaders.length; index += 2) {
						const name = response.rawHeaders[index];

						if (name !== undefined) {
							headerNames.push(name.toLowerCase());
						}
					}

					resolve({
						status: response.statusCode ?? 0,
						headers: response.headers,
						body: Buffer.concat(chunks).toString('utf8'),
						headerNames,
					});
				});
			},
		);

		request.on('error', reject);

		if (options.body !== undefined) {
			request.write(options.body);
		}

		request.end();
	});
}

/** Everything the server was asked to do, recorded by the doubles below. */
interface Harness {
	readonly dependencies: ServerDependencies;
	/** `<field>:<shopDomain>:<topic>` for every receiver that ran, in order. */
	readonly receiverLog: string[];
	/** Request targets the launch handler was reached with. */
	readonly installEntryTargets: string[];
	readonly oauthCallbackTargets: string[];
	readonly embeddedScreenTargets: string[];
}

/**
 * Five receivers that are told apart by what they record, plus the three
 * non-webhook handlers as recording stubs.
 *
 * Each receiver also names itself in a response header, so the answer on the WIRE
 * identifies which one ran independently of the in-process log. A router that
 * merged headers of its own — which this one must never do — would show up there
 * too.
 */
function harness(overrides: { readonly throwingRoute?: string } = {}): Harness {
	const receiverLog: string[] = [];
	const installEntryTargets: string[] = [];
	const oauthCallbackTargets: string[] = [];
	const embeddedScreenTargets: string[] = [];

	const receiver = (field: keyof WebhookReceivers, route: string): WebhookHandler => {
		return async (notice): Promise<WebhookReceiverResponse> => {
			receiverLog.push(`${field}:${notice.shopDomain}:${notice.topic}`);

			if (overrides.throwingRoute === route) {
				// A receiver that fails for real — a session file that cannot be
				// deleted. The router owes Shopify a 500 for it, because a delete that
				// did not happen has to be retried.
				throw new Error('the receiver failed for real');
			}

			return { status: STATUS.webhookAccepted, headers: { 'Content-Length': '0', 'X-Receiver': field }, body: '' };
		};
	};

	return {
		receiverLog,
		installEntryTargets,
		oauthCallbackTargets,
		embeddedScreenTargets,
		dependencies: {
			config: { shopifyClientSecret: SECRET },
			installEntry: async (request): Promise<InstallEntryResponse> => {
				installEntryTargets.push(request.url);

				// A redirect, which is what the real handler answers on every path it
				// does not reject. It is deliberately NOT a rejection: the point of the
				// launch cases below is that the handler was REACHED, and a stub that
				// rejected would make "reached and rejected" indistinguishable from
				// "rejected in front of the handler".
				return { status: STATUS.redirect, headers: { Location: 'https://example.invalid/authorize' }, body: '' };
			},
			oauthCallback: async (request): Promise<OAuthCallbackResponse> => {
				oauthCallbackTargets.push(request.url);

				return { status: STATUS.redirect, headers: { Location: '/' }, body: '' };
			},
			embeddedScreen: async (request): Promise<EmbeddedScreenResponse> => {
				embeddedScreenTargets.push(request.url ?? '');

				return {
					status: STATUS.embeddedScreenServed,
					headers: { 'Content-Type': 'text/html; charset=utf-8' },
					body: '<!doctype html><title>screen</title>',
				};
			},
			webhookReceivers: {
				customersDataRequest: receiver('customersDataRequest', ROUTES.customersDataRequest),
				customersRedact: receiver('customersRedact', ROUTES.customersRedact),
				shopRedact: receiver('shopRedact', ROUTES.shopRedact),
				appUninstalled: receiver('appUninstalled', ROUTES.appUninstalled),
				appScopesUpdate: receiver('appScopesUpdate', ROUTES.appScopesUpdate),
			},
		},
	};
}

/**
 * Runs `body` against a listening server and closes it whatever happens.
 *
 * `closeAllConnections()` alongside `close()`: `close` stops accepting and then
 * waits for what is open, and a client that kept a socket would hold the suite
 * open for its whole idle timeout.
 */
async function withServer(harnessed: Harness, body: (port: number) => Promise<void>): Promise<void> {
	const server: Server = createServer(harnessed.dependencies);

	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => resolve());
	});

	try {
		const address = server.address();

		assert.ok(address !== null && typeof address !== 'string', 'the server must be listening on a TCP port');

		await body(address.port);
	} finally {
		await new Promise<void>((resolve) => {
			server.close(() => resolve());
			server.closeAllConnections();
		});
	}
}

/* -------------------------------------------------------------------------- */
/* The table itself                                                            */
/* -------------------------------------------------------------------------- */

test('the wiring table is the whole set of signed routes the contract declares', () => {
	// Guards the hand-written table in both directions. A sixth signed route added
	// to the contract fails HERE — where the fix is to add a row and a case — rather
	// than being mounted by the router and probed by nobody, which is the exact
	// shape of the defect this file was written for.
	assert.deepEqual(
		Object.fromEntries(WEBHOOK_WIRING.map((entry) => [entry.topic, entry.route])),
		{ ...WEBHOOK_TOPICS },
		'the table and WEBHOOK_TOPICS must agree, topic for topic and address for address',
	);
	assert.deepEqual(
		WEBHOOK_WIRING.map((entry) => entry.route).sort(),
		[...WEBHOOK_ROUTES].sort(),
		'every signed route must have a row, and every row a signed route',
	);
	assert.deepEqual(
		Object.keys(harness().dependencies.webhookReceivers).sort(),
		WEBHOOK_WIRING.map((entry) => entry.field).sort(),
		'every field of WebhookReceivers must be named by exactly one row',
	);
});

/* -------------------------------------------------------------------------- */
/* (a) A signed notice reaches ITS receiver, and no other                      */
/* -------------------------------------------------------------------------- */

for (const wiring of WEBHOOK_WIRING) {
	test(`a signed notice to ${wiring.route} reaches the ${wiring.field} receiver and no other`, { timeout: TEST_TIMEOUT_MS }, async () => {
		const harnessed = harness();

		await withServer(harnessed, async (port) => {
			const body = bodyFor(wiring.topic);
			const response = await send(port, {
				method: 'POST',
				path: wiring.route,
				headers: {
					'content-type': 'application/json',
					[SHOPIFY_HEADERS.webhookHmac]: sign(body),
					[SHOPIFY_HEADERS.shopDomain]: SHOP,
					[SHOPIFY_HEADERS.topic]: wiring.topic,
				},
				body,
			});

			assert.equal(response.status, STATUS.webhookAccepted, `${wiring.route} did not accept an authentic notice`);

			// THE ASSERTION THIS FILE EXISTS FOR. Exactly one receiver ran, and it is
			// the one the router was handed under this route's field name. Permuting
			// two fields in `src/server.ts` leaves every status code correct and puts
			// the other name here.
			assert.deepEqual(
				harnessed.receiverLog,
				[`${wiring.field}:${SHOP}:${wiring.topic}`],
				`${wiring.route} is wired to the wrong receiver, or to more than one`,
			);

			// Said again on the wire, by a witness the in-process log cannot influence.
			assert.equal(response.headers['x-receiver'], wiring.field, `${wiring.route} answered from another receiver`);

			// And the router added nothing of its own on the way out: the receiver's
			// header map is what reached the socket. `date` and `connection` are
			// Node's, and nothing else may be there.
			assert.deepEqual(
				response.headerNames.filter((name) => name !== 'date' && name !== 'connection'),
				['content-length', 'x-receiver'],
				`${wiring.route}: the router merged headers of its own into the answer`,
			);
		});
	});
}

test('no signed route is reachable from another signed route', { timeout: TEST_TIMEOUT_MS }, async () => {
	// The same guarantee stated once over the whole table, so that a permutation
	// shows up as one legible failure naming both routes rather than as five
	// per-route reds that each have to be read on their own.
	const harnessed = harness();

	await withServer(harnessed, async (port) => {
		for (const wiring of WEBHOOK_WIRING) {
			const body = bodyFor(wiring.topic);

			await send(port, {
				method: 'POST',
				path: wiring.route,
				headers: {
					[SHOPIFY_HEADERS.webhookHmac]: sign(body),
					[SHOPIFY_HEADERS.shopDomain]: SHOP,
					[SHOPIFY_HEADERS.topic]: wiring.topic,
				},
				body,
			});
		}

		assert.deepEqual(
			harnessed.receiverLog.map((entry) => entry.split(':')[0]),
			WEBHOOK_WIRING.map((wiring) => wiring.field),
			'the five routes were served by receivers in another order: the router and src/index.ts disagree ' +
				'about which receiver belongs to which path, and every one of them still answers 200',
		);
	});
});

/* -------------------------------------------------------------------------- */
/* (b) An unsigned notice is 401 with an empty body, and no receiver runs      */
/* -------------------------------------------------------------------------- */

for (const wiring of WEBHOOK_WIRING) {
	test(`an unsigned POST to ${wiring.route} is exactly 401 and reaches no receiver`, { timeout: TEST_TIMEOUT_MS }, async () => {
		const harnessed = harness();

		await withServer(harnessed, async (port) => {
			const body = bodyFor(wiring.topic);
			const response = await send(port, {
				method: 'POST',
				path: wiring.route,
				headers: {
					'content-type': 'application/json',
					[SHOPIFY_HEADERS.shopDomain]: SHOP,
					[SHOPIFY_HEADERS.topic]: wiring.topic,
				},
				body,
			});

			// 401 and not 403, 404, 422 or 500: the App Store review probes the three
			// compliance addresses with a deliberately wrong signature and requires
			// exactly this. The two lifecycle routes are guarded identically, which is
			// the property the router's single mounting loop is supposed to produce —
			// and the only place it can be observed is here, on the wire.
			assert.equal(response.status, 401, `${wiring.route} answered ${response.status} to an unsigned notice`);
			assert.equal(response.status, STATUS.complianceWebhookRejected);
			assert.equal(response.body, '', `${wiring.route}: a rejected notice is told the status and nothing else`);
			assert.deepEqual(
				response.headerNames.filter((name) => name !== 'date' && name !== 'connection'),
				['content-length'],
				`${wiring.route}: no header may vary with the reason, the store or whether either exists`,
			);
			assert.deepEqual(harnessed.receiverLog, [], `${wiring.route}: a receiver ran on a notice that did not authenticate`);
		});
	});
}

test('a notice signed with another secret reaches no receiver either', { timeout: TEST_TIMEOUT_MS }, async () => {
	// The guard is handed `config.shopifyClientSecret` by the router and by nothing
	// else. A router that passed the wrong value — or an empty one — would accept
	// notices signed by anybody, and every test that builds its own signature with
	// the same wrong value would keep passing.
	const harnessed = harness();

	await withServer(harnessed, async (port) => {
		for (const wiring of WEBHOOK_WIRING) {
			const body = bodyFor(wiring.topic);
			const response = await send(port, {
				method: 'POST',
				path: wiring.route,
				headers: {
					[SHOPIFY_HEADERS.webhookHmac]: createHmac('sha256', 'another-application-secret').update(body).digest('base64'),
					[SHOPIFY_HEADERS.shopDomain]: SHOP,
					[SHOPIFY_HEADERS.topic]: wiring.topic,
				},
				body,
			});

			assert.equal(response.status, STATUS.complianceWebhookRejected, wiring.route);
		}

		assert.deepEqual(harnessed.receiverLog, []);
	});
});

/* -------------------------------------------------------------------------- */
/* (c) A wrong method is answered BEFORE the guard                             */
/* -------------------------------------------------------------------------- */

for (const wiring of WEBHOOK_WIRING) {
	test(`a GET on ${wiring.route} is 405 with Allow: POST, decided before the guard`, { timeout: TEST_TIMEOUT_MS }, async () => {
		const harnessed = harness();

		await withServer(harnessed, async (port) => {
			const response = await send(port, { method: 'GET', path: wiring.route });

			// MEASURED, and asserted as measured: 405 and not 401. A webhook path
			// reached with the wrong verb is a manifest mistake, not a forged notice,
			// and answering 401 to it would hide the mistake behind the status the
			// review expects to see. `Allow` names the one method the path accepts,
			// which is what makes the 405 actionable instead of decorative.
			assert.equal(response.status, 405, `${wiring.route} answered ${response.status} to a GET`);
			assert.equal(response.headers['allow'], 'POST', `${wiring.route} did not name the method it accepts`);
			assert.equal(response.body, '');
			assert.deepEqual(
				response.headerNames.filter((name) => name !== 'date' && name !== 'connection'),
				['allow', 'content-length'],
			);
			assert.deepEqual(harnessed.receiverLog, [], `${wiring.route}: a receiver ran on a GET`);
		});
	});
}

/* -------------------------------------------------------------------------- */
/* (d) The launch path: nothing in front of it demands a signature             */
/* -------------------------------------------------------------------------- */

test('an UNSIGNED GET on the launch path reaches the install handler', { timeout: TEST_TIMEOUT_MS }, async () => {
	// `design.md` D11, correction D-E127.7. The re-authorisation link on the
	// settings screen is composed by this app and pressed by the merchant, so
	// Shopify never signs it. It has to arrive AT THE HANDLER, which is the only
	// piece entitled to sort a launch into signed, tampered or merchant-initiated.
	// A guard mounted in front of this path — the webhook one by a copy-paste, a
	// generic authentication layer, a redirect to a sign-in page — would turn the
	// whole re-authorisation story into a 401 or a 400 that no unit test of the
	// handler could see, because the handler would never run.
	const harnessed = harness();

	await withServer(harnessed, async (port) => {
		const target = `${ROUTES.installEntry}?shop=${SHOP}`;
		const response = await send(port, { method: 'GET', path: target });

		assert.deepEqual(harnessed.installEntryTargets, [target], 'the launch handler was not reached');
		assert.equal(response.status, STATUS.redirect, `an unsigned launch answered ${response.status}`);
		assert.notEqual(response.status, STATUS.complianceWebhookRejected, 'something in front demanded a signature');
		assert.notEqual(response.status, STATUS.installEntryRejected, 'the arrival was rejected before the handler ran');
		assert.deepEqual(harnessed.receiverLog, [], 'a webhook receiver ran on the launch path');
	});
});

test('the launch path is reached with its query VERBATIM, signature or none', { timeout: TEST_TIMEOUT_MS }, async () => {
	// What the handler decides about a signature is `test/installEntry.test.ts`'s
	// subject. What this asserts is that all three arrivals get there at all, and
	// get there with the bytes they were sent: the handler verifies the signature
	// over the query, so a router that re-serialised it would break every genuine
	// launch while leaving every handler unit test green.
	const harnessed = harness();

	await withServer(harnessed, async (port) => {
		const targets = [
			`${ROUTES.installEntry}?shop=${SHOP}`,
			`${ROUTES.installEntry}?shop=${SHOP}&hmac=${'0'.repeat(64)}&timestamp=1756900000`,
			`${ROUTES.installEntry}?embedded=1&hmac=&shop=${SHOP}`,
			ROUTES.installEntry,
		];

		for (const target of targets) {
			const response = await send(port, { method: 'GET', path: target });

			assert.equal(response.status, STATUS.redirect, target);
		}

		assert.deepEqual(harnessed.installEntryTargets, targets, 'the launch handler saw a query it was not sent');
	});
});

test('the authorisation return and the embedded screen reach their own handlers', { timeout: TEST_TIMEOUT_MS }, async () => {
	// The other two non-webhook routes, on the same table. `/auth/callback` is not
	// `/auth` — exact pathname matching is what stops a near-miss in the manifest
	// from working in testing and failing in review — and `/` is the screen, which
	// is the only handler here that is given the request headers, because the
	// session token arrives in `Authorization`.
	const harnessed = harness();

	await withServer(harnessed, async (port) => {
		const callback = await send(port, { method: 'GET', path: `${ROUTES.oauthCallback}?code=abc&shop=${SHOP}` });
		const screen = await send(port, {
			method: 'GET',
			path: `${ROUTES.embeddedScreen}?shop=${SHOP}`,
			headers: { [SHOPIFY_HEADERS.authorization]: 'Bearer a.session.token' },
		});

		assert.equal(callback.status, STATUS.redirect);
		assert.deepEqual(harnessed.oauthCallbackTargets, [`${ROUTES.oauthCallback}?code=abc&shop=${SHOP}`]);
		assert.deepEqual(harnessed.installEntryTargets, [], '/auth/callback was served by the launch handler');

		assert.equal(screen.status, STATUS.embeddedScreenServed);
		assert.deepEqual(harnessed.embeddedScreenTargets, [`${ROUTES.embeddedScreen}?shop=${SHOP}`]);
		assert.equal(screen.headers['content-type'], 'text/html; charset=utf-8', 'the screen owns its own headers');
	});
});

/* -------------------------------------------------------------------------- */
/* The rest of the dispatcher                                                  */
/* -------------------------------------------------------------------------- */

test('a path this app does not serve is 404 with an empty body and no hint', { timeout: TEST_TIMEOUT_MS }, async () => {
	const harnessed = harness();

	await withServer(harnessed, async (port) => {
		// `/auth/` is NOT `/auth`, and a near miss on a webhook address is not
		// redirected to the real one: a router that helpfully repaired a typo would
		// make a wrong manifest work here and fail in review, which is the worst
		// possible place to discover it.
		for (const path of ['/auth/', '/webhooks/app/uninstall', '/webhooks', '/admin', '/index.html']) {
			const response = await send(port, { method: 'GET', path });

			assert.equal(response.status, STATUS.notFound, path);
			assert.equal(response.body, '', `${path} answered with something to read`);
			assert.deepEqual(
				response.headerNames.filter((name) => name !== 'date' && name !== 'connection'),
				['content-length'],
				`${path} answered with a header that says something about this app`,
			);
		}

		assert.deepEqual(harnessed.receiverLog, []);
		assert.deepEqual(harnessed.installEntryTargets, []);
	});
});

test('the health path answers two bytes and reveals nothing else', { timeout: TEST_TIMEOUT_MS }, async () => {
	// It is unauthenticated by definition, so everything it says is said to
	// everyone: no version, no build, no configuration, no store count.
	const harnessed = harness();

	await withServer(harnessed, async (port) => {
		const response = await send(port, { method: 'GET', path: HEALTH_CHECK_PATH });

		assert.equal(response.status, STATUS.webhookAccepted);
		assert.equal(response.body, 'ok');
		assert.ok(!Object.keys(WEBHOOK_TOPICS).some((topic) => response.body.includes(topic)));
	});
});

test('no framework header is emitted on any route', { timeout: TEST_TIMEOUT_MS }, async () => {
	// `test/securityHeaders.test.ts` asserts what the screen emits. This asserts
	// what NOBODY emits: adding a framework here would put a `Server` or an
	// `X-Powered-By` on every answer and would undo that suite's guarantee without
	// touching its file.
	const harnessed = harness();

	await withServer(harnessed, async (port) => {
		for (const path of [HEALTH_CHECK_PATH, ROUTES.installEntry, ROUTES.embeddedScreen, '/nothing-here']) {
			const response = await send(port, { method: 'GET', path });

			assert.ok(!response.headerNames.includes('server'), `${path} announced a server`);
			assert.ok(!response.headerNames.includes('x-powered-by'), `${path} announced a framework`);
		}
	});
});

test('a receiver that throws is answered 500, so Shopify retries the delete', { timeout: TEST_TIMEOUT_MS }, async () => {
	// Reached only when a receiver fails for real — a session file that cannot be
	// deleted, a full disk. 500 is deliberate: Shopify retries anything that is not
	// 2xx, and for `shop/redact` that is the difference between data that goes and
	// data that stays. Swallowing it into a 200 would lose the notice silently.
	const harnessed = harness({ throwingRoute: ROUTES.shopRedact });

	await withServer(harnessed, async (port) => {
		const body = bodyFor('shop/redact');
		const response = await send(port, {
			method: 'POST',
			path: ROUTES.shopRedact,
			headers: {
				[SHOPIFY_HEADERS.webhookHmac]: sign(body),
				[SHOPIFY_HEADERS.shopDomain]: SHOP,
				[SHOPIFY_HEADERS.topic]: 'shop/redact',
			},
			body,
		});

		assert.equal(response.status, 500, 'a failed delete must be retried, so it cannot be answered 2xx');
		assert.equal(response.body, '', 'what went wrong is not described to an unauthenticated caller');
		assert.deepEqual(harnessed.receiverLog, ['shopRedact:' + SHOP + ':shop/redact'], 'the receiver did run');
	});
});
