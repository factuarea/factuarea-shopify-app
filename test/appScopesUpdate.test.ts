import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { REQUESTED_SCOPES, ROUTES, SHOPIFY_HEADERS, STATUS } from '../src/contract/constants.js';
import type { StoreSession, WebhookReceiverResponse } from '../src/contract/types.js';
import { coverageOf } from '../src/security/grantCoverage.js';
import { FileSessionStore, SESSION_FILE_SUFFIX } from '../src/sessions/sessionStore.js';
import { createAppScopesUpdateReceiver } from '../src/webhooks/appScopesUpdate.js';
import { guardComplianceWebhook } from '../src/webhooks/complianceGuard.js';

/**
 * The `app/scopes_update` receiver: a grant that stopped covering what the app
 * declares costs that store its session, and everything else costs nothing.
 *
 *
 * ## The two directions, and why the second one is the expensive half
 *
 * A short grant must delete, and that is the easy half. What this file spends its
 * length on is the other direction: a notice that WIDENS a grant, a notice whose
 * body cannot be read, and a notice that never authenticated must all leave the
 * session directory byte for byte as it was. A receiver that deleted on any of
 * those would log merchants out of an app they were using — on the very delivery
 * that says they granted MORE — and it would do so while answering 200 and
 * looking healthy (`design.md` D6).
 *
 * So the assertion on the quiet paths is not "it answered success": it is a
 * snapshot of every file in the directory, taken before and compared after.
 *
 *
 * ## Everything goes through the REAL guard, and nothing is doubled
 *
 * The receiver is a pure handler that verifies nothing — the shared guard does,
 * for all five signed routes — so every delivery here is made through
 * `guardComplianceWebhook` against a real `IncomingMessage`-shaped stream, with
 * signatures computed independently by `node:crypto`. The store is a real
 * `FileSessionStore` over a real temporary directory, because "nothing was
 * deleted" is a statement about files and a doubled store would happily agree
 * with a receiver that deleted the wrong record.
 *
 * The bodies come from `test/fixtures/scopes-update/`, as bytes, for the same
 * reason the compliance fixtures do: the signature covers BYTES, and a body
 * re-serialised from a parsed object is not the body that was signed.
 *
 *
 * ## The store is NOT in the body, and that is why the fixtures do not carry it
 *
 * A scope-change payload is `id`, `shop_id`, `previous`, `current` and
 * `updated_at`. There is no `shop_domain` field, and `shop_id` is a number rather
 * than a domain — so this route is attributed through the guard's
 * `X-Shopify-Shop-Domain` fallback, exactly like the uninstall notice. Writing a
 * `shop_domain` into the fixtures would make every test here pass through a code
 * path this topic never takes.
 */

/**
 * Ceiling for every test, because every one of them waits on the raw-body reader
 * to settle. A reader that never resolves would hang the suite instead of failing
 * it, and a hung job reads as broken infrastructure and gets retried while a red
 * one gets fixed. Same value and same reason as the uninstall suite.
 */
const IO_TEST_TIMEOUT_MS = 5_000;

/** The Shopify application secret, invented for this file and used nowhere else. */
const SECRET = 'shpss_invented_for_tests_scopes_update_secret';

const SHOP_A = 'alpha-store.myshopify.com';
const SHOP_B = 'beta-store.myshopify.com';

/** Shaped like a stored ciphertext from `src/sessions/encryption.ts`. Never decrypted here. */
const ENCRYPTED_TOKEN = 'v1.Zm9vYmFyYmF6cXV4.dGFndGFndGFndGFndGFndGFn.Y2lwaGVydGV4dA';

/**
 * The fixtures live next to this file and the build copies every non-`.ts` file
 * of `test/` into `dist/test/`, so this specifier resolves the same before and
 * after compilation. Read with `node:fs` rather than imported: an import would
 * hand back a parsed object, and the bytes are what gets signed.
 */
const FIXTURE_DIR = fileURLToPath(new URL('./fixtures/scopes-update/', import.meta.url));

interface Fixture {
	readonly directory: string;
	readonly store: FileSessionStore;
	readonly cleanup: () => void;
}

