import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { join, relative, sep } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { SignatureVerificationResult } from '../src/contract/types.js';
import { verifyWebhookSignature, WEBHOOK_DIGEST_BYTES } from '../src/security/webhookSignature.js';
import {
	MAX_WEBHOOK_BODY_BYTES,
	readRawBody,
	WebhookBodyAlreadyDecoded,
	WebhookBodyTooLarge,
} from '../src/webhooks/rawBody.js';

/**
 * Phase 3: the webhook signature scheme, the raw-body reader, and the sweep that
 * keeps the reader the only one.
 *
 * The vectors come from `test/vectors/webhook-signature.json` and were computed
 * once with `node:crypto` by a throwaway script. This file NEVER recomputes
 * them: a vector produced by the function under test proves only that the
 * function agrees with itself, and it would go on agreeing after someone swapped
 * base64 for hex between this scheme and the browser-request one.
 */

type Outcome = SignatureVerificationResult['outcome'];

const OUTCOMES: readonly Outcome[] = ['valid', 'invalid', 'absent', 'unreadable'];

interface SignatureVector {
	readonly name: string;
	readonly why: string;
	readonly body: string;
	readonly signature: string | null;
	readonly outcome: Outcome;
}

interface ReserializationVector extends SignatureVector {
	readonly reserialized: string;
}

interface VectorFile {
	readonly secret: string;
	readonly cases: readonly SignatureVector[];
	readonly reserializationCases: readonly ReserializationVector[];
}

/**
 * The vectors live next to this file and the build copies every non-`.ts` file
 * of `test/` into `dist/test/`, so the specifier below is the same before and
 * after compilation. Read with `node:fs` rather than imported: a JSON module
 * import needs an import attribute and is still warned about as experimental on
 * the oldest runtime `engines` allows.
 */
const VECTOR_FILE = fileURLToPath(new URL('./vectors/webhook-signature.json', import.meta.url));

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(source: Record<string, unknown>, key: string, where: string): string {
	const value = source[key];
	if (typeof value !== 'string') {
		assert.fail(`${where}: "${key}" must be a string, found ${typeof value}`);
	}
	return value;
}

function readSignature(source: Record<string, unknown>, where: string): string | null {
	const value = source['signature'];
	if (value !== null && typeof value !== 'string') {
		assert.fail(`${where}: "signature" must be a string or null, found ${typeof value}`);
	}
	return value;
}

function readOutcome(source: Record<string, unknown>, where: string): Outcome {
	const value = readString(source, 'outcome', where);
	for (const candidate of OUTCOMES) {
		if (candidate === value) {
			return candidate;
		}
	}
	assert.fail(`${where}: "${value}" is not one of the four declared outcomes`);
}

function readObjectList(source: Record<string, unknown>, key: string): readonly Record<string, unknown>[] {
	const value = source[key];
	if (!Array.isArray(value)) {
		assert.fail(`vector file: "${key}" must be an array`);
	}
	const raw: readonly unknown[] = value;
	const entries: Record<string, unknown>[] = [];
	for (const [index, entry] of raw.entries()) {
		if (!isRecord(entry)) {
			assert.fail(`vector file: ${key}[${index}] must be an object`);
		}
		entries.push(entry);
	}
	return entries;
}

function loadVectors(): VectorFile {
	const parsed: unknown = JSON.parse(readFileSync(VECTOR_FILE, 'utf8'));
	if (!isRecord(parsed)) {
		assert.fail('vector file: the top level must be an object');
	}

	const cases = readObjectList(parsed, 'cases').map((entry, index): SignatureVector => {
		const where = `cases[${index}]`;
		return {
			name: readString(entry, 'name', where),
			why: readString(entry, 'why', where),
			body: readString(entry, 'body', where),
			signature: readSignature(entry, where),
			outcome: readOutcome(entry, where),
		};
	});

	const reserializationCases = readObjectList(parsed, 'reserializationCases').map(
		(entry, index): ReserializationVector => {
			const where = `reserializationCases[${index}]`;
			return {
				name: readString(entry, 'name', where),
				why: readString(entry, 'why', where),
				body: readString(entry, 'body', where),
				signature: readSignature(entry, where),
				outcome: readOutcome(entry, where),
				reserialized: readString(entry, 'reserialized', where),
			};
		},
	);

	return { secret: readString(parsed, 'secret', 'vector file'), cases, reserializationCases };
}

