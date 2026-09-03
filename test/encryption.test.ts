import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ConfigurationIncomplete } from '../src/contract/errors.js';
import {
	decryptToken,
	encryptToken,
	TOKEN_CIPHER_ALGORITHM,
	TOKEN_CIPHER_SCHEME,
	TOKEN_IV_BYTES,
	TOKEN_TAG_BYTES,
	TokenCipherError,
} from '../src/sessions/encryption.js';

/**
 * Phase 6: encryption at rest for a store's access token.
 *
 * Three claims are being pinned here, and they are the three the Protected
 * Customer Data dossier makes about encryption at rest:
 *
 *   1. what is stored is not readable without the key;
 *   2. a stored value that was altered does not decrypt to anything — it fails,
 *      which is what distinguishes an authenticated cipher from a reversible
 *      encoding;
 *   3. neither the key nor the plaintext appears in what gets stored.
 *
 * There are no golden vectors in this file and there should not be: the
 * initialisation vector is random per call, so every ciphertext is different by
 * design, and a frozen vector would only prove that a fixed IV had crept in. What
 * is checked instead is the SHAPE of the output and the BEHAVIOUR of the round
 * trip, both against values this file did not compute with the function under
 * test.
 */

/** A key of the exact declared shape. Invented for this file; it protects nothing real. */
const KEY = '3f8b1c9d2e4a6075b8d3f1e0a9c7b5d4e2f0a8c6b4d2e0f8a6c4b2d0e8f6a4c2';

/** A different one, of the same shape, for the wrong-key case. */
const OTHER_KEY = 'a1b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4d5e6f708192a3b4c5d6e7f809';

/** Shaped like a real Shopify offline access token, and just as much of a secret. */
const TOKEN = 'shpat_invented_for_tests_not_a_real_token';

/** The segments of a ciphertext produced by this module. */
function segmentsOf(ciphertext: string): readonly string[] {
	return ciphertext.split('.');
}

/** Replaces one base64url character with a different, valid one. */
function flipOneCharacter(segment: string): string {
	const first = segment.charAt(0);
	const replacement = first === 'A' ? 'B' : 'A';

	return `${replacement}${segment.slice(1)}`;
}

/** Rebuilds a ciphertext with one segment replaced. */
function withSegment(ciphertext: string, index: number, value: string): string {
	const segments = [...segmentsOf(ciphertext)];
	segments[index] = value;

	return segments.join('.');
}

test('a token survives a round trip through the cipher unchanged', () => {
	assert.equal(decryptToken(encryptToken(TOKEN, KEY), KEY), TOKEN);
});

test('what gets stored is not the token, in any encoding', () => {
	const ciphertext = encryptToken(TOKEN, KEY);

	assert.notEqual(ciphertext, TOKEN);
	assert.ok(!ciphertext.includes(TOKEN), 'the token appears verbatim in what would be written to disk');
	assert.ok(
		!ciphertext.includes(Buffer.from(TOKEN, 'utf8').toString('base64url')),
		'the token appears base64url-encoded rather than encrypted',
	);
	assert.ok(
		!ciphertext.includes('shpat_'),
		'the recognisable prefix of a Shopify access token survives into the stored value',
	);
});

test('the key does not appear in what gets stored, in any encoding', () => {
	const ciphertext = encryptToken(TOKEN, KEY);

	assert.ok(!ciphertext.includes(KEY), 'the encryption key appears verbatim in the ciphertext');
	assert.ok(
		!ciphertext.includes(Buffer.from(KEY, 'hex').toString('base64url')),
		'the encryption key appears base64url-encoded in the ciphertext',
	);

	// Any run of the key long enough to be worth having. A whole-string check
	// would miss a partial leak, which is exactly the shape a truncation bug
	// takes.
	for (let start = 0; start + 16 <= KEY.length; start += 1) {
		const fragment = KEY.slice(start, start + 16);

		assert.ok(!ciphertext.includes(fragment), `a 16-character fragment of the key leaked: offset ${start}`);
	}
});

test('the stored value is unreadable without the key', () => {
	const ciphertext = encryptToken(TOKEN, KEY);

	assert.throws(() => decryptToken(ciphertext, OTHER_KEY), TokenCipherError);
});

test('the same token encrypts differently every time', () => {
	const first = encryptToken(TOKEN, KEY);
	const second = encryptToken(TOKEN, KEY);

	assert.notEqual(first, second, 'two encryptions are identical, so the initialisation vector is not random');
	assert.equal(decryptToken(first, KEY), TOKEN);
	assert.equal(decryptToken(second, KEY), TOKEN);
});

test('the ciphertext carries its scheme, a 12-byte IV and a 16-byte tag', () => {
	const segments = segmentsOf(encryptToken(TOKEN, KEY));

	assert.equal(segments.length, 4);
	assert.equal(segments[0], TOKEN_CIPHER_SCHEME);
	assert.equal(TOKEN_CIPHER_ALGORITHM, 'aes-256-gcm');
	assert.equal(Buffer.from(segments[1] ?? '', 'base64url').byteLength, TOKEN_IV_BYTES);
	assert.equal(Buffer.from(segments[2] ?? '', 'base64url').byteLength, TOKEN_TAG_BYTES);

	for (const segment of segments.slice(1)) {
		assert.match(segment, /^[A-Za-z0-9_-]*$/, 'a segment is not unpadded base64url');
	}
});

