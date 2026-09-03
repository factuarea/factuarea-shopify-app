import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { SESSION_TOKEN_AUTHORIZATION_SCHEME } from '../src/contract/constants.js';
import type { SessionTokenRejectionReason } from '../src/contract/types.js';
import {
	CLOCK_TOLERANCE_SECONDS,
	readSessionTokenFromAuthorizationHeader,
	verifySessionToken,
} from '../src/security/sessionToken.js';
import type { SessionTokenVerificationOptions } from '../src/security/sessionToken.js';

/**
 * The vectors are read from disk, not imported.
 *
 * `npm run build` copies every non-`.ts` file of `test/` into `dist/test/`, so
 * this relative specifier resolves to the same file whether it is read from the
 * source tree or from the compiled one. Reading rather than importing also keeps
 * the fixture out of the type system on purpose: its shape is checked below, at
 * runtime, so a vectors file that has been emptied or malformed FAILS instead of
 * silently contributing zero cases.
 *
 * Nothing in this file mints a token. Every token is a frozen constant produced
 * once by a throwaway script that transcribes the documented HS256 rule and does
 * not import the module under test — the same discipline
 * `test/browserRequestSignature.test.ts` keeps, and for the same reason: a test
 * that signed its own fixtures with the code it is testing would go on passing
 * after that code broke, because both sides would break together.
 */
const VECTORS_PATH = new URL('./vectors/session-token.json', import.meta.url);

interface SessionTokenVector {
	readonly name: string;
	readonly description: string;
	readonly expected: 'valid' | 'rejected';
	/** Present exactly when `expected` is `rejected`. */
	readonly reason?: SessionTokenRejectionReason;
	/** Present exactly when `expected` is `valid`: the domain the TOKEN asserts. */
	readonly shopDomain?: string;
	/** The domain the REQUEST claims. Decides nothing; see the module docblock. */
	readonly shopParameter: string | null;
	/** `null` means no token was presented at all. */
	readonly token: string | null;
}

interface VectorFile {
	readonly secret: string;
	readonly clientId: string;
	/** Fixed instant, milliseconds since the epoch, injected as the clock. */
	readonly now: number;
	readonly knownShops: readonly string[];
	readonly cases: readonly SessionTokenVector[];
}

/**
 * Every rejection reason of the frozen union, enumerated so the fixture can be
 * held to covering all of them.
 *
 * The `Record` below is what makes the list honest: a reason added to
 * `SessionTokenRejectionReason` and forgotten here fails to COMPILE, rather than
 * quietly leaving a check with no vector. A plain array would have accepted the
 * omission.
 */
const REASON_IS_COVERED: Record<SessionTokenRejectionReason, true> = {
	absent: true,
	malformed: true,
	signature: true,
	issuer: true,
	audience: true,
	destination: true,
	expired: true,
	'not-yet-valid': true,
	'unknown-shop': true,
};

const ALL_REASONS = Object.keys(REASON_IS_COVERED) as readonly SessionTokenRejectionReason[];

function loadVectors(): VectorFile {
	const parsed: unknown = JSON.parse(readFileSync(VECTORS_PATH, 'utf8'));

	assert.ok(parsed !== null && typeof parsed === 'object', 'the vectors file is not a JSON object');

	const { secret, clientId, now, knownShops, cases } = parsed as {
		secret?: unknown;
		clientId?: unknown;
		now?: unknown;
		knownShops?: unknown;
		cases?: unknown;
	};

	assert.equal(typeof secret, 'string', 'the vectors file declares no secret');
	assert.equal(typeof clientId, 'string', 'the vectors file declares no client id');
	assert.equal(typeof now, 'number', 'the vectors file declares no fixed clock');
	assert.ok(Array.isArray(knownShops), 'the vectors file declares no known shops');
	assert.ok(knownShops.length > 0, 'the vectors file declares no store with a stored session');
	assert.ok(Array.isArray(cases), 'the vectors file declares no cases');
	assert.ok(cases.length > 0, 'the vectors file declares zero cases, so the suite would pass by not looking');

	for (const entry of cases) {
		assert.ok(entry !== null && typeof entry === 'object', 'a vector is not an object');

		const vector = entry as Partial<SessionTokenVector>;
		const name = String(vector.name);

		assert.equal(typeof vector.name, 'string', 'a vector has no name');
		assert.equal(typeof vector.description, 'string', `${name} has no description`);
		assert.ok(
			vector.expected === 'valid' || vector.expected === 'rejected',
			`${name} expects an outcome that is not one of the two`,
		);

		if (vector.expected === 'valid') {
			assert.equal(typeof vector.shopDomain, 'string', `${name} is valid but declares no shop domain`);
			assert.equal(vector.reason, undefined, `${name} is valid and also declares a rejection reason`);
		} else {
			assert.ok(
				ALL_REASONS.includes(vector.reason as SessionTokenRejectionReason),
				`${name} is rejected for a reason that is not one of the nine`,
			);
			assert.equal(vector.shopDomain, undefined, `${name} is rejected and also declares a shop domain`);
		}

		assert.ok(
			typeof vector.token === 'string' || vector.token === null,
			`${name} carries neither a token nor an explicit null`,
		);
	}

	return parsed as VectorFile;
}

