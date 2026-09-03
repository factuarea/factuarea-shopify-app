import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';

import { ROUTES, SHOPIFY_HEADERS, STATUS } from '../src/contract/constants.js';
import type { StoreSession } from '../src/contract/types.js';
import { FileSessionStore, SESSION_FILE_SUFFIX } from '../src/sessions/sessionStore.js';
import { createAppUninstalledReceiver } from '../src/webhooks/appUninstalled.js';
import { guardComplianceWebhook } from '../src/webhooks/complianceGuard.js';

/**
 * Phase 11: the uninstall notice deletes that store's session, and an
 * unauthorised one deletes nothing.
 *
 *
 * ## Everything here goes through the REAL guard
 *
 * The receiver is a pure handler: it never sees a request, and it verifies
 * nothing. So testing it alone would assert the easy half — "delete was called"
 * — and leave the half that matters unmeasured, because the property phase 11
 * owns is not "the handler deletes" but "NOTHING IS DELETED when the signature
 * does not hold". That property belongs to the PAIR, so every request in this
 * file is delivered through `guardComplianceWebhook` (phase 10), against a real
 * `IncomingMessage`-shaped stream, with signatures computed independently by
 * `node:crypto`.
 *
 * Phase 10 asserts the guard's 401 over the three compliance routes. This file
 * asserts the fourth route — which is not a compliance topic and is therefore in
 * neither of the other suites — and asserts it in the direction that costs
 * something: the bytes of the session file are compared before and after a
 * rejected delivery. "It answered 401" is not what has to be proved; "it did
 * nothing" is.
 *
 *
 * ## Nothing here is mocked
 *
 * The store is a real `FileSessionStore` over a real directory under the system
 * temporary directory, created per test and removed afterwards. A doubled store
 * would let a receiver that deletes the wrong record, or deletes on a rejected
 * notice, pass while the files on disk said otherwise — and the files are the
 * guarantee.
 */

/**
 * Ceiling for every test that waits on the guard.
 *
 * Same reasoning as the stream tests of phase 3, and it applies for the same
 * reason: these deliveries consume a stream, and a reader that never settles
 * would hang the suite rather than fail it. A hung job reads as broken
 * infrastructure and gets retried; a red one gets fixed.
 */
const IO_TEST_TIMEOUT_MS = 5_000;

/** The Shopify application secret, invented for this file and used nowhere else. */
const SECRET = 'shpss_invented_for_tests_uninstall_secret';

const SHOP_A = 'alpha-store.myshopify.com';
const SHOP_B = 'beta-store.myshopify.com';

/** Shaped like a stored ciphertext from `src/sessions/encryption.ts`. Never decrypted here. */
const ENCRYPTED_TOKEN = 'v1.Zm9vYmFyYmF6cXV4.dGFndGFndGFndGFndGFndGFn.Y2lwaGVydGV4dA';

interface Fixture {
	readonly directory: string;
	readonly store: FileSessionStore;
	readonly cleanup: () => void;
}

function fixture(): Fixture {
	const directory = mkdtempSync(join(tmpdir(), 'factuarea-shopify-uninstall-'));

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

/**
 * The bytes Shopify sends for an uninstall notice, with the identifiers
 * replaced.
 *
 * It is a SHOP payload, so the store's permanent domain is in
 * `myshopify_domain` and there is no `shop_domain` field — which is exactly why
 * this route is attributed through the `X-Shopify-Shop-Domain` header. Writing
 * the fixture the other way round would make every test here pass through a code
 * path this topic never takes.
 */
function uninstallBody(shopDomain: string): Buffer {
	return Buffer.from(
		JSON.stringify({
			id: 548380009,
			name: 'Alpha Store',
			domain: 'shop.example',
			myshopify_domain: shopDomain,
			plan_name: 'basic',
		}),
		'utf8',
	);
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
		url: ROUTES.appUninstalled,
		headers,
	}) as unknown as IncomingMessage;
}

