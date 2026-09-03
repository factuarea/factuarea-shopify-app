import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { SHOPIFY_HEADERS, STATUS } from '../src/contract/constants.js';
import type { StoreSession, WebhookReceiverResponse } from '../src/contract/types.js';
import { encryptToken } from '../src/sessions/encryption.js';
import { FileSessionStore } from '../src/sessions/sessionStore.js';
import type { WebhookHandler, WebhookNotice } from '../src/webhooks/complianceGuard.js';
import { guardComplianceWebhook } from '../src/webhooks/complianceGuard.js';
import { handleCustomersDataRequest } from '../src/webhooks/customersDataRequest.js';
import { handleCustomersRedact } from '../src/webhooks/customersRedact.js';
import { createShopRedactReceiver } from '../src/webhooks/shopRedact.js';

/**
 * Phase 10: the webhook guard and the three mandatory compliance receivers.
 *
 * The two directions of every receiver, because the App Store review measures
 * both: a deliberately wrong signature must produce EXACTLY 401 and no effect,
 * and a valid one must produce a 2xx and the effect. A suite that only proved
 * the happy path would pass while the app answered 403 to the one probe the
 * reviewer actually runs.
 *
 * The signatures come from `test/fixtures/compliance/signatures.json` and were
 * computed once, outside this repository, with `node:crypto` over the exact
 * bytes of each fixture file. This file NEVER recomputes them: a vector
 * produced by the code under test proves only that the code agrees with itself,
 * and it would go on agreeing after somebody swapped base64 for hex or signed
 * the re-serialised body instead of the received bytes.
 *
 * Nothing here is mocked below the guard. The store is a real directory under
 * the system temporary directory, and the request is a real readable stream, so
 * "no effect" is asserted against files on disk rather than against a double
 * that was never asked to write.
 */

/**
 * Ceiling for every test, because every one of them waits on the raw-body
 * reader to settle.
 *
 * A reader that never resolves would otherwise hang the suite forever instead of
 * failing it, and a hung job reads as broken infrastructure and gets retried
 * while a red one gets fixed. Same reason and same value as phase 3.
 */
const TEST_TIMEOUT_MS = 5_000;

/** The store every fixture names, spelled as the fixtures spell it. */
const FIXTURE_SHOP = 'fixture-store.myshopify.com';

/** A session encryption key of the declared shape, invented for this file. */
const KEY = '7c2e4a9018b3d5f6072e4a9c1b8d3f50e6a2c4b80d7f1e93a5c6b2d408f1e3a9';

/** Shaped like a real Shopify offline access token. Never a real one. */
const TOKEN = 'shpat_invented_for_tests_compliance_token';

interface SignatureCase {
	readonly fixture: string;
	readonly valid: string;
	readonly tampered: string;
}

interface SignatureFile {
	readonly secret: string;
	readonly cases: readonly SignatureCase[];
}

/**
 * The fixtures live next to this file and the build copies every non-`.ts` file
 * of `test/` into `dist/test/`, so this specifier resolves the same before and
 * after compilation. Read with `node:fs` rather than imported, because the
 * signature covers BYTES: an import would hand back a parsed object, and
 * re-serialising it is exactly the mistake the scheme punishes.
 */
const FIXTURE_DIR = fileURLToPath(new URL('./fixtures/compliance/', import.meta.url));

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

function loadSignatures(): SignatureFile {
	const parsed: unknown = JSON.parse(readFileSync(join(FIXTURE_DIR, 'signatures.json'), 'utf8'));

	assert.ok(isRecord(parsed), 'signatures.json must hold an object');
	assert.equal(typeof parsed['secret'], 'string', 'signatures.json must declare the secret it was signed with');
	assert.ok(Array.isArray(parsed['cases']), 'signatures.json must declare its cases');

	return parsed as unknown as SignatureFile;
}

const SIGNATURES = loadSignatures();
const SECRET = SIGNATURES.secret;

/** The bytes of a fixture, exactly as they sit on disk. */
function fixtureBytes(name: string): Buffer {
	return readFileSync(join(FIXTURE_DIR, name));
}

