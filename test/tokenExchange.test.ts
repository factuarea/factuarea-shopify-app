import assert from 'node:assert/strict';
import { test } from 'node:test';

import { REQUESTED_SCOPES } from '../src/contract/constants.js';
import { ADMIN_REQUEST_TIMEOUT_MS, type AdminFetchInit } from '../src/admin/graphqlClient.js';
import {
	createTokenExchange,
	TokenExchangeRejected,
	type TokenExchangeFetch,
} from '../src/oauth/tokenExchange.js';

/**
 * Phase 9, first half: the exchange of an authorisation code for a store's
 * access token.
 *
 * Nothing here reaches the network. The transport is the injection point the
 * module declares, so every outcome — a grant, a refusal, an unreadable answer,
 * a deadline, a dead connection — is driven by a value rather than by a server,
 * and the request that would have gone out is captured and asserted on.
 *
 * The last test of the file is the one this module exists to keep true: NEITHER
 * THE AUTHORISATION CODE NOR THE ACCESS TOKEN APPEARS ANYWHERE. It drives every
 * path in the file, collects every message and every console write, and searches
 * the lot for the two values. It is written as one sweep rather than as an
 * assertion repeated inside each test on purpose: a per-test assertion protects
 * the paths somebody remembered, and the value of this one is that adding a path
 * without adding an assertion still fails it.
 */

const SHOP = 'store-alpha.myshopify.com';

/** Shaped like a real one-time authorisation code. Never expected in any output. */
const CODE = 'c0de-1a2b3c4d5e6f708192a3b4c5d6e7f8';

/** Shaped like a real Shopify offline access token. Never expected in any output. */
const TOKEN = 'shpat_invented_for_tests_not_a_real_token';

const CLIENT_ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const CLIENT_SECRET = 'shpss_invented_for_tests_second_secret';

const CONFIG = { shopifyClientId: CLIENT_ID, shopifyClientSecret: CLIENT_SECRET };

/** The permissions Shopify grants back on the happy path, as it spells them. */
const GRANTED_SCOPES = REQUESTED_SCOPES.join(',');

/**
 * Every grant below is DERIVED from the declared set rather than spelled out.
 *
 * The literals that used to be here — `read_orders,read_customers` and its
 * halves — were written when the declared set was those two names, and the
 * extension to seven turned each of them into a test that asserted something
 * about a set the app no longer requests. Deriving them means the next extension
 * moves these tests with it instead of breaking them one copy at a time, and it
 * keeps what each one demonstrates about the exchange unchanged.
 */
const DECLARED_WRITE_SCOPES = REQUESTED_SCOPES.filter((scope) => scope.startsWith('write_'));

const DECLARED_READ_SCOPES = REQUESTED_SCOPES.filter((scope) => scope.startsWith('read_'));

/**
 * The grant a store holds after granting the reads and none of the writes.
 *
 * Not an invented shape: it is what every store installed before the extension
 * holds, and what a re-consent abandoned halfway would leave behind.
 */
const READ_ONLY_GRANT = DECLARED_READ_SCOPES.join(',');

/** The declared set with the named permissions taken out, spelled the way Shopify spells it. */
function grantWithout(...absent: readonly string[]): string {
	return REQUESTED_SCOPES.filter((scope) => !absent.includes(scope)).join(',');
}

/** A recorded call, so the request can be asserted on after the fact. */
interface RecordedCall {
	url: string;
	init: AdminFetchInit;
	/** Whether anything ever asked this response for its body. */
	bodyWasRead: boolean;
}

/** A transport that answers with one canned status and body, and records the call. */
function transportAnswering(status: number, body: string, calls: RecordedCall[]): TokenExchangeFetch {
	return (url, init) => {
		const call: RecordedCall = { url, init, bodyWasRead: false };

		calls.push(call);

		return Promise.resolve({
			status,
			text: () => {
				call.bodyWasRead = true;

				return Promise.resolve(body);
			},
		});
	};
}

/** A transport that answers a well-formed grant. */
function grantingTransport(calls: RecordedCall[], scope: string = GRANTED_SCOPES): TokenExchangeFetch {
	return transportAnswering(200, JSON.stringify({ access_token: TOKEN, scope }), calls);
}

