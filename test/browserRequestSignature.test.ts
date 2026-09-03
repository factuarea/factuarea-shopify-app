import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { BROWSER_SIGNATURE_PARAMETER } from '../src/contract/constants.js';
import type { SignatureVerificationResult } from '../src/contract/types.js';
import { verifyBrowserRequestSignature } from '../src/security/browserRequestSignature.js';

/**
 * The vectors are read from disk, not imported.
 *
 * `npm run build` copies every non-`.ts` file of `test/` into `dist/test/`, so
 * this relative specifier resolves to the same file whether it is read from the
 * source tree or from the compiled one — which is what lets `npm test` run the
 * compiled suite without a second copy of the fixture living somewhere else.
 *
 * Reading rather than importing also keeps the fixture out of the type system on
 * purpose: its shape is checked below, at runtime, so a vectors file that has
 * been emptied or malformed FAILS instead of silently contributing zero cases.
 */
const VECTORS_PATH = new URL('./vectors/browser-request-signature.json', import.meta.url);

interface SignatureVector {
	readonly name: string;
	readonly description: string;
	readonly expected: SignatureVerificationResult['outcome'];
	readonly query: Readonly<Record<string, string>>;
}

interface VectorFile {
	readonly secret: string;
	readonly cases: readonly SignatureVector[];
}

const OUTCOMES: readonly SignatureVerificationResult['outcome'][] = ['valid', 'invalid', 'absent', 'unreadable'];

function loadVectors(): VectorFile {
	const parsed: unknown = JSON.parse(readFileSync(VECTORS_PATH, 'utf8'));

	assert.ok(parsed !== null && typeof parsed === 'object', 'the vectors file is not a JSON object');

	const { secret, cases } = parsed as { secret?: unknown; cases?: unknown };

	assert.equal(typeof secret, 'string', 'the vectors file declares no secret');
	assert.ok(Array.isArray(cases), 'the vectors file declares no cases');
	assert.ok(cases.length > 0, 'the vectors file declares zero cases, so the suite would pass by not looking');

	for (const entry of cases) {
		assert.ok(entry !== null && typeof entry === 'object', 'a vector is not an object');

		const vector = entry as Partial<SignatureVector>;

		assert.equal(typeof vector.name, 'string', 'a vector has no name');
		assert.equal(typeof vector.description, 'string', `${String(vector.name)} has no description`);
		assert.ok(
			OUTCOMES.includes(vector.expected as SignatureVerificationResult['outcome']),
			`${String(vector.name)} expects an outcome that is not one of the four`,
		);
		assert.ok(
			vector.query !== null && typeof vector.query === 'object',
			`${String(vector.name)} carries no query`,
		);

		for (const [key, value] of Object.entries(vector.query as Record<string, unknown>)) {
			assert.equal(typeof value, 'string', `${String(vector.name)} has a non-string value for ${key}`);
		}
	}

	return parsed as VectorFile;
}

const vectors = loadVectors();

/**
 * The vectors carry expected digests as constants; nothing here recomputes one.
 * A test that generated its expectation with the function under test would go on
 * passing with the two signature schemes swapped, which is the whole reason this
 * fixture exists (`design.md` D4).
 */
test('every golden vector produces the outcome it declares', () => {
	for (const vector of vectors.cases) {
		const result = verifyBrowserRequestSignature(vector.query, vectors.secret);

		assert.equal(result.outcome, vector.expected, `${vector.name}: ${vector.description}`);
	}
});

test('the fixture is not missing a case for any of the four outcomes', () => {
	const covered = new Set(vectors.cases.map((vector) => vector.expected));

	assert.deepEqual([...covered].sort(), [...OUTCOMES].sort(), 'an outcome of the result type has no golden vector');
});

test('every vector has a distinct name', () => {
	const names = vectors.cases.map((vector) => vector.name);

	assert.equal(new Set(names).size, names.length, 'two vectors share a name');
});

/** Named lookup, so a vector renamed or deleted fails loudly instead of skipping. */
function vector(name: string): SignatureVector {
	const found = vectors.cases.find((candidate) => candidate.name === name);

	assert.ok(found !== undefined, `the vectors file no longer carries the case "${name}"`);

	return found;
}

test('a parameter added after signing invalidates the signature', () => {
	const signed = vector('valid-launch');
	const withExtra = vector('extra-parameter-added');

	// The two carry the SAME signature, so the only difference between a pass and
	// a rejection is the parameter that was appended. Sorting the query is not
	// tolerance for what it contains.
	assert.equal(
		withExtra.query[BROWSER_SIGNATURE_PARAMETER],
		signed.query[BROWSER_SIGNATURE_PARAMETER],
		'the fixture no longer isolates the added parameter: the two cases carry different signatures',
	);
	assert.equal(verifyBrowserRequestSignature(signed.query, vectors.secret).outcome, 'valid');
	assert.equal(verifyBrowserRequestSignature(withExtra.query, vectors.secret).outcome, 'invalid');
});

