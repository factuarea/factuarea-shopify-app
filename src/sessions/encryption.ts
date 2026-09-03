import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import { ConfigurationIncomplete } from '../contract/errors.js';

/**
 * Authenticated encryption of a store's Shopify access token.
 *
 * This is the whole of "encryption at rest" for this app, and it is one of the
 * seven points the Shopify Protected Customer Data (Level 2) review asks the app
 * to demonstrate. The dossier (`docs/PROTECTED-CUSTOMER-DATA.md`) answers that
 * point by pointing here, so what is written here has to be true rather than
 * reassuring.
 *
 *
 * ## THE PLAINTEXT TOKEN IS NEVER WRITTEN ANYWHERE. NOT ONCE.
 *
 * A store's access token grants read access to that merchant's orders and
 * customers for as long as the app stays installed — it has no expiry — so a
 * single copy of it outside this function's local scope is a leak that does not
 * heal on its own. It is therefore PROHIBITED, without exception, to put the
 * plaintext token, or any part of it:
 *
 *   - into a log line, at any level, including debug and including "temporarily
 *     while I work out what is happening";
 *   - into an exception message, an exception `cause`, or any property of a
 *     thrown value;
 *   - into an HTTP response, a rendered screen, or a diagnostic dump;
 *   - into a metric label, a trace attribute or a span name;
 *   - into a file other than the session record, where it goes ENCRYPTED and by
 *     way of `encryptToken` — never beside it, never as a backup copy.
 *
 * The same prohibition covers the key (`SESSION_ENCRYPTION_KEY`) and the
 * ciphertext, and the reason it covers the ciphertext too is that a ciphertext in
 * a log outlives the log rotation policy people assume protects it. The general
 * rule and the rest of its reasoning live in the docblock of
 * `../contract/errors.ts`; this paragraph is the part that applies to the one
 * value this module handles in the clear.
 *
 * Consequence for whoever debugs this: to find out whether a token is the one
 * Shopify holds, CALL Shopify with it (`src/admin/graphqlClient.ts` turns a
 * refusal into `CredentialRevoked`). Printing it proves nothing that the call
 * does not prove, and it hands over the store.
 *
 *
 * ## The scheme, and why the output carries a version
 *
 *     v1.<iv>.<tag>.<ciphertext>          all three segments base64url, unpadded
 *
 * AES-256-GCM (`aes-256-gcm`), a 12-byte random initialisation vector per call
 * and a 16-byte authentication tag. GCM is chosen over a plain block mode because
 * it AUTHENTICATES: a ciphertext altered by one bit fails `final()` instead of
 * decrypting to different bytes, so "the stored record was tampered with" is a
 * detected error and not a token that quietly stops working. The initialisation
 * vector is random per call and never reused, which is the one operational rule
 * GCM has and the one whose violation is silent.
 *
 * The `v1` prefix is the whole reason the format is a format and not just three
 * concatenated buffers. Key rotation and algorithm rotation both need to read
 * records written under the OLD scheme while writing the new one, and a version
 * tag is what lets `decryptToken` branch on what it is actually looking at rather
 * than guessing from lengths. It costs three characters per record.
 *
 *
 * ## The key comes from the configuration, and never from the store
 *
 * `keyHex` is `SESSION_ENCRYPTION_KEY`, validated at startup by
 * `../config/env.ts` and handed in by the caller. It is NEVER read from the
 * session store, never derived from anything the store holds, and never written
 * into a session record: a key kept next to what it encrypts is an encoding, not
 * encryption, and the "the key lives outside the store" half of the dossier
 * answer is exactly what that would make false.
 */

/** The one scheme this module writes today. Present in every ciphertext it produces. */
export const TOKEN_CIPHER_SCHEME = 'v1';

/** Authenticated cipher of the `v1` scheme. */
export const TOKEN_CIPHER_ALGORITHM = 'aes-256-gcm';

/** Initialisation vector length, in bytes. 12 is the size GCM is specified for. */
export const TOKEN_IV_BYTES = 12;