function signatureCase(fixture: string): SignatureCase {
	const found = SIGNATURES.cases.find((entry) => entry.fixture === fixture);

	assert.ok(found, `signatures.json declares no case for ${fixture}`);

	return found;
}

/**
 * An incoming request carrying the given bytes and headers.
 *
 * A real `Readable`, pushed and ended, so the guard exercises the raw-body
 * reader for real rather than being handed a buffer.
 */
function incoming(body: Buffer, headers: IncomingHttpHeaders): IncomingMessage {
	const stream = new Readable({ read(): void {} });
	stream.push(body);
	stream.push(null);

	const request = stream as unknown as IncomingMessage;
	Object.defineProperty(request, 'headers', { value: headers, writable: true });

	return request;
}

/** The headers Shopify sends with a compliance notice. */
function headersFor(topic: string, signature: string | undefined): IncomingHttpHeaders {
	const headers: IncomingHttpHeaders = {
		[SHOPIFY_HEADERS.shopDomain]: FIXTURE_SHOP,
		[SHOPIFY_HEADERS.topic]: topic,
		[SHOPIFY_HEADERS.webhookId]: 'b54557e4-bcc2-4ee0-9f0b-4c3e0d8f9a11',
		'content-type': 'application/json',
	};

	if (signature !== undefined) {
		headers[SHOPIFY_HEADERS.webhookHmac] = signature;
	}

	return headers;
}

/** A receiver that records whether it ran, wrapped around a real one. */
function spying(handler: WebhookHandler): { readonly handler: WebhookHandler; ran: () => boolean } {
	let calls = 0;

	return {
		handler: (notice: WebhookNotice) => {
			calls += 1;
			return handler(notice);
		},
		ran: () => calls > 0,
	};
}

interface Fixture {
	readonly directory: string;
	readonly store: FileSessionStore;
	readonly cleanup: () => void;
}

function storeFixture(): Fixture {
	const base = mkdtempSync(join(tmpdir(), 'factuarea-shopify-compliance-'));
	const directory = join(base, 'sessions');

	return {
		directory,
		store: new FileSessionStore(directory),
		cleanup: () => rmSync(base, { recursive: true, force: true }),
	};
}

function sessionFor(shopDomain: string): StoreSession {
	return {
		shopDomain,
		encryptedAccessToken: encryptToken(TOKEN, KEY),
		installedAt: '2026-08-01T09:00:00.000Z',
		lastAccessedAt: '2026-09-01T09:00:00.000Z',
	};
}

/**
 * Everything the store directory holds, as bytes.
 *
 * File names AND contents, hex-encoded, because "no effect" has to mean the
 * bytes did not move. Comparing a count of files, or a parsed record, would go
 * on passing after a rejected notice rewrote a timestamp in place.
 */
function snapshot(directory: string): string {
	if (!existsSync(directory)) {
		return '<no directory>';
	}

	return readdirSync(directory)
		.sort()
		.map((name) => `${name}=${readFileSync(join(directory, name)).toString('hex')}`)
		.join('\n');
}

/** Asserts the shape of the rejection, which is a contract and not an implementation detail. */
function assertRejection(response: WebhookReceiverResponse, context: string): void {
	assert.equal(
		response.status,
		401,
		`${context}: the App Store review probes this with a wrong signature and requires exactly 401 — ` +
			'not 403, not 422, not 400, not 500',
	);
	assert.equal(response.status, STATUS.complianceWebhookRejected, `${context}: the status must be the contract's`);
	assert.equal(response.body, '', `${context}: a rejected notice is told the status and nothing else`);
	assert.deepEqual(
		Object.keys(response.headers).sort(),
		['Content-Length'],
		`${context}: no header may vary with the reason, the store or whether either exists`,
	);
}

// --------------------------------------------------------------------------
// Both directions, receiver by receiver
// --------------------------------------------------------------------------

interface ReceiverCase {
	readonly name: string;
	readonly fixture: string;
	readonly topic: string;
	/** Built per test, because the shop/redact receiver owns a store. */
	readonly receiver: (store: FileSessionStore) => WebhookHandler;
}