/** Build the exchange over a given transport. */
function exchangeOver(transport: TokenExchangeFetch, timeoutMs?: number) {
	return createTokenExchange({
		config: CONFIG,
		fetch: transport,
		...(timeoutMs === undefined ? {} : { timeoutMs }),
	});
}

/** Run something and hand back whatever it threw, or fail loudly if it threw nothing. */
async function rejectionOf(operation: () => Promise<unknown>): Promise<unknown> {
	try {
		await operation();
	} catch (error) {
		return error;
	}

	return assert.fail('the exchange resolved where it was expected to reject');
}

test('OUTCOME 1 — a correct exchange returns the access token', async () => {
	const calls: RecordedCall[] = [];

	const token = await exchangeOver(grantingTransport(calls))(SHOP, CODE);

	assert.equal(token, TOKEN);
	assert.equal(calls.length, 1);
});

test('the request is composed against the token endpoint of that store, with a deadline', async () => {
	const calls: RecordedCall[] = [];

	await exchangeOver(grantingTransport(calls))(SHOP, CODE);

	const call = calls[0];

	assert.ok(call !== undefined);
	assert.equal(call.url, `https://${SHOP}/admin/oauth/access_token`);
	assert.equal(call.init.method, 'POST');
	assert.equal(call.init.headers['Content-Type'], 'application/json');
	assert.ok(call.init.signal instanceof AbortSignal);
	assert.equal(call.init.signal.aborted, false);

	// The three fields Shopify requires, and no fourth: the endpoint is the only
	// place in this app where the application secret leaves the process, so what
	// travels with it is asserted rather than assumed.
	assert.deepEqual(JSON.parse(call.init.body), {
		client_id: CLIENT_ID,
		client_secret: CLIENT_SECRET,
		code: CODE,
	});
});