/** Authentication tag length, in bytes. The full tag; truncating it weakens the authentication. */
export const TOKEN_TAG_BYTES = 16;

/**
 * Key shape: 32 bytes as 64 lowercase hexadecimal characters.
 *
 * The same rule `../config/env.ts` applies to `SESSION_ENCRYPTION_KEY` at
 * startup, stated a second time on purpose: the frozen signature of
 * `encryptToken`/`decryptToken` takes a plain `string`, so a caller that never
 * went through `loadConfig` — a test, a one-off script, a future maintenance
 * command — can reach here with 31 bytes of key material. Without this check that
 * value reaches `createCipheriv`, which throws an untyped error naming the
 * algorithm and the byte count, which is both useless to the operator and a
 * message about the key. If the shape ever changes, the two places move together;
 * `test/encryption.test.ts` pins this one.
 */
const SESSION_KEY_PATTERN = /^[0-9a-f]{64}$/;

/**
 * A ciphertext this module could not process.
 *
 * It is a plain `Error` and NOT one of the typed failures in
 * `../contract/errors.ts`, deliberately: `ShopifyAppErrorCode` is a closed
 * catalogue frozen in phase 1, and every code in it maps to an HTTP answer this
 * app gives a caller. This failure has no HTTP answer of its own. It means a
 * stored record cannot be read — because the key rotated without the records
 * being re-encrypted, because the file was edited by hand, or because the bytes
 * were corrupted — and what the CALLER does about it depends on the caller:
 *
 *   - the install entry point (`src/oauth/installEntry.ts`) treats an unusable
 *     stored session the same way it treats a revoked credential: it authorises
 *     again, which repairs the record. That is the self-healing path and it is
 *     the reason this is not a fatal error.
 *   - anything else has hit a genuine integrity problem and should let it become
 *     a 500 rather than continue with no credential.
 *
 * The message names the OPERATION and never the key, the ciphertext, the
 * plaintext or any part of them — see the prohibition above.
 */
export class TokenCipherError extends Error {
	public constructor(message: string) {
		super(message);
		this.name = 'TokenCipherError';
	}

	/** The stored ciphertext is malformed, was tampered with, or was written under another key. */
	public static undecryptable(): TokenCipherError {
		return new TokenCipherError(
			'A stored access token could not be decrypted. Either the record was written with a different ' +
				'SESSION_ENCRYPTION_KEY, or it was altered after it was written: the cipher authenticates what it ' +
				'encrypts, so a single changed byte fails here instead of decrypting to something else. The store ' +
				'affected has to authorise the app again, which rewrites the record; if every store fails at once, the ' +
				'encryption key of this deployment is not the one its session store was written with.',
		);
	}

	/** Asked to encrypt nothing, which would store an unusable credential without failing. */
	public static emptyPlaintext(): TokenCipherError {
		return new TokenCipherError(
			'An empty access token was passed for encryption and refused. Encrypting an empty string succeeds and ' +
				'produces a valid record holding no credential, so the store would look connected and every call to ' +
				'Shopify would be refused. The caller exchanged an authorisation code and got no token back: check ' +
				'src/oauth/tokenExchange.ts and the response Shopify returned.',
		);
	}
}

/**
 * Encrypts a store's access token for storage.
 *
 * @param plaintext The access token exactly as Shopify returned it. Never logged, by this function or any caller.
 * @param keyHex    `SESSION_ENCRYPTION_KEY`: 64 lowercase hexadecimal characters.
 *
 * @returns `v1.<iv>.<tag>.<ciphertext>`, all three segments base64url. Safe to store and to compare, and useless without the key.
 *
 * @throws ConfigurationIncomplete when `keyHex` is not 32 bytes of lowercase hexadecimal.
 * @throws TokenCipherError when `plaintext` is empty.
 */
export function encryptToken(plaintext: string, keyHex: string): string {
	if (plaintext === '') {
		throw TokenCipherError.emptyPlaintext();
	}

	const key = decodeKey(keyHex);
	const iv = randomBytes(TOKEN_IV_BYTES);

	const cipher = createCipheriv(TOKEN_CIPHER_ALGORITHM, key, iv, { authTagLength: TOKEN_TAG_BYTES });
	const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
	const tag = cipher.getAuthTag();

	return [
		TOKEN_CIPHER_SCHEME,
		iv.toString('base64url'),
		tag.toString('base64url'),
		body.toString('base64url'),
	].join('.');
}