const vectors = loadVectors();

test('the vector file was actually loaded and covers all four outcomes', () => {
	// A suite whose fixtures silently vanished — a build that stopped copying
	// non-`.ts` files, a rename — would otherwise iterate an empty list and pass
	// without having verified a single signature.
	assert.ok(vectors.cases.length >= 8, `only ${vectors.cases.length} signature vectors were loaded`);
	assert.ok(vectors.reserializationCases.length >= 2, 'the re-serialisation vectors are missing');
	assert.ok(vectors.secret.length > 0, 'the vector file carries no secret');

	const covered = new Set(vectors.cases.map((vector) => vector.outcome));
	for (const outcome of OUTCOMES) {
		assert.ok(covered.has(outcome), `no vector exercises the "${outcome}" outcome`);
	}
});

test('every golden vector produces the outcome it declares', () => {
	for (const vector of vectors.cases) {
		const result = verifyWebhookSignature(
			Buffer.from(vector.body, 'utf8'),
			vector.signature ?? undefined,
			vectors.secret,
		);

		assert.equal(result.outcome, vector.outcome, `${vector.name}: ${vector.why}`);
	}
});

test('a valid signature stops being valid under a different secret', () => {
	const valid = vectors.cases.find((vector) => vector.outcome === 'valid');
	assert.ok(valid !== undefined, 'no valid vector to work from');

	const result = verifyWebhookSignature(
		Buffer.from(valid.body, 'utf8'),
		valid.signature ?? undefined,
		`${vectors.secret}-rotated`,
	);

	assert.equal(result.outcome, 'invalid');
});

test('the digest length this scheme expects is the SHA-256 one', () => {
	assert.equal(WEBHOOK_DIGEST_BYTES, 32);
});

/**
 * The assertion phase 3 exists for.
 *
 * If anyone verifies over the parsed and re-serialised body instead of over the
 * received bytes, THIS is what goes red — and nothing else would. The two
 * directions are asserted together on purpose: "the raw bytes verify" alone
 * would still pass for an implementation that re-serialises, whenever the body
 * happens to survive the round trip unchanged.
 */
test('verifying over the re-serialised body fails where the received bytes verify', () => {
	for (const vector of vectors.reserializationCases) {
		const signature = vector.signature ?? undefined;

		// The premise of the vector, measured on this runtime rather than asserted
		// in a comment: re-serialising really does change the bytes, and really
		// does not change the meaning.
		assert.equal(
			JSON.stringify(JSON.parse(vector.body)),
			vector.reserialized,
			`${vector.name}: the recorded re-serialisation is not what this runtime produces`,
		);
		assert.notEqual(vector.reserialized, vector.body, `${vector.name}: the bytes did not change`);
		assert.deepEqual(
			JSON.parse(vector.reserialized),
			JSON.parse(vector.body),
			`${vector.name}: the two forms no longer mean the same thing`,
		);

		const overReceivedBytes = verifyWebhookSignature(Buffer.from(vector.body, 'utf8'), signature, vectors.secret);
		assert.equal(overReceivedBytes.outcome, 'valid', `${vector.name}: the received bytes must verify`);

		const overReserialized = verifyWebhookSignature(
			Buffer.from(vector.reserialized, 'utf8'),
			signature,
			vectors.secret,
		);
		assert.equal(
			overReserialized.outcome,
			'invalid',
			`${vector.name}: the re-serialised body must NOT verify — ${vector.why}`,
		);
	}
});