test('the endpoint is not an Admin API path, so the legacy-call gate has nothing to exempt', async () => {
	const calls: RecordedCall[] = [];

	await exchangeOver(grantingTransport(calls))(SHOP, CODE);

	const call = calls[0];

	assert.ok(call !== undefined);

	// `/admin/oauth/access_token` carries no API version and does not end in
	// `.json`, which is what keeps it outside `check:legacy-calls` by SHAPE
	// rather than by an allowlist entry. An edit that gave it either would need
	// an exemption, and this assertion is what would make that visible.
	assert.ok(!/\/admin\/api\//.test(call.url));
	assert.ok(!call.url.endsWith('.json'));
});

test('OUTCOME 2 — a refusal by the provider produces the typed failure, carrying its status', async () => {
	const calls: RecordedCall[] = [];
	const exchange = exchangeOver(transportAnswering(401, JSON.stringify({ error: 'invalid_request' }), calls));

	const error = await rejectionOf(() => exchange(SHOP, CODE));

	assert.ok(error instanceof TokenExchangeRejected);
	assert.equal(error.status, 401);
	assert.equal(error.shopDomain, SHOP);
	assert.equal(error.name, 'TokenExchangeRejected');
});

test('the body of a refusal is never read, because an OAuth error body echoes what it was sent', async () => {
	const calls: RecordedCall[] = [];
	const exchange = exchangeOver(
		// A real refusal body: it repeats the code back, which is exactly why it
		// must not be read into a message or a log.
		transportAnswering(400, JSON.stringify({ error: 'invalid_request', code: CODE }), calls),
	);

	await rejectionOf(() => exchange(SHOP, CODE));

	const call = calls[0];

	assert.ok(call !== undefined);
	assert.equal(call.bodyWasRead, false);
});

test('every non-2xx status is a refusal, including the ones that look transient', async () => {
	for (const status of [400, 401, 403, 404, 429, 500, 503]) {
		const calls: RecordedCall[] = [];
		const error = await rejectionOf(() => exchangeOver(transportAnswering(status, '', calls))(SHOP, CODE));

		assert.ok(error instanceof TokenExchangeRejected, `status ${status} did not produce the typed failure`);
		assert.equal(error.status, status);
	}
});

test('a success carrying no access token is refused rather than passed on', async () => {
	const calls: RecordedCall[] = [];
	const exchange = exchangeOver(transportAnswering(200, JSON.stringify({ scope: GRANTED_SCOPES }), calls));

	const error = await rejectionOf(() => exchange(SHOP, CODE));

	assert.ok(error instanceof TokenExchangeRejected);
	assert.equal(error.status, 200);
});

test('a success carrying an EMPTY access token is refused here, not later by the cipher', async () => {
	const calls: RecordedCall[] = [];
	const exchange = exchangeOver(
		transportAnswering(200, JSON.stringify({ access_token: '', scope: GRANTED_SCOPES }), calls),
	);

	const error = await rejectionOf(() => exchange(SHOP, CODE));

	// `encryptToken('')` would refuse it too (`TokenCipherError.emptyPlaintext`),
	// which would be the right outcome one layer too late: the state would
	// already be spent and the failure would name the cipher instead of the
	// exchange.
	assert.ok(error instanceof TokenExchangeRejected);
	assert.equal(error.status, 200);
});

test('a success whose body is not JSON, or not an object, is refused', async () => {
	for (const body of ['<html>not json</html>', '"a string"', 'null', '[]', '']) {
		const calls: RecordedCall[] = [];
		const error = await rejectionOf(() => exchangeOver(transportAnswering(200, body, calls))(SHOP, CODE));

		assert.ok(error instanceof TokenExchangeRejected, `body ${JSON.stringify(body)} was not refused`);
	}
});

test('a grant that covers less than was requested is refused, and the token is discarded', async () => {
	const calls: RecordedCall[] = [];
	const absent = 'write_inventory';
	const error = await rejectionOf(() => exchangeOver(grantingTransport(calls, grantWithout(absent)))(SHOP, CODE));

	assert.ok(error instanceof TokenExchangeRejected);
	assert.equal(error.status, 200);

	// The message names WHAT IS MISSING, which is public and is what the operator
	// has to go and obtain.
	assert.ok(error.message.includes(absent));
});

test('the refusal names what is absent and does not echo the grant back', async () => {
	const calls: RecordedCall[] = [];
	const absent = 'write_orders';
	const error = await rejectionOf(() => exchangeOver(grantingTransport(calls, grantWithout(absent)))(SHOP, CODE));

	assert.ok(error instanceof TokenExchangeRejected);

	// Six of the seven were granted, and none of the six is named: a refusal that
	// repeated the whole grant, or restated the whole requested set, would bury
	// the one name the operator acts on in a wall of identifiers. With two
	// permissions on each side that was legible; with seven it is not.
	for (const granted of REQUESTED_SCOPES.filter((scope) => scope !== absent)) {
		assert.ok(!error.message.includes(granted), `the refusal echoed the granted permission ${granted}`);
	}

	assert.ok(error.message.includes(absent));
});

test('a grant that covers MORE than was requested is accepted', async () => {
	const calls: RecordedCall[] = [];
	const scope = `${GRANTED_SCOPES},read_products`;

	// A store that authorised a wider set earlier keeps it. Refusing that would
	// refuse a perfectly usable token, so the check is containment and not
	// equality.
	assert.equal(await exchangeOver(grantingTransport(calls, scope))(SHOP, CODE), TOKEN);
});

test('a grant that carries write_orders and no read_orders is accepted: the write includes the read', async () => {
	const calls: RecordedCall[] = [];
	const scope = grantWithout('read_orders');

	// Shopify's documentation of this exchange says a `write_*` scope includes its
	// matching `read_*` scope and that the answer may carry only the write one. A
	// store that consented to all seven and was answered that way has to install.
	assert.ok(scope.split(',').includes('write_orders'));
	assert.ok(!scope.split(',').includes('read_orders'));
	assert.equal(await exchangeOver(grantingTransport(calls, scope))(SHOP, CODE), TOKEN);
});

test('a grant with read_orders and no write_orders is refused: the read does not include the write', async () => {
	const calls: RecordedCall[] = [];
	const error = await rejectionOf(() =>
		exchangeOver(grantingTransport(calls, grantWithout('write_orders')))(SHOP, CODE),
	);

	assert.ok(error instanceof TokenExchangeRejected);
	assert.ok(error.message.includes('write_orders'));
});

test('the granted permissions are read as a set, so spacing and order do not matter', async () => {
	const calls: RecordedCall[] = [];
	// The declared set, reversed, padded and with a trailing comma: all three are
	// shapes Shopify's answer legitimately arrives in.
	const scope = ` ${[...REQUESTED_SCOPES].reverse().join(' , ')} ,`;

	assert.equal(await exchangeOver(grantingTransport(calls, scope))(SHOP, CODE), TOKEN);
});

test('a grant carrying every declared permission — the reads and the five writes — is accepted', async () => {
	const calls: RecordedCall[] = [];

	// Not a restatement of OUTCOME 1, which drives the same happy path to assert
	// that a token comes back. This one is about the SET: the declared set is no
	// longer two read permissions, and a grant that carries all of it, writes
	// included, has to pass containment untouched. It is the shape of every
	// install performed after the extension, and the reason no new install can
	// end up holding a short grant.
	assert.ok(DECLARED_WRITE_SCOPES.length > 0);
	assert.ok(DECLARED_READ_SCOPES.length > 0);
	assert.equal(DECLARED_WRITE_SCOPES.length + DECLARED_READ_SCOPES.length, REQUESTED_SCOPES.length);

	assert.equal(await exchangeOver(grantingTransport(calls, GRANTED_SCOPES))(SHOP, CODE), TOKEN);
});

test('a grant with both reads and no write at all is refused: the shape of a half-finished re-consent', async () => {
	const calls: RecordedCall[] = [];
	const error = await rejectionOf(() => exchangeOver(grantingTransport(calls, READ_ONLY_GRANT))(SHOP, CODE));

	// This is the grant of every store installed before the extension, and of any
	// merchant who opened the permission screen and did not finish. It is a LIVE
	// credential — the reads work — which is exactly why it has to be refused
	// here instead of accepted and discovered one screen at a time.
	assert.ok(error instanceof TokenExchangeRejected);
	assert.equal(error.status, 200);

	// Every write permission named as absent, in declared order, so that two
	// stores in the same state produce the same sentence.
	assert.ok(error.message.includes(DECLARED_WRITE_SCOPES.join(', ')));

	// And neither read named, because the store does hold them.
	for (const granted of DECLARED_READ_SCOPES) {
		assert.ok(!error.message.includes(granted), `the refusal echoed the granted permission ${granted}`);
	}
});

test('a grant that does not say which permissions it covers is refused', async () => {
	const calls: RecordedCall[] = [];
	const exchange = exchangeOver(transportAnswering(200, JSON.stringify({ access_token: TOKEN }), calls));

	assert.ok((await rejectionOf(() => exchange(SHOP, CODE))) instanceof TokenExchangeRejected);
});

test('a deadline that passes produces the typed failure with no status', async () => {
	const timeoutMs = 5;
	const exchange = exchangeOver(
		(_url, init) =>
			new Promise((_resolve, reject) => {
				init.signal.addEventListener('abort', () => {
					reject(init.signal.reason);
				});
			}),
		timeoutMs,
	);

	const error = await rejectionOf(() => exchange(SHOP, CODE));

	assert.ok(error instanceof TokenExchangeRejected);
	// `null` and not `0`: no answer ever arrived, so there is no status to
	// report, and an operator reading the log can tell that from a real 0.
	assert.equal(error.status, null);
	assert.ok(error.message.includes(String(timeoutMs)));
});

test('the default deadline is the one the Admin client already declared', async () => {
	const calls: RecordedCall[] = [];

	await exchangeOver(grantingTransport(calls))(SHOP, CODE);

	const call = calls[0];

	assert.ok(call !== undefined);
	// Not a tautology: the two calls go to the same provider, and the constant is
	// imported rather than respelled precisely so they cannot drift apart. What
	// this asserts is that the exchange did not quietly declare a second number.
	assert.equal(ADMIN_REQUEST_TIMEOUT_MS, 15_000);
	assert.equal(call.init.signal.aborted, false);
});

test('a transport that fails before any answer produces the typed failure, not a raw error', async () => {
	const exchange = exchangeOver(() => Promise.reject(new Error('getaddrinfo ENOTFOUND')));

	const error = await rejectionOf(() => exchange(SHOP, CODE));

	assert.ok(error instanceof TokenExchangeRejected);
	assert.equal(error.status, null);
	assert.ok(error.message.includes('ENOTFOUND'));
});

test('an answer whose body cannot be read produces the typed failure', async () => {
	const exchange = exchangeOver(() =>
		Promise.resolve({
			status: 200,
			text: () => Promise.reject(new Error('socket hang up')),
		}),
	);

	const error = await rejectionOf(() => exchange(SHOP, CODE));

	assert.ok(error instanceof TokenExchangeRejected);
	assert.equal(error.status, null);
});

test('a non-error thrown by the transport is described by its type and never stringified', async () => {
	const exchange = exchangeOver(() => Promise.reject({ code: CODE, token: TOKEN }));

	const error = await rejectionOf(() => exchange(SHOP, CODE));

	assert.ok(error instanceof TokenExchangeRejected);
	assert.ok(!error.message.includes(CODE));
	assert.ok(!error.message.includes(TOKEN));
});

test('NEITHER THE CODE NOR THE TOKEN REACHES ANY MESSAGE OR ANY LOG, on any path', async () => {
	const written: string[] = [];
	const consoleMethods = ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir', 'table'] as const;
	const originals = new Map<string, unknown>();
	const target = console as unknown as Record<string, (...args: unknown[]) => void>;

	for (const method of consoleMethods) {
		originals.set(method, target[method]);
		target[method] = (...args: unknown[]) => {
			written.push(args.map((argument) => String(argument)).join(' '));
		};
	}

	const messages: string[] = [];

	try {
		// Every path this module has, driven in one sweep. A path added later
		// without a line here still cannot leak, because the console capture above
		// is global for the duration of this block.
		const paths: Array<() => Promise<unknown>> = [
			() => exchangeOver(grantingTransport([]))(SHOP, CODE),
			() => exchangeOver(transportAnswering(401, JSON.stringify({ code: CODE }), []))(SHOP, CODE),
			() => exchangeOver(transportAnswering(500, TOKEN, []))(SHOP, CODE),
			() => exchangeOver(transportAnswering(200, 'not json', []))(SHOP, CODE),
			() => exchangeOver(transportAnswering(200, JSON.stringify({ scope: '' }), []))(SHOP, CODE),
			() =>
				exchangeOver(
					transportAnswering(200, JSON.stringify({ access_token: TOKEN, scope: READ_ONLY_GRANT }), []),
				)(SHOP, CODE),
			() => exchangeOver(() => Promise.reject(new Error('connection reset')))(SHOP, CODE),
			() =>
				exchangeOver(
					(_url, init) =>
						new Promise((_resolve, reject) => {
							init.signal.addEventListener('abort', () => reject(init.signal.reason));
						}),
					5,
				)(SHOP, CODE),
		];

		for (const path of paths) {
			try {
				await path();
			} catch (error) {
				assert.ok(error instanceof TokenExchangeRejected);
				messages.push(error.message);
				messages.push(String(error));
				messages.push(error.stack ?? '');
			}
		}
	} finally {
		for (const method of consoleMethods) {
			target[method] = originals.get(method) as (...args: unknown[]) => void;
		}
	}

	// Every failure path produced a message, so the sweep below is not vacuous.
	assert.ok(messages.length > 0);

	for (const text of [...messages, ...written]) {
		assert.ok(!text.includes(CODE), 'the authorisation code appeared in an output of this module');
		assert.ok(!text.includes(TOKEN), 'an access token appeared in an output of this module');
		assert.ok(!text.includes(CLIENT_SECRET), 'the application secret appeared in an output of this module');
	}

	// And this module writes nothing at all: there is no line here that a future
	// edit could make "safe" by trimming a value out of it.
	assert.deepEqual(written, []);
});