function fixture(): Fixture {
	const directory = mkdtempSync(join(tmpdir(), 'factuarea-shopify-scopes-'));

	return {
		directory,
		store: new FileSessionStore(directory),
		cleanup: (): void => {
			rmSync(directory, { recursive: true, force: true });
		},
	};
}

function sessionFor(shopDomain: string): StoreSession {
	return {
		shopDomain,
		encryptedAccessToken: ENCRYPTED_TOKEN,
		installedAt: '2026-08-01T09:15:00.000Z',
		lastAccessedAt: '2026-09-01T18:42:00.000Z',
	};
}

/** The bytes of a fixture, exactly as they sit on disk. */
function fixtureBytes(name: string): Buffer {
	return readFileSync(join(FIXTURE_DIR, name));
}

/** The `current` value a fixture declares, for the sanity checks only. */
function declaredCurrent(name: string): unknown {
	const parsed: unknown = JSON.parse(fixtureBytes(name).toString('utf8'));

	return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
		? (parsed as Record<string, unknown>)['current']
		: undefined;
}

/** A body assembled here rather than read from disk, for the shapes no fixture file holds. */
function bodyOf(payload: unknown): Buffer {
	return Buffer.from(JSON.stringify(payload), 'utf8');
}

/** The base64 HMAC-SHA256 Shopify puts on a notice, computed independently of the code under test. */
function sign(rawBody: Buffer, secret: string = SECRET): string {
	return createHmac('sha256', secret).update(rawBody).digest('base64');
}

/**
 * A request shaped like the one Node hands a server: header bag plus a byte
 * stream that has not been read by anything.
 */
function incoming(rawBody: Buffer, headers: IncomingHttpHeaders): IncomingMessage {
	const stream = new Readable({ read(): void {} });
	stream.push(rawBody);
	stream.push(null);

	return Object.assign(stream, {
		method: 'POST',
		url: ROUTES.appScopesUpdate,
		headers,
	}) as unknown as IncomingMessage;
}

/** The headers of a scope-change delivery. A `null` signature means the header is absent. */
function scopesUpdateHeaders(shopDomain: string | undefined, signature: string | null): IncomingHttpHeaders {
	const headers: IncomingHttpHeaders = {
		'content-type': 'application/json',
		[SHOPIFY_HEADERS.topic]: 'app/scopes_update',
		[SHOPIFY_HEADERS.webhookId]: 'd1c4f0a2-58b7-4a1e-9f33-6b0e2c7a4d81',
		[SHOPIFY_HEADERS.apiVersion]: '2026-01',
	};

	if (shopDomain !== undefined) {
		headers[SHOPIFY_HEADERS.shopDomain] = shopDomain;
	}

	if (signature !== null) {
		headers[SHOPIFY_HEADERS.webhookHmac] = signature;
	}

	return headers;
}

/** Delivers one signed notice through the real guard into a fresh receiver. */
async function deliver(
	store: FileSessionStore,
	rawBody: Buffer,
	shopDomain: string | undefined = SHOP_A,
	signature: string | null = null,
): Promise<WebhookReceiverResponse> {
	return guardComplianceWebhook(
		incoming(rawBody, scopesUpdateHeaders(shopDomain, signature ?? sign(rawBody))),
		SECRET,
		createAppScopesUpdateReceiver(store),
	);
}

/** The stored bytes of one store, or `null` when there is no record. */
function storedBytes(directory: string, shopDomain: string): Buffer | null {
	const path = join(directory, `${shopDomain}${SESSION_FILE_SUFFIX}`);

	return existsSync(path) ? readFileSync(path) : null;
}

/**
 * Every file in the session directory, name and contents.
 *
 * The contents and not just the names, because "nothing happened" has to exclude
 * a record that was rewritten with the same name — a `put` on the way past would
 * refresh `lastAccessedAt` and leave the listing identical.
 */
function directorySnapshot(directory: string): readonly string[] {
	return readdirSync(directory)
		.sort()
		.map((name) => `${name}=${readFileSync(join(directory, name)).toString('hex')}`);
}