const RECEIVERS: readonly ReceiverCase[] = [
	{
		name: 'customers/data_request',
		fixture: 'customers-data-request.json',
		topic: 'customers/data_request',
		receiver: () => handleCustomersDataRequest,
	},
	{
		name: 'customers/redact',
		fixture: 'customers-redact.json',
		topic: 'customers/redact',
		receiver: () => handleCustomersRedact,
	},
	{
		name: 'shop/redact',
		fixture: 'shop-redact.json',
		topic: 'shop/redact',
		receiver: (store) => createShopRedactReceiver(store),
	},
];

for (const receiver of RECEIVERS) {
	test(`${receiver.name}: an invalid signature is exactly 401 and the receiver never runs`, { timeout: TEST_TIMEOUT_MS }, async () => {
		const { directory, store, cleanup } = storeFixture();

		try {
			await store.put(sessionFor(FIXTURE_SHOP));

			const spy = spying(receiver.receiver(store));
			const request = incoming(fixtureBytes(receiver.fixture), headersFor(receiver.topic, signatureCase(receiver.fixture).tampered));

			const response = await guardComplianceWebhook(request, SECRET, spy.handler);

			assertRejection(response, receiver.name);
			assert.equal(spy.ran(), false, `${receiver.name}: the receiver ran on a notice that did not authenticate`);
			assert.notEqual(await store.get(FIXTURE_SHOP), null, `${receiver.name}: the session was touched by a rejected notice`);
			assert.ok(existsSync(directory));
		} finally {
			cleanup();
		}
	});

	test(`${receiver.name}: an absent signature header is exactly 401 and the receiver never runs`, { timeout: TEST_TIMEOUT_MS }, async () => {
		const { store, cleanup } = storeFixture();

		try {
			await store.put(sessionFor(FIXTURE_SHOP));

			const spy = spying(receiver.receiver(store));
			const request = incoming(fixtureBytes(receiver.fixture), headersFor(receiver.topic, undefined));

			const response = await guardComplianceWebhook(request, SECRET, spy.handler);

			assertRejection(response, receiver.name);
			assert.equal(spy.ran(), false, `${receiver.name}: the receiver ran on an unsigned notice`);
			assert.notEqual(await store.get(FIXTURE_SHOP), null, `${receiver.name}: the session was touched by an unsigned notice`);
		} finally {
			cleanup();
		}
	});

	test(`${receiver.name}: a valid signature answers 2xx and reaches the receiver with the store it names`, { timeout: TEST_TIMEOUT_MS }, async () => {
		const { store, cleanup } = storeFixture();

		try {
			await store.put(sessionFor(FIXTURE_SHOP));

			let seen: WebhookNotice | undefined;
			const inner = receiver.receiver(store);
			const handler: WebhookHandler = (notice) => {
				seen = notice;
				return inner(notice);
			};

			const bytes = fixtureBytes(receiver.fixture);
			const request = incoming(bytes, headersFor(receiver.topic, signatureCase(receiver.fixture).valid));

			const response = await guardComplianceWebhook(request, SECRET, handler);

			assert.ok(
				response.status >= 200 && response.status < 300,
				`${receiver.name}: a valid notice must succeed, got ${response.status}`,
			);
			assert.equal(response.status, STATUS.webhookAccepted);

			assert.ok(seen, `${receiver.name}: the receiver was never reached`);
			assert.equal(seen.shopDomain, FIXTURE_SHOP, `${receiver.name}: the receiver was handed the wrong store`);
			assert.equal(seen.topic, receiver.topic);
			assert.deepEqual(seen.rawBody, bytes, `${receiver.name}: the receiver must see the bytes that were signed`);
		} finally {
			cleanup();
		}
	});
}

// --------------------------------------------------------------------------
// The assertion that matters: a rejected notice changes nothing
// --------------------------------------------------------------------------

/**
 * "It answered 401" is not what has to be proved. "It did nothing" is.
 *
 * A guard that verified the signature AFTER calling the receiver would pass
 * every status-code test above and still delete a store's credential on an
 * unsigned request. So the store directory is captured byte for byte before the
 * request and compared after it, for every receiver and for both ways a
 * signature can fail.
 */