test('hostile input never throws, whatever shape it arrives in', () => {
	const bodies: readonly Buffer[] = [
		Buffer.alloc(0),
		Buffer.from('{}', 'utf8'),
		Buffer.from([0x00, 0xff, 0xfe, 0x80]),
		Buffer.from('café ñandú', 'utf8'),
	];
	const headers: readonly (string | undefined)[] = [
		undefined,
		'',
		'   ',
		'=',
		'====',
		'A'.repeat(43) + '=',
		'-'.repeat(43) + '=',
		' '.repeat(44),
		'a'.repeat(100000),
	];

	for (const body of bodies) {
		for (const header of headers) {
			const result = verifyWebhookSignature(body, header, vectors.secret);
			assert.ok(
				OUTCOMES.includes(result.outcome),
				`header ${String(header).slice(0, 40)} produced ${result.outcome}`,
			);
			assert.notEqual(result.outcome, 'valid', 'none of these headers may authorise anything');
		}
	}
});

// --------------------------------------------------------------------------
// The raw-body reader
// --------------------------------------------------------------------------

/**
 * Ceiling for every test that waits on the reader to settle.
 *
 * A reader that never resolves — a listener attached to the wrong event, a
 * rejection path that forgets to reject — would otherwise hang the suite
 * forever instead of failing it. A hung job reads as broken infrastructure and
 * gets retried; a red one gets fixed. Five seconds is orders of magnitude more
 * than any of these in-memory streams needs.
 */
const STREAM_TEST_TIMEOUT_MS = 5_000;

/** An incoming request that yields the given byte chunks and then ends. */
function incomingBytes(chunks: readonly Buffer[]): IncomingMessage {
	const stream = new Readable({ read(): void {} });
	for (const chunk of chunks) {
		stream.push(chunk);
	}
	stream.push(null);
	return stream as unknown as IncomingMessage;
}

/**
 * An incoming request that yields TEXT, which is what a stream looks like once
 * something upstream has decoded it. Exactly the mistake the reader refuses.
 */
function incomingText(text: string): IncomingMessage {
	const stream = new Readable({ read(): void {} });
	stream.setEncoding('utf8');
	stream.push(Buffer.from(text, 'utf8'));
	stream.push(null);
	return stream as unknown as IncomingMessage;
}

test('the reader returns the bytes exactly as they arrived, across chunk boundaries', { timeout: STREAM_TEST_TIMEOUT_MS }, async () => {
	const body = Buffer.from('{"note":"café","total":1.50,"b": 1, "a": 2}', 'utf8');

	// Split in the middle of the two-byte `é`. A reader that decoded chunk by
	// chunk would produce a replacement character here and a signature that never
	// matches, with nothing reporting why.
	const split = body.indexOf(Buffer.from('é', 'utf8')) + 1;
	assert.ok(split > 1 && split < body.byteLength, 'the fixture must split a multi-byte character');

	const received = await readRawBody(incomingBytes([body.subarray(0, split), body.subarray(split)]));

	assert.ok(received.equals(body), 'the reassembled body differs from the bytes sent');
	assert.equal(received.toString('utf8'), body.toString('utf8'));
});

test('an empty body reads as an empty buffer and not as a failure', { timeout: STREAM_TEST_TIMEOUT_MS }, async () => {
	const received = await readRawBody(incomingBytes([]));

	assert.equal(received.byteLength, 0);
});

test('a body read through the reader still verifies against its golden signature', { timeout: STREAM_TEST_TIMEOUT_MS }, async () => {
	const valid = vectors.cases.find((vector) => vector.outcome === 'valid');
	assert.ok(valid !== undefined, 'no valid vector to work from');

	const body = Buffer.from(valid.body, 'utf8');
	const received = await readRawBody(incomingBytes([body.subarray(0, 10), body.subarray(10)]));
	const result = verifyWebhookSignature(received, valid.signature ?? undefined, vectors.secret);

	assert.equal(result.outcome, 'valid');
});

test('a body of exactly the limit is accepted', { timeout: STREAM_TEST_TIMEOUT_MS }, async () => {
	const body = Buffer.alloc(MAX_WEBHOOK_BODY_BYTES, 0x61);

	const received = await readRawBody(incomingBytes([body]));

	assert.equal(received.byteLength, MAX_WEBHOOK_BODY_BYTES);
});