/**
 * Decrypts a stored access token, or refuses.
 *
 * There is no "best effort" path and no fallback to returning the input: a
 * ciphertext that does not authenticate is not a token, and handing back
 * something that merely looks like one would send an unusable credential to
 * Shopify and turn an integrity failure into an authorisation failure attributed
 * to the merchant.
 *
 * @param ciphertext A value produced by `encryptToken`.
 * @param keyHex     `SESSION_ENCRYPTION_KEY`: 64 lowercase hexadecimal characters.
 *
 * @returns The access token in the clear, for immediate use and never for storage or logging.
 *
 * @throws ConfigurationIncomplete when `keyHex` is not 32 bytes of lowercase hexadecimal.
 * @throws TokenCipherError when the ciphertext is malformed, of an unknown scheme, or does not authenticate.
 */
export function decryptToken(ciphertext: string, keyHex: string): string {
	const key = decodeKey(keyHex);

	const segments = ciphertext.split('.');
	const [scheme, ivSegment, tagSegment, bodySegment] = segments;

	if (
		segments.length !== 4 ||
		scheme !== TOKEN_CIPHER_SCHEME ||
		ivSegment === undefined ||
		tagSegment === undefined ||
		bodySegment === undefined
	) {
		throw TokenCipherError.undecryptable();
	}

	const iv = decodeSegment(ivSegment, TOKEN_IV_BYTES);
	const tag = decodeSegment(tagSegment, TOKEN_TAG_BYTES);
	const body = decodeSegment(bodySegment, null);

	try {
		const decipher = createDecipheriv(TOKEN_CIPHER_ALGORITHM, key, iv, { authTagLength: TOKEN_TAG_BYTES });
		decipher.setAuthTag(tag);

		return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
	} catch {
		// `final()` throws when the tag does not authenticate, which is the whole
		// point of using GCM. The caught value is deliberately not inspected and
		// not attached as a cause: it can carry the material it failed on, and the
		// operator needs the next step, which the typed message already gives.
		throw TokenCipherError.undecryptable();
	}
}

/** 32 bytes of key material, or refuse naming the configuration key and never its value. */
function decodeKey(keyHex: string): Buffer {
	if (!SESSION_KEY_PATTERN.test(keyHex)) {
		throw new ConfigurationIncomplete(
			'SESSION_ENCRYPTION_KEY',
			'is not 64 lowercase hexadecimal characters (32 bytes of key material), so store access tokens can be ' +
				'neither encrypted nor read back. Generate one per environment with: node -e ' +
				'"console.log(require(\'node:crypto\').randomBytes(32).toString(\'hex\'))". Test and production must ' +
				'not share a value.',
		);
	}

	return Buffer.from(keyHex, 'hex');
}

/**
 * Decodes one base64url segment strictly.
 *
 * `Buffer.from(value, 'base64url')` is LENIENT: it skips characters outside the
 * alphabet instead of failing, so arbitrary junk decodes to *something*. Two bytes
 * of junk would reach `createDecipheriv` as an initialisation vector and produce
 * an error about IV length rather than about the record being malformed. Re-encoding
 * and comparing is what makes the decode exact, and the byte-length check is what
 * keeps a short initialisation vector or a truncated tag from reaching the cipher
 * at all.
 *
 * @param expectedBytes The exact length required, or `null` for the ciphertext body, whose length follows the token.
 */
function decodeSegment(value: string, expectedBytes: number | null): Buffer {
	const decoded = Buffer.from(value, 'base64url');

	if (decoded.toString('base64url') !== value) {
		throw TokenCipherError.undecryptable();
	}

	if (expectedBytes !== null && decoded.byteLength !== expectedBytes) {
		throw TokenCipherError.undecryptable();
	}

	return decoded;
}