for (const receiver of RECEIVERS) {
	for (const [label, signature] of [
		['a tampered signature', signatureCase(receiver.fixture).tampered],
		['no signature at all', undefined],
	] as const) {
		test(`${receiver.name}: after a rejection with ${label} the store is byte-identical`, { timeout: TEST_TIMEOUT_MS }, async () => {
			const { directory, store, cleanup } = storeFixture();

			try {
				await store.put(sessionFor(FIXTURE_SHOP));
				await store.put(sessionFor('other-store.myshopify.com'));

				const before = snapshot(directory);
				assert.notEqual(before, '<no directory>', 'the fixture must have written something to compare');

				const request = incoming(fixtureBytes(receiver.fixture), headersFor(receiver.topic, signature));
				const response = await guardComplianceWebhook(request, SECRET, receiver.receiver(store));

				assertRejection(response, receiver.name);
				assert.equal(
					snapshot(directory),
					before,
					`${receiver.name}: a rejected notice changed the store. The status code is the cheap half of this ` +
						'contract; "no side effect" is the half the review is actually testing for.',
				);
			} finally {
				cleanup();
			}
		});
	}
}

// --------------------------------------------------------------------------
// Idempotence
// --------------------------------------------------------------------------

for (const receiver of RECEIVERS) {
	test(`${receiver.name}: the same notice delivered twice succeeds both times`, { timeout: TEST_TIMEOUT_MS }, async () => {
		const { store, cleanup } = storeFixture();

		try {
			await store.put(sessionFor(FIXTURE_SHOP));

			const handler = receiver.receiver(store);
			const signature = signatureCase(receiver.fixture).valid;

			const first = await guardComplianceWebhook(
				incoming(fixtureBytes(receiver.fixture), headersFor(receiver.topic, signature)),
				SECRET,
				handler,
			);
			const second = await guardComplianceWebhook(
				incoming(fixtureBytes(receiver.fixture), headersFor(receiver.topic, signature)),
				SECRET,
				handler,
			);

			assert.equal(first.status, STATUS.webhookAccepted);
			assert.equal(
				second.status,
				STATUS.webhookAccepted,
				`${receiver.name}: Shopify redelivers whenever it is unsure the first attempt landed, and a receiver ` +
					'that failed on "nothing left to do" would be retried until Shopify gave up on work it had already done',
			);
			assert.deepEqual(second, first, `${receiver.name}: the redelivery must answer the same thing`);
		} finally {
			cleanup();
		}
	});
}

// --------------------------------------------------------------------------
// What each receiver does with a valid notice
// --------------------------------------------------------------------------

test('customers/data_request declares that no buyer data is stored, and copies nothing from the notice', { timeout: TEST_TIMEOUT_MS }, async () => {
	const bytes = fixtureBytes('customers-data-request.json');
	const request = incoming(bytes, headersFor('customers/data_request', signatureCase('customers-data-request.json').valid));

	const response = await guardComplianceWebhook(request, SECRET, handleCustomersDataRequest);

	assert.equal(response.status, STATUS.webhookAccepted);

	const answer: unknown = JSON.parse(response.body);
	assert.ok(isRecord(answer));
	assert.deepEqual(answer['data_stored'], [], 'the answer must state the data held, and it is none');
	assert.equal(answer['controller'], 'Factuarea', 'the answer must point at who does hold the billing data');

	// Nothing of the buyer in the notice may appear in the answer. The whole
	// point of holding no buyer data is undone by echoing it back once.
	const notice: unknown = JSON.parse(bytes.toString('utf8'));
	assert.ok(isRecord(notice));
	const person = notice['customer'];
	assert.ok(isRecord(person), 'the fixture must carry the buyer block this receiver refuses to read');

	for (const value of Object.values(person)) {
		assert.ok(
			!response.body.includes(String(value)),
			`the answer echoed a field of the notice back: this app must not start holding buyer data by way of ` +
				'the very response that says it holds none',
		);
	}

	assert.equal(
		response.headers['Content-Length'],
		String(Buffer.byteLength(response.body, 'utf8')),
		'the declared length must match the body',
	);
});