test(
	'a notice whose current grant covers the declared set leaves the session alone',
	{ timeout: IO_TEST_TIMEOUT_MS },
	async () => {
		const { directory, store, cleanup } = fixture();

		try {
			const rawBody = fixtureBytes('covering-grant.json');
			const current = declaredCurrent('covering-grant.json');

			assert.ok(Array.isArray(current), 'the covering fixture must declare current as a JSON array');
			assert.equal(
				coverageOf(current as readonly string[]).covered,
				true,
				'the covering fixture no longer covers the declared set — widen the fixture, not the expectation',
			);

			await store.put(sessionFor(SHOP_A));
			const before = directorySnapshot(directory);

			const response = await deliver(store, rawBody);

			assert.equal(response.status, STATUS.webhookAccepted);
			assert.equal(response.body, '');
			assert.notEqual(await store.get(SHOP_A), null, 'widening a grant cost the merchant their session');
			assert.deepEqual(directorySnapshot(directory), before, 'a notice with nothing to do changed the store');
		} finally {
			cleanup();
		}
	},
);

test(
	'a notice whose current grant falls short deletes that store session',
	{ timeout: IO_TEST_TIMEOUT_MS },
	async () => {
		const { directory, store, cleanup } = fixture();

		try {
			const rawBody = fixtureBytes('short-grant.json');
			const current = declaredCurrent('short-grant.json');

			assert.ok(Array.isArray(current), 'the short fixture must declare current as a JSON array');
			assert.equal(
				coverageOf(current as readonly string[]).covered,
				false,
				'the short fixture now covers the declared set, so it proves nothing',
			);

			await store.put(sessionFor(SHOP_A));
			assert.notEqual(await store.get(SHOP_A), null, 'the fixture did not seed a session');

			const response = await deliver(store, rawBody);

			assert.equal(response.status, STATUS.webhookAccepted);
			assert.equal(response.body, '');
			assert.equal(await store.get(SHOP_A), null, 'the session survived a grant that no longer covers');
			assert.equal(storedBytes(directory, SHOP_A), null, 'the record is still on disk');
		} finally {
			cleanup();
		}
	},
);

test(
	'a notice that carries write_orders and no read_orders still covers the declared set',
	{ timeout: IO_TEST_TIMEOUT_MS },
	async () => {
		// Shopify's documentation says a write_* scope includes its read_* scope and
		// that the list may carry only the write one. A store that consented to all
		// seven must not lose its session on a notice shaped that way.
		const { directory, store, cleanup } = fixture();

		try {
			const current = REQUESTED_SCOPES.filter((scope) => scope !== 'read_orders');

			assert.ok(current.includes('write_orders'), 'the notice under test must carry the write half');

			await store.put(sessionFor(SHOP_A));
			const before = directorySnapshot(directory);

			const response = await deliver(store, bodyOf({ id: 1, shop_id: 2, previous: [], current }));

			assert.equal(response.status, STATUS.webhookAccepted);
			assert.notEqual(await store.get(SHOP_A), null, 'a complete grant cost the merchant their session');
			assert.deepEqual(directorySnapshot(directory), before, 'a notice with nothing to do changed the store');
		} finally {
			cleanup();
		}
	},
);

test('a body with no current field deletes nothing', { timeout: IO_TEST_TIMEOUT_MS }, async () => {
	const { directory, store, cleanup } = fixture();

	try {
		assert.equal(declaredCurrent('without-current.json'), undefined, 'the fixture grew a current field');

		await store.put(sessionFor(SHOP_A));
		const before = directorySnapshot(directory);

		const response = await deliver(store, fixtureBytes('without-current.json'));

		assert.equal(response.status, STATUS.webhookAccepted);
		assert.deepEqual(directorySnapshot(directory), before, 'an unreadable notice changed the store');
	} finally {
		cleanup();
	}
});

test('a body that is not an object deletes nothing', { timeout: IO_TEST_TIMEOUT_MS }, async () => {
	const { directory, store, cleanup } = fixture();

	try {
		// The fixture is a bare JSON array of permission names: the shape somebody
		// reaches for when they read "the notice carries the grant" and take the
		// body itself for the grant. It is not what Shopify sends, so it is not
		// interpreted, and nothing is deleted on the strength of it.
		await store.put(sessionFor(SHOP_A));
		const before = directorySnapshot(directory);

		const response = await deliver(store, fixtureBytes('not-an-object.json'));

		assert.equal(response.status, STATUS.webhookAccepted);
		assert.deepEqual(directorySnapshot(directory), before, 'a body that is not a notice changed the store');
	} finally {
		cleanup();
	}
});