test('a body one byte over the limit is refused, and refused as too large', { timeout: STREAM_TEST_TIMEOUT_MS }, async () => {
	const half = Math.floor(MAX_WEBHOOK_BODY_BYTES / 2);
	const chunks = [
		Buffer.alloc(half, 0x61),
		Buffer.alloc(half, 0x62),
		Buffer.alloc(MAX_WEBHOOK_BODY_BYTES - 2 * half + 1, 0x63),
	];

	await assert.rejects(readRawBody(incomingBytes(chunks)), (error: unknown) => {
		assert.ok(error instanceof WebhookBodyTooLarge, `expected WebhookBodyTooLarge, got ${String(error)}`);
		assert.equal(error.limitBytes, MAX_WEBHOOK_BODY_BYTES);
		assert.ok(error.message.includes(String(MAX_WEBHOOK_BODY_BYTES)), 'the message must name the limit');
		return true;
	});
});

test('a stream that yields text instead of bytes is refused, not re-encoded', { timeout: STREAM_TEST_TIMEOUT_MS }, async () => {
	await assert.rejects(readRawBody(incomingText('{"b": 1, "a": 2}')), (error: unknown) => {
		assert.ok(error instanceof WebhookBodyAlreadyDecoded, `expected WebhookBodyAlreadyDecoded, got ${String(error)}`);
		return true;
	});
});

test('a stream that fails mid-body rejects instead of returning a truncated body', { timeout: STREAM_TEST_TIMEOUT_MS }, async () => {
	const stream = new Readable({ read(): void {} });
	stream.push(Buffer.from('{"shop_id":5483', 'utf8'));

	const pending = readRawBody(stream as unknown as IncomingMessage);
	stream.destroy(new Error('connection reset'));

	await assert.rejects(pending, (error: unknown) => {
		assert.ok(error instanceof Error);
		return true;
	});
});

test('a connection closed before the body ends rejects instead of resolving short', { timeout: STREAM_TEST_TIMEOUT_MS }, async () => {
	const stream = new Readable({ read(): void {} });
	stream.push(Buffer.from('{"shop_id":5483', 'utf8'));

	const pending = readRawBody(stream as unknown as IncomingMessage);
	stream.destroy();

	await assert.rejects(pending, (error: unknown) => {
		assert.ok(error instanceof Error);
		assert.ok(
			error.message.includes('closed before'),
			`the truncation must be named, message was: ${error.message}`,
		);
		return true;
	});
});

// --------------------------------------------------------------------------
// The sweep: `rawBody.ts` is the only piece that reads a request body
// --------------------------------------------------------------------------

/**
 * The file allowed to read the request body, relative to the repository root and
 * spelled with forward slashes on every platform.
 */
const RAW_BODY_READER = 'src/webhooks/rawBody.ts';

interface BodyReadingPattern {
	readonly name: string;
	readonly pattern: RegExp;
	readonly reason: string;
}

/**
 * The forms in which a module reads a request body on its own.
 *
 * Enumerated rather than approximated, and each with the reason it is here. A
 * sweep that guessed by name ("anything called `*Body*`") would bless in silence
 * every future spelling that did not match, which is the mechanism by which a
 * phantom guardrail is born.
 *
 * The two request spellings (`req`, `request`, `incoming`) are the ones this
 * repository uses; the reader itself is exempt, and it is the only exemption.
 */