test('an altered ciphertext body does not decrypt', () => {
	const ciphertext = encryptToken(TOKEN, KEY);
	const body = segmentsOf(ciphertext)[3] ?? '';

	assert.throws(() => decryptToken(withSegment(ciphertext, 3, flipOneCharacter(body)), KEY), TokenCipherError);
});

test('an altered authentication tag does not decrypt', () => {
	const ciphertext = encryptToken(TOKEN, KEY);
	const tag = segmentsOf(ciphertext)[2] ?? '';

	assert.throws(() => decryptToken(withSegment(ciphertext, 2, flipOneCharacter(tag)), KEY), TokenCipherError);
});

test('an altered initialisation vector does not decrypt', () => {
	const ciphertext = encryptToken(TOKEN, KEY);
	const iv = segmentsOf(ciphertext)[1] ?? '';

	assert.throws(() => decryptToken(withSegment(ciphertext, 1, flipOneCharacter(iv)), KEY), TokenCipherError);
});

test('a truncated initialisation vector or tag is refused before it reaches the cipher', () => {
	const ciphertext = encryptToken(TOKEN, KEY);
	const iv = segmentsOf(ciphertext)[1] ?? '';
	const tag = segmentsOf(ciphertext)[2] ?? '';

	assert.throws(() => decryptToken(withSegment(ciphertext, 1, iv.slice(0, 8)), KEY), TokenCipherError);
	assert.throws(() => decryptToken(withSegment(ciphertext, 2, tag.slice(0, 8)), KEY), TokenCipherError);
});

test('a value of an unknown scheme, or of the wrong shape, does not decrypt', () => {
	const ciphertext = encryptToken(TOKEN, KEY);

	for (const malformed of [
		'',
		TOKEN,
		withSegment(ciphertext, 0, 'v2'),
		segmentsOf(ciphertext).slice(0, 3).join('.'),
		`${ciphertext}.extra`,
	]) {
		assert.throws(() => decryptToken(malformed, KEY), TokenCipherError, `accepted a malformed value: ${malformed}`);
	}
});

test('a segment of junk is rejected rather than leniently decoded', () => {
	const ciphertext = encryptToken(TOKEN, KEY);

	// `Buffer.from(value, 'base64url')` skips characters outside the alphabet, so
	// without the strict re-encode check this would decode to *something*.
	assert.throws(() => decryptToken(withSegment(ciphertext, 1, '!!!!not base64!!!!'), KEY), TokenCipherError);
});

test('encrypting nothing is refused instead of storing an empty credential', () => {
	assert.throws(() => encryptToken('', KEY), TokenCipherError);
});

test('a key of the wrong shape stops the operation and names the configuration key', () => {
	const ciphertext = encryptToken(TOKEN, KEY);

	for (const badKey of ['', 'not-hex', KEY.slice(0, 62), `${KEY}ff`, KEY.toUpperCase()]) {
		for (const call of [(): unknown => encryptToken(TOKEN, badKey), (): unknown => decryptToken(ciphertext, badKey)]) {
			assert.throws(
				call,
				(error: unknown) => {
					assert.ok(error instanceof ConfigurationIncomplete);
					assert.equal(error.key, 'SESSION_ENCRYPTION_KEY');

					return true;
				},
				`a key of shape "${badKey}" was accepted`,
			);
		}
	}
});

test('no message this module raises carries the key, the token or the ciphertext', () => {
	const ciphertext = encryptToken(TOKEN, KEY);

	const messages: string[] = [];

	const collect = (call: () => unknown): void => {
		try {
			call();
			assert.fail('the call was expected to fail');
		} catch (error) {
			assert.ok(error instanceof Error);
			messages.push(error.message);
		}
	};

	collect(() => decryptToken(ciphertext, OTHER_KEY));
	collect(() => decryptToken('garbage', KEY));
	collect(() => encryptToken('', KEY));
	collect(() => encryptToken(TOKEN, 'not-hex'));
	collect(() => decryptToken(ciphertext, 'not-hex'));

	assert.ok(messages.length > 0);

	for (const message of messages) {
		assert.ok(!message.includes(KEY), 'a message carries the encryption key');
		assert.ok(!message.includes(OTHER_KEY), 'a message carries an encryption key');
		assert.ok(!message.includes(TOKEN), 'a message carries the access token');
		assert.ok(!message.includes(ciphertext), 'a message carries the stored ciphertext');
		assert.ok(!message.includes('shpat_'), 'a message carries a fragment of the access token');

		// Every message says what to do next, which is what makes it worth having
		// in a log at all.
		assert.ok(message.length > 80, `a message is too short to say what to do next: ${message}`);
	}
});

test('a long token and a token with non-ASCII characters both round-trip', () => {
	const long = `shpat_${'a1b2c3d4'.repeat(64)}`;

	// Shopify tokens are ASCII, but the cipher is told the plaintext is UTF-8 and
	// a multi-byte character is what catches a byte-length assumption made
	// somewhere between `update` and `toString`.
	const multiByte = 'shpat_αβγ-日本語-\u{1f512}';

	assert.equal(decryptToken(encryptToken(long, KEY), KEY), long);
	assert.equal(decryptToken(encryptToken(multiByte, KEY), KEY), multiByte);
});