/** The headers of an uninstall delivery. A `null` signature means the header is absent. */
function uninstallHeaders(shopDomain: string | undefined, signature: string | null): IncomingHttpHeaders {
	const headers: IncomingHttpHeaders = {
		'content-type': 'application/json',
		[SHOPIFY_HEADERS.topic]: 'app/uninstalled',
		[SHOPIFY_HEADERS.webhookId]: 'b54557e4-7b0e-4f0f-b1f1-9c2a1d7c2f10',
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

/** The stored bytes of one store, or `null` when there is no record. */
function storedBytes(directory: string, shopDomain: string): Buffer | null {
	const path = join(directory, `${shopDomain}${SESSION_FILE_SUFFIX}`);

	return existsSync(path) ? readFileSync(path) : null;
}

function fileNames(directory: string): readonly string[] {
	return readdirSync(directory).sort();
}

test('a signed notice deletes that store session and answers success', { timeout: IO_TEST_TIMEOUT_MS }, async () => {
	const { directory, store, cleanup } = fixture();

	try {
		await store.put(sessionFor(SHOP_A));
		assert.notEqual(await store.get(SHOP_A), null, 'the fixture did not seed a session');

		const rawBody = uninstallBody(SHOP_A);
		const response = await guardComplianceWebhook(
			incoming(rawBody, uninstallHeaders(SHOP_A, sign(rawBody))),
			SECRET,
			createAppUninstalledReceiver(store),
		);

		assert.equal(response.status, STATUS.webhookAccepted);
		assert.equal(response.body, '');
		assert.equal(await store.get(SHOP_A), null, 'the session survived the uninstall notice');
		assert.equal(storedBytes(directory, SHOP_A), null, 'the record is still on disk');
	} finally {
		cleanup();
	}
});

test(
	'an invalid signature answers 401 and leaves the store byte for byte as it was',
	{ timeout: IO_TEST_TIMEOUT_MS },
	async () => {
		const { directory, store, cleanup } = fixture();

		try {
			await store.put(sessionFor(SHOP_A));

			const before = storedBytes(directory, SHOP_A);
			assert.ok(before !== null, 'the fixture did not seed a session');
			const namesBefore = fileNames(directory);

			const rawBody = uninstallBody(SHOP_A);

			// A well-formed digest of the SAME body under ANOTHER secret. Junk in the
			// header would also produce a 401, but it would do so without ever
			// reaching the comparison, so it would not prove the comparison rejects.
			const forged = sign(rawBody, `${SECRET}-rotated`);
			assert.notEqual(forged, sign(rawBody), 'the forged signature happens to equal the real one');

			const response = await guardComplianceWebhook(
				incoming(rawBody, uninstallHeaders(SHOP_A, forged)),
				SECRET,
				createAppUninstalledReceiver(store),
			);

			assert.equal(response.status, STATUS.complianceWebhookRejected);
			assert.equal(response.status, 401, 'the rejection code the App Store review measures is exactly 401');
			assert.equal(response.body, '');

			const after = storedBytes(directory, SHOP_A);
			assert.ok(after !== null, 'the session was deleted by a notice that was never authorised');
			assert.ok(after.equals(before), 'the stored record changed under a rejected notice');
			assert.deepEqual(fileNames(directory), namesBefore, 'the session directory changed under a rejected notice');
			assert.notEqual(await store.get(SHOP_A), null, 'the session is no longer readable');
		} finally {
			cleanup();
		}
	},
);

test('a notice with no signature header answers 401 and deletes nothing', { timeout: IO_TEST_TIMEOUT_MS }, async () => {
	const { directory, store, cleanup } = fixture();

	try {
		await store.put(sessionFor(SHOP_A));
		const before = storedBytes(directory, SHOP_A);
		assert.ok(before !== null, 'the fixture did not seed a session');

		const rawBody = uninstallBody(SHOP_A);
		const response = await guardComplianceWebhook(
			incoming(rawBody, uninstallHeaders(SHOP_A, null)),
			SECRET,
			createAppUninstalledReceiver(store),
		);

		assert.equal(response.status, STATUS.complianceWebhookRejected);
		assert.equal(response.body, '');

		const after = storedBytes(directory, SHOP_A);
		assert.ok(after !== null && after.equals(before), 'an unsigned notice deleted a session');
	} finally {
		cleanup();
	}
});

test('the same notice delivered twice succeeds both times', { timeout: IO_TEST_TIMEOUT_MS }, async () => {
	const { store, cleanup } = fixture();

	try {
		await store.put(sessionFor(SHOP_A));

		const receiver = createAppUninstalledReceiver(store);
		const rawBody = uninstallBody(SHOP_A);
		const signature = sign(rawBody);

		const first = await guardComplianceWebhook(
			incoming(rawBody, uninstallHeaders(SHOP_A, signature)),
			SECRET,
			receiver,
		);
		// The same bytes and the same signature: Shopify retries a delivery
		// verbatim, so the retry is byte-identical to the first attempt.
		const second = await guardComplianceWebhook(
			incoming(rawBody, uninstallHeaders(SHOP_A, signature)),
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

test('a store this app never stored answers success', { timeout: IO_TEST_TIMEOUT_MS }, async () => {
	const { directory, store, cleanup } = fixture();

	try {
		const rawBody = uninstallBody(SHOP_B);
		const response = await guardComplianceWebhook(
			incoming(rawBody, uninstallHeaders(SHOP_B, sign(rawBody))),
			SECRET,
			createAppUninstalledReceiver(store),
		);

		assert.equal(response.status, STATUS.webhookAccepted);
		assert.equal(await store.get(SHOP_B), null);
		assert.equal(storedBytes(directory, SHOP_B), null, 'a deletion created something');
	} finally {
		cleanup();
	}
});

test('only the notifying store is deleted', { timeout: IO_TEST_TIMEOUT_MS }, async () => {
	const { store, cleanup } = fixture();

	try {
		await store.put(sessionFor(SHOP_A));
		await store.put(sessionFor(SHOP_B));

		const rawBody = uninstallBody(SHOP_A);
		await guardComplianceWebhook(
			incoming(rawBody, uninstallHeaders(SHOP_A, sign(rawBody))),
			SECRET,
			createAppUninstalledReceiver(store),
		);

		assert.equal(await store.get(SHOP_A), null, 'the notifying store still has a session');
		assert.notEqual(await store.get(SHOP_B), null, 'a store that did not uninstall lost its session');
	} finally {
		cleanup();
	}
});

test('a shop domain that only needs normalising still reaches the right store', { timeout: IO_TEST_TIMEOUT_MS }, async () => {
	const { store, cleanup } = fixture();

	try {
		await store.put(sessionFor(SHOP_A));

		const rawBody = uninstallBody(SHOP_A);
		const response = await guardComplianceWebhook(
			incoming(rawBody, uninstallHeaders(`  HTTPS://${SHOP_A.toUpperCase()}/  `, sign(rawBody))),
			SECRET,
			createAppUninstalledReceiver(store),
		);

		assert.equal(response.status, STATUS.webhookAccepted);
		assert.equal(await store.get(SHOP_A), null, 'the domain was not normalised before the delete');
	} finally {
		cleanup();
	}
});

test(
	'a signed notice naming no usable store answers success and deletes nothing',
	{ timeout: IO_TEST_TIMEOUT_MS },
	async () => {
		const { directory, store, cleanup } = fixture();

		try {
			await store.put(sessionFor(SHOP_A));
			const namesBefore = fileNames(directory);

			// A 4xx here would be the intuitive answer and the wrong one: the notice
			// is authentic, so refusing it only makes Shopify redeliver the same
			// unusable value until it disables the subscription.
			const unusable: readonly (readonly [string | undefined, string])[] = [
				[undefined, JSON.stringify({ id: 1 })],
				['not-a-shopify-domain.example', JSON.stringify({ myshopify_domain: 'also-not-one.example' })],
				['../../etc/passwd', JSON.stringify({ id: 2 })],
				[`${SHOP_A}:8443`, JSON.stringify({ id: 3 })],
				['evil.myshopify.com.attacker.net', JSON.stringify({ id: 4 })],
				[undefined, 'not json at all'],
			];

			for (const [shopDomain, body] of unusable) {
				const rawBody = Buffer.from(body, 'utf8');
				const response = await guardComplianceWebhook(
					incoming(rawBody, uninstallHeaders(shopDomain, sign(rawBody))),
					SECRET,
					createAppUninstalledReceiver(store),
				);

				assert.equal(
					response.status,
					STATUS.webhookAccepted,
					`a signed notice must never be refused: ${String(shopDomain)} / ${body}`,
				);
				assert.equal(response.body, '');
			}

			assert.deepEqual(fileNames(directory), namesBefore, 'an unattributable notice changed the store');
			assert.notEqual(await store.get(SHOP_A), null);
		} finally {
			cleanup();
		}
	},
);

test('a body larger than the reader accepts answers 401 and deletes nothing', { timeout: IO_TEST_TIMEOUT_MS }, async () => {
	const { directory, store, cleanup } = fixture();

	try {
		await store.put(sessionFor(SHOP_A));
		const before = storedBytes(directory, SHOP_A);
		assert.ok(before !== null, 'the fixture did not seed a session');

		// Signed with the real secret, so the only thing that can refuse it is the
		// reader's limit — and an unreadable body is a 401, never a 500.
		const rawBody = Buffer.alloc(2 * 1_048_576, 0x61);
		const response = await guardComplianceWebhook(
			incoming(rawBody, uninstallHeaders(SHOP_A, sign(rawBody))),
			SECRET,
			createAppUninstalledReceiver(store),
		);

		assert.equal(response.status, STATUS.complianceWebhookRejected);

		const after = storedBytes(directory, SHOP_A);
		assert.ok(after !== null && after.equals(before), 'an unreadable notice deleted a session');
	} finally {
		cleanup();
	}
});