test('customers/redact succeeds and touches nothing, because there is nothing of a buyer to touch', { timeout: TEST_TIMEOUT_MS }, async () => {
	const { directory, store, cleanup } = storeFixture();

	try {
		await store.put(sessionFor(FIXTURE_SHOP));
		const before = snapshot(directory);

		const request = incoming(
			fixtureBytes('customers-redact.json'),
			headersFor('customers/redact', signatureCase('customers-redact.json').valid),
		);

		const response = await guardComplianceWebhook(request, SECRET, handleCustomersRedact);

		assert.equal(response.status, STATUS.webhookAccepted);
		assert.equal(
			snapshot(directory),
			before,
			'a buyer redaction must not delete the store session: the merchant did not uninstall, and the store ' +
				'credential is not the buyer’s data',
		);
	} finally {
		cleanup();
	}
});

test('shop/redact deletes that store and only that store', { timeout: TEST_TIMEOUT_MS }, async () => {
	const { store, cleanup } = storeFixture();

	try {
		await store.put(sessionFor(FIXTURE_SHOP));
		await store.put(sessionFor('other-store.myshopify.com'));

		const request = incoming(
			fixtureBytes('shop-redact.json'),
			headersFor('shop/redact', signatureCase('shop-redact.json').valid),
		);

		const response = await guardComplianceWebhook(request, SECRET, createShopRedactReceiver(store));

		assert.equal(response.status, STATUS.webhookAccepted);
		assert.equal(await store.get(FIXTURE_SHOP), null, 'the session, and the credential inside it, must be gone');
		assert.notEqual(
			await store.get('other-store.myshopify.com'),
			null,
			'a redaction for one store must not reach another',
		);
	} finally {
		cleanup();
	}
});

// --------------------------------------------------------------------------
// The guard itself
// --------------------------------------------------------------------------

test('a body signed with another secret is rejected, not merely unrecognised', { timeout: TEST_TIMEOUT_MS }, async () => {
	const spy = spying(handleCustomersRedact);
	const request = incoming(
		fixtureBytes('customers-redact.json'),
		headersFor('customers/redact', signatureCase('customers-redact.json').valid),
	);

	const response = await guardComplianceWebhook(request, 'shpss_invented_for_tests_all_zero_secret00', spy.handler);

	assertRejection(response, 'wrong secret');
	assert.equal(spy.ran(), false);
});

test('a signature over the re-serialised body does not verify', { timeout: TEST_TIMEOUT_MS }, async () => {
	// The fixture is pretty-printed with two-space indentation; `JSON.stringify`
	// of the parsed value is not. Same meaning, different bytes, and the digest
	// covers the bytes. A guard that verified over anything it reconstructed
	// would pass its own tests and refuse every real notice Shopify sends.
	const bytes = fixtureBytes('shop-redact.json');
	const reserialised = Buffer.from(JSON.stringify(JSON.parse(bytes.toString('utf8'))), 'utf8');

	assert.notDeepEqual(reserialised, bytes, 'the fixture must be one whose re-serialisation differs');

	const spy = spying(handleCustomersRedact);
	const request = incoming(reserialised, headersFor('shop/redact', signatureCase('shop-redact.json').valid));

	const response = await guardComplianceWebhook(request, SECRET, spy.handler);

	assertRejection(response, 're-serialised body');
	assert.equal(spy.ran(), false);
});

test('a signature header of the wrong shape is rejected as a 401 and never as a 500', { timeout: TEST_TIMEOUT_MS }, async () => {
	for (const header of ['', '   ', 'not base64 at all', 'AAAA', '../../etc/passwd', 'f+F0uX4YTBO6CcrY3bnB0PGW3/NBaYodEutPfRA3HP4']) {
		const spy = spying(handleCustomersRedact);
		const request = incoming(fixtureBytes('customers-redact.json'), headersFor('customers/redact', header));

		const response = await guardComplianceWebhook(request, SECRET, spy.handler);

		assertRejection(response, `header ${JSON.stringify(header)}`);
		assert.equal(spy.ran(), false);
	}
});