test(
	'a current value that is not a list of names is not interpreted, and nothing is deleted',
	{ timeout: IO_TEST_TIMEOUT_MS },
	async () => {
		const { directory, store, cleanup } = fixture();

		try {
			await store.put(sessionFor(SHOP_A));
			const before = directorySnapshot(directory);

			// The first one is the trap this receiver exists to avoid: the token
			// exchange answers with a COMMA-SEPARATED string, and reading this notice
			// with that reader would turn every widening into "no name matched" and
			// delete the session of every store that granted MORE. A string is not the
			// documented shape here, so it is not interpreted at all — and the
			// assertion that proves it is that a string naming only the two read
			// permissions, which WOULD read as a short grant if it were split on
			// commas, deletes nothing.
			const uninterpretable: readonly Buffer[] = [
				bodyOf({ id: 1, shop_id: 2, current: 'read_orders,read_customers' }),
				bodyOf({ id: 1, shop_id: 2, current: ['read_orders', 7] }),
				bodyOf({ id: 1, shop_id: 2, current: null }),
				bodyOf({ id: 1, shop_id: 2, current: { read_orders: true } }),
				Buffer.from('not json at all', 'utf8'),
				Buffer.alloc(0),
			];

			for (const rawBody of uninterpretable) {
				const response = await deliver(store, rawBody);

				assert.equal(
					response.status,
					STATUS.webhookAccepted,
					`an unreadable body must answer success: ${rawBody.toString('utf8')}`,
				);
				assert.equal(response.body, '');
			}

			assert.deepEqual(directorySnapshot(directory), before, 'an uninterpretable body changed the store');
			assert.notEqual(await store.get(SHOP_A), null, 'an uninterpretable body deleted a session');
		} finally {
			cleanup();
		}
	},
);

test('a grant wider than the declared set costs nobody their session', { timeout: IO_TEST_TIMEOUT_MS }, async () => {
	const { directory, store, cleanup } = fixture();

	try {
		await store.put(sessionFor(SHOP_A));
		const before = directorySnapshot(directory);

		const rawBody = bodyOf({
			id: 1088327170,
			shop_id: 548380009,
			previous: [...REQUESTED_SCOPES],
			current: [...REQUESTED_SCOPES, 'read_products'],
			updated_at: '2026-09-19T12:30:00-04:00',
		});

		const response = await deliver(store, rawBody);

		assert.equal(response.status, STATUS.webhookAccepted);
		assert.deepEqual(directorySnapshot(directory), before, 'a wider grant changed the store');
	} finally {
		cleanup();
	}
});

test('the same short-grant notice delivered twice succeeds both times', { timeout: IO_TEST_TIMEOUT_MS }, async () => {
	const { store, cleanup } = fixture();

	try {
		await store.put(sessionFor(SHOP_A));

		const receiver = createAppScopesUpdateReceiver(store);
		const rawBody = fixtureBytes('short-grant.json');
		const signature = sign(rawBody);

		// The same bytes and the same signature: Shopify retries a delivery verbatim
		// whenever it does not get a 2xx, so the retry is byte-identical.
		const first = await guardComplianceWebhook(
			incoming(rawBody, scopesUpdateHeaders(SHOP_A, signature)),
			SECRET,
			receiver,
		);
		const second = await guardComplianceWebhook(
			incoming(rawBody, scopesUpdateHeaders(SHOP_A, signature)),
			SECRET,
			receiver,
		);

		assert.equal(first.status, STATUS.webhookAccepted);
		assert.equal(second.status, STATUS.webhookAccepted, 'the retry failed on a record that was already gone');
		assert.equal(second.body, '');
		assert.equal(await store.get(SHOP_A), null);
	} finally {
		cleanup();
	}
});

test(
	'only the notifying store is deleted, and it is named by the delivery rather than by the body',
	{ timeout: IO_TEST_TIMEOUT_MS },
	async () => {
		const { store, cleanup } = fixture();

		try {
			await store.put(sessionFor(SHOP_A));
			await store.put(sessionFor(SHOP_B));

			// The payload's only store reference is the numeric `shop_id`, which is not
			// a domain and is never treated as one: the guard attributes this topic
			// through the `X-Shopify-Shop-Domain` header, as it does the uninstall
			// notice.
			await deliver(store, fixtureBytes('short-grant.json'), SHOP_A);

			assert.equal(await store.get(SHOP_A), null, 'the notifying store still has a session');
			assert.notEqual(await store.get(SHOP_B), null, 'a store that changed nothing lost its session');
		} finally {
			cleanup();
		}
	},
);