const BODY_READING_PATTERNS: readonly BodyReadingPattern[] = [
	{
		name: "stream 'data' listener",
		pattern: /\.on\(\s*['"]data['"]/,
		reason:
			'Consuming the stream anywhere else leaves the raw-body reader with nothing to read, and the signature ' +
			'then verifies over an empty or partial body.',
	},
	{
		name: 'async iteration over the request',
		pattern: /for\s+await\s*\(\s*(?:const|let|var)\s+[A-Za-z_$][\w$]*\s+of\s+(?:req|request|incoming)\b/,
		reason: 'Same consumption of the stream, spelled with an async iterator instead of a listener.',
	},
	{
		name: 'setEncoding on the stream',
		pattern: /\.setEncoding\s*\(/,
		reason:
			'Decoding turns the bytes Shopify signed into text. Re-encoding that text is usually byte-identical and ' +
			'occasionally is not, and the occasional case is a signature that fails for no discoverable reason.',
	},
	{
		name: 'a parsed body hung off the request',
		pattern: /\b(?:req|request|incoming)\.body\b/,
		reason:
			'A `body` property on the request means a middleware parsed it. The original bytes are gone by then and ' +
			'nothing reports it: the receivers just answer 401 to every notice, including the reviewer probe.',
	},
	{
		name: 'JSON.parse applied to the request',
		pattern: /JSON\.parse\(\s*(?:await\s+)?(?:req|request|incoming)\b/,
		reason: 'Parsing the request before authorising it is the same loss, taken one step further.',
	},
];

/**
 * Files exempted from the sweep, `reason => paths`.
 *
 * EMPTY, and the only correct state for it. The reader itself is not listed here
 * because it is not an exception to the rule — it IS the rule, and it is
 * excluded by identity above. Anything else that reads a request body is a
 * defect to fix, not an entry to add: moving real debt into an allowlist is
 * precisely what this sweep exists to prevent.
 */
const SWEEP_ALLOWLIST: Readonly<Record<string, readonly string[]>> = {};

function repositoryRoot(): string {
	// This file runs compiled, from `dist/test/`, so the repository root is two
	// levels up. The `.ts` sources of `src/` do not exist under `dist/`, which is
	// why the sweep reads the originals from the root rather than its neighbours.
	const root = fileURLToPath(new URL('../../', import.meta.url));

	assert.ok(
		existsSync(join(root, 'package.json')),
		`the sweep resolved the repository root to ${root}, which holds no package.json; ` +
			'it assumes this test runs from dist/test/ — see package.json "test"',
	);

	return root;
}

function collectSources(directory: string, root: string, found: string[]): void {
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		const absolute = join(directory, entry.name);
		if (entry.isDirectory()) {
			collectSources(absolute, root, found);
			continue;
		}
		if (entry.isFile() && absolute.endsWith('.ts')) {
			found.push(relative(root, absolute).split(sep).join('/'));
		}
	}
}

test('no module other than the raw-body reader reads a request body', () => {
	const root = repositoryRoot();
	const sources: string[] = [];
	collectSources(join(root, 'src'), root, sources);
	sources.sort();

	assert.ok(sources.length > 0, 'the sweep found no source files, so it measured nothing');
	assert.ok(sources.includes(RAW_BODY_READER), `${RAW_BODY_READER} is missing, so this sweep has no subject`);

	const findings: string[] = [];
	const readerFindings: string[] = [];

	for (const path of sources) {
		const lines = readFileSync(join(root, path), 'utf8').split('\n');
		for (const [index, line] of lines.entries()) {
			for (const { name, pattern } of BODY_READING_PATTERNS) {
				if (!pattern.test(line)) {
					continue;
				}
				const finding = `${path}:${index + 1} [${name}]`;
				if (path === RAW_BODY_READER) {
					readerFindings.push(finding);
				} else {
					findings.push(finding);
				}
			}
		}
	}

	// Non-vacuity. If the reader stopped reading the body — deleted, rewritten,
	// renamed — every file would come out clean and this sweep would go green
	// while measuring nothing at all.
	assert.ok(
		readerFindings.length > 0,
		`${RAW_BODY_READER} matches none of the ${BODY_READING_PATTERNS.length} body-reading patterns, so either it ` +
			'stopped reading the body or the patterns stopped describing how a body is read',
	);

	const allowed = new Set(Object.values(SWEEP_ALLOWLIST).flat());
	const undeclared = findings.filter((finding) => !allowed.has(finding));

	assert.deepEqual(
		undeclared,
		[],
		'These modules read the request body themselves. Route them through readRawBody() instead:\n' +
			undeclared.map((finding) => `  - ${finding}`).join('\n') +
			'\n\nWhy it matters:\n' +
			BODY_READING_PATTERNS.map(({ name, reason }) => `  - ${name}: ${reason}`).join('\n'),
	);

	const stale = [...allowed].filter((entry) => !findings.includes(entry));
	assert.deepEqual(
		stale,
		[],
		`These allowlist entries no longer match anything and must be removed: ${stale.join(', ')}`,
	);
});