const vectors = loadVectors();

/** The options every case runs with: the fixture's client id, its known shops and its fixed clock. */
function optionsFrom(file: VectorFile): SessionTokenVerificationOptions {
	return {
		audience: file.clientId,
		isKnownShop: (shopDomain) => file.knownShops.includes(shopDomain),
		now: () => file.now,
	};
}

const OPTIONS = optionsFrom(vectors);

/** Named lookup, so a vector renamed or deleted fails loudly instead of skipping. */
function vector(name: string): SessionTokenVector {
	const found = vectors.cases.find((candidate) => candidate.name === name);

	assert.ok(found !== undefined, `the vectors file no longer carries the case "${name}"`);

	return found;
}

function verify(target: SessionTokenVector, overrides: Partial<SessionTokenVerificationOptions> = {}) {
	return verifySessionToken(target.token ?? undefined, vectors.secret, target.shopParameter ?? undefined, {
		...OPTIONS,
		...overrides,
	});
}

test('every golden vector produces the outcome it declares', () => {
	for (const target of vectors.cases) {
		const result = verify(target);

		assert.equal(result.outcome, target.expected, `${target.name}: ${target.description}`);

		if (result.outcome === 'rejected') {
			assert.equal(result.reason, target.reason, `${target.name}: ${target.description}`);
		} else {
			assert.equal(result.shopDomain, target.shopDomain, `${target.name}: ${target.description}`);
		}
	}
});

test('the fixture carries a case for every rejection reason of the frozen union', () => {
	const covered = new Set(
		vectors.cases
			.filter((target) => target.expected === 'rejected')
			.map((target) => target.reason as SessionTokenRejectionReason),
	);

	assert.deepEqual(
		[...covered].sort(),
		[...ALL_REASONS].sort(),
		'a rejection reason the result type declares has no golden vector, so a check could be missing and the suite would not notice',
	);
});

test('every vector has a distinct name', () => {
	const names = vectors.cases.map((target) => target.name);

	assert.equal(new Set(names).size, names.length, 'two vectors share a name');
});

/*
 * The five cases task 5.4 names, each asserted on its own so a failure says which
 * one broke rather than "one of seventeen".
 */

test('a valid token is accepted and reports the store it was minted for', () => {
	const result = verify(vector('valid'));

	assert.equal(result.outcome, 'valid');
	assert.ok(result.outcome === 'valid');
	assert.equal(result.shopDomain, 'factuarea-dev.myshopify.com');
	assert.equal(result.expiresAt, new Date(1767225660 * 1000).toISOString());
});

test('an expired token is rejected', () => {
	const result = verify(vector('expired'));

	assert.deepEqual(result, { outcome: 'rejected', reason: 'expired' });
});

test('a token whose signature was altered by one byte is rejected', () => {
	const tampered = vector('signature-altered-by-one-byte');
	const intact = vector('valid');

	// The two differ in the signature segment alone: same header, same payload,
	// so nothing but the digest comparison can tell them apart.
	assert.equal(
		tampered.token?.split('.').slice(0, 2).join('.'),
		intact.token?.split('.').slice(0, 2).join('.'),
		'the fixture no longer isolates the tampering: the two cases carry different signed material',
	);
	assert.notEqual(tampered.token, intact.token, 'the tampered case is byte-identical to the valid one');

	assert.deepEqual(verify(tampered), { outcome: 'rejected', reason: 'signature' });
});