test(
	'the receiver verifies no signature of its own: the shared guard is what rejects',
	{ timeout: IO_TEST_TIMEOUT_MS },
	async () => {
		const { directory, store, cleanup } = fixture();

		try {
			// A receiver that checked signatures would need the application secret, and
			// this one is built from the session store and nothing else. The frozen
			// signature in `src/contract/constants.ts` section 2 says exactly that.
			assert.equal(
				createAppScopesUpdateReceiver.length,
				1,
				'the receiver took something besides the session store, which is where a second signature check would enter',
			);

			await store.put(sessionFor(SHOP_A));

			// Called DIRECTLY, with no request, no headers and therefore no signature
			// anywhere in sight. It still acts, which is what "it verifies nothing"
			// means: there is no material here it could have verified.
			const direct = await createAppScopesUpdateReceiver(store)({
				shopDomain: SHOP_A,
				topic: 'app/scopes_update',
				rawBody: fixtureBytes('short-grant.json'),
			});

			assert.equal(direct.status, STATUS.webhookAccepted);
			assert.equal(await store.get(SHOP_A), null, 'the receiver refused to act without a signature it never sees');

			// And the other half of the same rule: the rejection belongs to the guard,
			// which never calls this receiver at all. A well-formed digest of the same
			// body under another secret, so the comparison is what refuses it rather
			// than the header being unparseable.
			await store.put(sessionFor(SHOP_B));
			const before = directorySnapshot(directory);
			const rawBody = fixtureBytes('short-grant.json');
			const forged = sign(rawBody, `${SECRET}-rotated`);

			assert.notEqual(forged, sign(rawBody), 'the forged signature happens to equal the real one');

			const rejected = await deliver(store, rawBody, SHOP_B, forged);

			assert.equal(rejected.status, STATUS.complianceWebhookRejected);
			assert.equal(rejected.status, 401, 'the rejection code for a signed route is exactly 401');
			assert.equal(rejected.body, '');
			assert.deepEqual(directorySnapshot(directory), before, 'a notice that never authenticated deleted something');
		} finally {
			cleanup();
		}
	},
);

test(
	'the receiver writes nothing durable besides the deletion, and records no part of the notice',
	{ timeout: IO_TEST_TIMEOUT_MS },
	async () => {
		const { directory, store, cleanup } = fixture();

		const console_ = console;
		const methods = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const;
		const originals = new Map<(typeof methods)[number], unknown>();
		const written: string[] = [];

		for (const method of methods) {
			originals.set(method, console_[method]);
			console_[method] = (...args: readonly unknown[]): void => {
				written.push(args.map((value) => String(value)).join(' '));
			};
		}

		try {
			await store.put(sessionFor(SHOP_A));
			await store.put(sessionFor(SHOP_B));
			const seeded = directorySnapshot(directory);

			// The covering grant, the short grant and an unreadable body: the three
			// paths through the receiver, so no branch gets to be the one that logs.
			await deliver(store, fixtureBytes('covering-grant.json'), SHOP_A);
			await deliver(store, fixtureBytes('not-an-object.json'), SHOP_A);
			await deliver(store, fixtureBytes('short-grant.json'), SHOP_B);

			assert.deepEqual(
				written,
				[],
				'the receiver wrote to the activity log, which is durable and is where a grant or a credential leaks',
			);

			// The only durable effect is the one deletion: SHOP_A is untouched, byte
			// for byte, and SHOP_B is gone rather than rewritten.
			assert.deepEqual(
				directorySnapshot(directory),
				seeded.filter((entry) => !entry.startsWith(`${SHOP_B}${SESSION_FILE_SUFFIX}=`)),
				'the receiver changed something other than the one session it had to delete',
			);
		} finally {
			for (const method of methods) {
				console_[method] = originals.get(method) as typeof console_.log;
			}
			cleanup();
		}
	},
);