test('a parameter added to a valid launch at test time also invalidates it', () => {
	const signed = vector('valid-launch');

	// Same property as above, built here rather than read, so the guarantee does
	// not depend on the fixture continuing to carry that particular case.
	const result = verifyBrowserRequestSignature(
		{ ...signed.query, locale: 'es' },
		vectors.secret,
	);

	assert.equal(result.outcome, 'invalid');
});

test('reordering the parameters changes nothing, because they are sorted', () => {
	const signed = vector('valid-launch');
	const reordered = vector('reordered-parameters');

	assert.deepEqual(
		Object.keys(reordered.query).sort(),
		Object.keys(signed.query).sort(),
		'the fixture no longer isolates the ordering: the two cases carry different parameters',
	);
	assert.notDeepEqual(
		Object.keys(reordered.query),
		Object.keys(signed.query),
		'the reordered case is in the same order as the signed one, so it tests nothing',
	);
	assert.equal(verifyBrowserRequestSignature(reordered.query, vectors.secret).outcome, 'valid');
});

test('a valid signature does not verify against a different secret', () => {
	const signed = vector('valid-launch');

	const result = verifyBrowserRequestSignature(signed.query, `${vectors.secret}-rotated`);

	assert.equal(result.outcome, 'invalid');
});

test('an empty query carries no signature', () => {
	assert.equal(verifyBrowserRequestSignature({}, vectors.secret).outcome, 'absent');
});

test('a query that is nothing but a signature is compared, not skipped', () => {
	// The signed message is the empty string here. It still has a digest, and a
	// wrong value for it is a mismatch — never a pass by absence of material.
	const result = verifyBrowserRequestSignature(
		{ [BROWSER_SIGNATURE_PARAMETER]: '0'.repeat(64) },
		vectors.secret,
	);

	assert.equal(result.outcome, 'invalid');
});

test('the legacy signature parameter is excluded from the signed material', () => {
	const signed = vector('valid-launch');

	// `signature` is the older app-proxy parameter. This app does not serve that
	// traffic, but a request carrying both must not be signed over a message that
	// includes one of them, so its presence cannot change the outcome.
	const result = verifyBrowserRequestSignature(
		{ ...signed.query, signature: 'ffffffffffffffffffffffffffffffff' },
		vectors.secret,
	);

	assert.equal(result.outcome, 'valid');
});

test('a request signed only with the legacy parameter is absent, not valid', () => {
	const result = verifyBrowserRequestSignature(
		{ shop: 'factuarea-dev.myshopify.com', signature: 'ffffffffffffffffffffffffffffffff' },
		vectors.secret,
	);

	assert.equal(result.outcome, 'absent');
});

test('hostile input produces an outcome and never an exception', () => {
	const hostile: Readonly<Record<string, string>>[] = [
		{},
		{ [BROWSER_SIGNATURE_PARAMETER]: '' },
		{ [BROWSER_SIGNATURE_PARAMETER]: '../../etc/passwd' },
		{ [BROWSER_SIGNATURE_PARAMETER]: '0'.repeat(1024) },
		{ [BROWSER_SIGNATURE_PARAMETER]: '0'.repeat(64), '': '' },
		{ [BROWSER_SIGNATURE_PARAMETER]: '0'.repeat(64), 'a=b&c': '%&=' },
		{ [BROWSER_SIGNATURE_PARAMETER]: '0'.repeat(64), 'ñ': '€ \n' },
		{ [BROWSER_SIGNATURE_PARAMETER]: '0'.repeat(64), __proto__: 'x' },
	];

	for (const query of hostile) {
		const result = verifyBrowserRequestSignature(query, vectors.secret);

		assert.ok(OUTCOMES.includes(result.outcome), `unexpected outcome for ${JSON.stringify(query)}`);
		assert.notEqual(result.outcome, 'valid', `hostile input verified: ${JSON.stringify(query)}`);
	}
});

test('the verifier takes a query and a secret, and no encoding', () => {
	// The arity is asserted because the failure this guards against is a
	// refactor that generalises the two signature schemes into one
	// `verifyHmac(query, secret, encoding)`. Both call sites would keep passing
	// their own vectors with the encodings swapped, and nothing else in the suite
	// would notice (`design.md` D4).
	assert.equal(verifyBrowserRequestSignature.length, 2);
});