test('a token minted for another application is rejected', () => {
	const result = verify(vector('another-application'));

	assert.deepEqual(result, { outcome: 'rejected', reason: 'audience' });
});

test('a token whose destination is another store is rejected and returns nothing', () => {
	const result = verify(vector('destination-is-another-store'));

	// The isolation check this repository owns (task 5.3). The token is
	// cryptographically perfect, so only the stored-session lookup can refuse it,
	// and the refusal carries no shop domain and no expiry: nothing a caller
	// could mistake for a partial pass.
	assert.deepEqual(result, { outcome: 'rejected', reason: 'unknown-shop' });
	assert.equal('shopDomain' in result, false);
});

/*
 * Task 5.5: the returned domain is the token's, never the parameter's.
 */

test('when the token and the shop parameter name different stores, the token wins', () => {
	const target = vector('valid-shop-parameter-names-another-store');

	assert.notEqual(
		target.shopDomain,
		target.shopParameter,
		'the fixture no longer isolates the disagreement: the two name the same store',
	);

	const result = verify(target);

	assert.ok(result.outcome === 'valid');
	assert.equal(result.shopDomain, target.shopDomain);
	assert.notEqual(result.shopDomain, target.shopParameter);
});

test('the shop parameter cannot turn a valid token into a rejection, whatever it says', () => {
	const target = vector('valid');

	// The parameter is client data. It decides nothing — not the outcome and not
	// the identity — so every one of these produces the same answer as the
	// request that carried the right one.
	for (const parameter of [
		undefined,
		'',
		'someone-elses-store.myshopify.com',
		'not-a-domain-at-all',
		'https://factuarea-dev.myshopify.com/',
	]) {
		const result = verifySessionToken(target.token ?? undefined, vectors.secret, parameter, OPTIONS);

		assert.ok(result.outcome === 'valid', `the parameter ${String(parameter)} changed the outcome`);
		assert.equal(result.shopDomain, target.shopDomain);
	}
});

test('the stored-session predicate is asked about the token domain, never the parameter', () => {
	const target = vector('valid-shop-parameter-names-another-store');
	const asked: string[] = [];

	verifySessionToken(target.token ?? undefined, vectors.secret, target.shopParameter ?? undefined, {
		...OPTIONS,
		isKnownShop: (shopDomain) => {
			asked.push(shopDomain);

			return true;
		},
	});

	assert.deepEqual(asked, [target.shopDomain]);
});

/*
 * The isolation check, exercised beyond its vector.
 */

test('a token that was valid a moment ago stops serving as soon as its session is gone', () => {
	const target = vector('valid');

	// Exactly what an uninstall leaves behind: the notice deletes the session,
	// and the token in the merchant's open tab is still signed, unexpired and for
	// the right application. Without this check it would go on working until it
	// expired.
	const result = verifySessionToken(target.token ?? undefined, vectors.secret, target.shopParameter ?? undefined, {
		...OPTIONS,
		isKnownShop: () => false,
	});

	assert.deepEqual(result, { outcome: 'rejected', reason: 'unknown-shop' });
});

test('the stored-session predicate is only reached by a token that passed every other check', () => {
	// A lookup that unauthenticated traffic could reach would be a way to ask
	// this app which stores have it installed, one guess at a time.
	for (const name of [
		'expired',
		'signature-altered-by-one-byte',
		'another-application',
		'issuer-names-another-store',
		'destination-is-not-a-shop-domain',
		'algorithm-none',
		'no-token-presented',
	]) {
		const target = vector(name);
		let asked = 0;

		verifySessionToken(target.token ?? undefined, vectors.secret, target.shopParameter ?? undefined, {
			...OPTIONS,
			isKnownShop: () => {
				asked += 1;

				return true;
			},
		});

		assert.equal(asked, 0, `${name} reached the stored-session lookup`);
	}
});

/*
 * The secret, the clock and the tolerance.
 */

test('a valid token does not verify against a different secret', () => {
	const target = vector('valid');

	const result = verifySessionToken(
		target.token ?? undefined,
		`${vectors.secret}-rotated`,
		target.shopParameter ?? undefined,
		OPTIONS,
	);

	assert.deepEqual(result, { outcome: 'rejected', reason: 'signature' });
});