test('an unreadable body is a 401, never a 500', { timeout: TEST_TIMEOUT_MS }, async () => {
	// The stream errors mid-body, which is one of the ways `readRawBody` rejects.
	// Every one of them means the same thing — the material that would have had
	// to be authorised could not be obtained as sent — and an exception escaping
	// into a server error is exactly what the reviewer's probe would report as
	// "does not answer 401".
	const stream = new Readable({ read(): void {} });
	const request = stream as unknown as IncomingMessage;
	Object.defineProperty(request, 'headers', {
		value: headersFor('shop/redact', signatureCase('shop-redact.json').valid),
		writable: true,
	});

	const spy = spying(handleCustomersRedact);
	const pending = guardComplianceWebhook(request, SECRET, spy.handler);

	stream.push(Buffer.from('{"shop_domain":"fixture-', 'utf8'));
	stream.destroy(new Error('connection reset'));

	assertRejection(await pending, 'unreadable body');
	assert.equal(spy.ran(), false);
});

test('an authentic notice this app cannot attribute to a store is acknowledged without effect', { timeout: TEST_TIMEOUT_MS }, async () => {
	const { directory, store, cleanup } = storeFixture();

	try {
		await store.put(sessionFor(FIXTURE_SHOP));
		const before = snapshot(directory);

		// Signed with the real secret, so it authenticates; its store domain is not
		// a Shopify store domain, so there is nothing to act on. Shopify retries
		// anything that is not 2xx, for days, so a 4xx here would buy an endless
		// retry loop against an endpoint the review watches.
		const body = Buffer.from('{"shop_id":1,"shop_domain":"https://evil.example.com/admin"}', 'utf8');
		const { createHmac } = await import('node:crypto');
		const signature = createHmac('sha256', SECRET).update(body).digest('base64');

		const spy = spying(createShopRedactReceiver(store));
		const request = incoming(body, {
			[SHOPIFY_HEADERS.webhookHmac]: signature,
			[SHOPIFY_HEADERS.topic]: 'shop/redact',
		});

		const response = await guardComplianceWebhook(request, SECRET, spy.handler);

		assert.equal(response.status, STATUS.webhookAccepted, 'a permanent failure must not be retried forever');
		assert.equal(spy.ran(), false, 'no receiver may run without a store to run against');
		assert.equal(snapshot(directory), before, 'nothing may be deleted for a store that could not be identified');
	} finally {
		cleanup();
	}
});

test('the signed body wins over the unsigned shop header', { timeout: TEST_TIMEOUT_MS }, async () => {
	// `shop_domain` travels inside the bytes the signature covers;
	// `X-Shopify-Shop-Domain` is a header and is not signed. When they disagree,
	// the store this app acts on has to be the one Shopify attested to.
	let seen: WebhookNotice | undefined;
	const request = incoming(fixtureBytes('shop-redact.json'), {
		...headersFor('shop/redact', signatureCase('shop-redact.json').valid),
		[SHOPIFY_HEADERS.shopDomain]: 'someone-else.myshopify.com',
	});

	const response = await guardComplianceWebhook(request, SECRET, (notice) => {
		seen = notice;
		return Promise.resolve<WebhookReceiverResponse>({ status: STATUS.webhookAccepted, headers: {}, body: '' });
	});

	assert.equal(response.status, STATUS.webhookAccepted);
	assert.equal(seen?.shopDomain, FIXTURE_SHOP);
});

test('the unsigned shop header is the fallback when the body names no store', { timeout: TEST_TIMEOUT_MS }, async () => {
	const { createHmac } = await import('node:crypto');
	const body = Buffer.from('{"shop_id":548380009}', 'utf8');
	const signature = createHmac('sha256', SECRET).update(body).digest('base64');

	let seen: WebhookNotice | undefined;
	const request = incoming(body, {
		[SHOPIFY_HEADERS.webhookHmac]: signature,
		[SHOPIFY_HEADERS.shopDomain]: FIXTURE_SHOP,
		[SHOPIFY_HEADERS.topic]: 'app/uninstalled',
	});

	await guardComplianceWebhook(request, SECRET, (notice) => {
		seen = notice;
		return Promise.resolve<WebhookReceiverResponse>({ status: STATUS.webhookAccepted, headers: {}, body: '' });
	});

	assert.equal(seen?.shopDomain, FIXTURE_SHOP);
	assert.equal(seen?.topic, 'app/uninstalled');
});