test('the clock tolerance is applied at both ends, and only as far as it is declared', () => {
	const target = vector('valid');
	const expiry = 1767225660;

	const at = (seconds: number) =>
		verifySessionToken(target.token ?? undefined, vectors.secret, target.shopParameter ?? undefined, {
			...OPTIONS,
			now: () => seconds * 1000,
		}).outcome;

	// One second inside the tolerance still passes; one second outside does not.
	assert.equal(at(expiry + CLOCK_TOLERANCE_SECONDS - 1), 'valid');
	assert.equal(at(expiry + CLOCK_TOLERANCE_SECONDS + 1), 'rejected');

	// Same at the other end, against the token's `nbf`.
	const notBefore = 1767225600;

	assert.equal(at(notBefore - CLOCK_TOLERANCE_SECONDS + 1), 'valid');
	assert.equal(at(notBefore - CLOCK_TOLERANCE_SECONDS - 1), 'rejected');
});

test('the declared clock tolerance is a small, positive number of seconds', () => {
	// Session tokens live about a minute. A tolerance that grew to the same order
	// of magnitude would make "expired" mean nothing, and a negative one would
	// reject tokens that are inside their own lifetime.
	assert.ok(CLOCK_TOLERANCE_SECONDS > 0);
	assert.ok(CLOCK_TOLERANCE_SECONDS <= 30);
});

/*
 * Hostile input never escapes as an exception.
 */

test('no input makes the verifier throw', () => {
	const hostile = [
		undefined,
		'',
		'   ',
		'.',
		'..',
		'a.b',
		'a.b.c.d',
		'not base64.at all.here',
		'eyJhbGciOiJIUzI1NiJ9..',
		'.eyJhbGciOiJIUzI1NiJ9.',
		'$'.repeat(4096),
		' ',
		vector('valid').token?.toUpperCase(),
	];

	for (const candidate of hostile) {
		assert.doesNotThrow(() => {
			const result = verifySessionToken(candidate, vectors.secret, undefined, OPTIONS);

			assert.equal(result.outcome, 'rejected', `${String(candidate)} was accepted`);
		}, `${String(candidate)} threw`);
	}
});

test('a token claiming an expiry no date can represent is refused, not crashed on', () => {
	// `new Date(n * 1000).toISOString()` throws outside the range dates can
	// represent, and this function never throws. The claim is refused as
	// malformed instead.
	const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }), 'utf8').toString('base64url');
	const payload = Buffer.from(
		JSON.stringify({
			iss: 'https://factuarea-dev.myshopify.com/admin',
			dest: 'https://factuarea-dev.myshopify.com',
			aud: vectors.clientId,
			exp: Number.MAX_SAFE_INTEGER,
			nbf: 0,
		}),
		'utf8',
	).toString('base64url');

	// Signed with a deliberately wrong digest: the point is that the claim shape
	// is refused without an exception, and a token that never verifies cannot be
	// mistaken for one this fixture blesses.
	const result = verifySessionToken(`${header}.${payload}.${'A'.repeat(43)}`, vectors.secret, undefined, OPTIONS);

	assert.equal(result.outcome, 'rejected');
});

/*
 * The Authorization header reader.
 */

test('the bearer value is read out of an Authorization header', () => {
	const token = vector('valid').token;

	assert.equal(
		readSessionTokenFromAuthorizationHeader(`${SESSION_TOKEN_AUTHORIZATION_SCHEME} ${token}`),
		token,
	);
});

test('the scheme is matched case-insensitively, as the HTTP specification says', () => {
	const token = vector('valid').token;

	assert.equal(readSessionTokenFromAuthorizationHeader(`bearer ${token}`), token);
	assert.equal(readSessionTokenFromAuthorizationHeader(`BEARER ${token}`), token);
});

test('a header that carries no bearer value reads as no token at all', () => {
	for (const headerValue of [
		undefined,
		'',
		'Bearer',
		'Bearer ',
		'Bearer    ',
		'Basic dXNlcjpwYXNz',
		'Token abc',
	]) {
		assert.equal(
			readSessionTokenFromAuthorizationHeader(headerValue),
			undefined,
			`${String(headerValue)} was read as a token`,
		);
	}
});

test('a header with no bearer value and the absent outcome are the same event', () => {
	const result = verifySessionToken(
		readSessionTokenFromAuthorizationHeader('Basic dXNlcjpwYXNz'),
		vectors.secret,
		undefined,
		OPTIONS,
	);

	assert.deepEqual(result, { outcome: 'rejected', reason: 'absent' });
});
