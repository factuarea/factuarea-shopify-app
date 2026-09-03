import { createHmac, timingSafeEqual } from 'node:crypto';

import type { SignatureVerificationResult } from '../contract/types.js';

/**
 * Verification of the signature Shopify puts on a WEBHOOK BODY.
 *
 * The scheme, spelled out because half of this file exists to stop it being
 * confused with the other one:
 *
 *     BASE64( HMAC-SHA256( RAW REQUEST BYTES, application secret ) )
 *
 * carried in the `X-Shopify-Hmac-Sha256` header
 * (`SHOPIFY_HEADERS.webhookHmac`, lowercased because that is the form Node hands
 * back).
 *
 *
 * ## THIS MODULE IS NOT FOR BROWSER REQUESTS. EVER.
 *
 * Shopify signs two different things two different ways, and the app launch and
 * the authorisation return are the other one:
 *
 *   - THIS module — webhook bodies — BASE64 over the RAW BYTES of the body.
 *   - `src/security/browserRequestSignature.ts` — app launch, authorisation
 *     return — LOWERCASE HEX over the SORTED QUERY STRING, excluding the
 *     signature parameter itself.
 *
 * Using either one where the other belongs is prohibited, and there is no
 * generic `verifyHmac(encoding)` here on purpose (`design.md` D4). The reason is
 * not tidiness: if the two schemes shared one parameterised function, and each
 * call site generated its golden vectors WITH THAT SAME FUNCTION, then swapping
 * the encodings would leave BOTH call sites passing BOTH test suites. Nothing
 * would go red. The rejection would arrive from Shopify, in production, as a
 * webhook that never validates and a review that fails on the 401 probe. Two
 * modules, two sets of vectors computed independently by `node:crypto`, and this
 * paragraph.
 *
 *
 * ## Why the raw bytes and not the parsed body
 *
 * The digest covers the bytes Shopify sent, byte for byte. A body that is
 * parsed and re-serialised is a DIFFERENT byte string with the same meaning —
 * whitespace collapses, `1.50` becomes `1.5`, integer-like keys get reordered —
 * so a signature computed over the re-serialised form does not match and the
 * notice is rejected. Nothing in that failure looks like a bug: the code is
 * correct, the secret is correct, and every notice is refused. That is why the
 * bytes come from `src/webhooks/rawBody.ts` and from nowhere else, and why
 * `test/webhookSignature.test.ts` carries a vector whose re-serialisation
 * differs, asserted in both directions.
 *
 *
 * ## What this function must never do
 *
 * It never throws. Its inputs are attacker-controlled — a header of any shape,
 * a body of any content — and a thrown exception on hostile input becomes an
 * HTTP 500 where the contract demands 401 (`design.md` D5), which the App Store
 * review reads as a failure. Every path returns one of the four outcomes of
 * `SignatureVerificationResult`.
 *
 * It never puts a digest, a secret or a header value into a message, a log or a
 * return value. Echoing the expected signature hands over the one value the
 * comparison exists to protect (see the prohibition in `../contract/errors.ts`).
 */

/** Bytes in a SHA-256 digest. The only length a valid signature can decode to. */
export const WEBHOOK_DIGEST_BYTES = 32;

/**
 * The exact shape standard base64 of 32 bytes takes: 43 alphabet characters and
 * one `=` of padding, 44 in total.
 *
 * Checked BEFORE decoding because `Buffer.from(value, 'base64')` is lenient — it
 * silently skips characters outside the alphabet — so a header of arbitrary
 * junk decodes to *something* instead of failing, and "something" compared
 * against a real digest is a rejection that reports the wrong reason. Anything
 * that does not match this pattern cannot be a SHA-256 digest at all, which is
 * `unreadable` and not `invalid`: the two answer the same 401, but only one of
 * them is true.
 *
 * Base64url (`-` and `_` instead of `+` and `/`) is rejected here as well.
 * Shopify sends standard base64; accepting a second encoding would mean the
 * same digest has two spellings and only one of them was ever tested.
 */
const BASE64_SHA256_PATTERN = /^[A-Za-z0-9+/]{43}=$/;

/**
 * Verifies the signature of a webhook body against the Shopify application
 * secret, comparing in constant time.
 *
 * @param rawBody     The bytes exactly as they arrived, from `readRawBody`.
 *                    Never a parsed and re-serialised representation.
 * @param headerValue Value of the `x-shopify-hmac-sha256` header, or `undefined`
 *                    when the header is absent.
 * @param secret      The Shopify application secret (`SHOPIFY_CLIENT_SECRET`).
 *
 * @returns `valid` when the digests match; `absent` when no signature was
 *          offered; `unreadable` when the offered value cannot be a SHA-256
 *          digest; `invalid` when it is one and does not match. Never throws.
 */
export function verifyWebhookSignature(
	rawBody: Buffer,
	headerValue: string | undefined,
	secret: string,
): SignatureVerificationResult {
	if (headerValue === undefined) {
		return { outcome: 'absent' };
	}

	// Header values reach us already trimmed by the HTTP parser; trimming again
	// costs nothing and keeps a hand-built request in a test from reporting
	// `unreadable` where a human would read "absent".
	const offered = headerValue.trim();

	if (offered.length === 0) {
		return { outcome: 'absent' };
	}

	if (!BASE64_SHA256_PATTERN.test(offered)) {
		return { outcome: 'unreadable' };
	}

	try {
		const received = Buffer.from(offered, 'base64');

		// Belt and braces over the pattern above. They cannot disagree today, and
		// the day someone widens the pattern to accept another encoding, this is
		// what stops a short buffer reaching `timingSafeEqual`, which throws on a
		// length mismatch — the one throw this function is not allowed to make.
		if (received.byteLength !== WEBHOOK_DIGEST_BYTES) {
			return { outcome: 'unreadable' };
		}

		const expected = createHmac('sha256', secret).update(rawBody).digest();

		return timingSafeEqual(received, expected) ? { outcome: 'valid' } : { outcome: 'invalid' };
	} catch {
		// Reached only if the runtime refuses to process the material at all. It
		// is a rejection, never a pass, and never an exception that escapes into a
		// 500 — the semantics `SignatureVerificationResult` gives `unreadable`.
		// The caught value is deliberately not inspected and not logged: it can
		// carry the material it failed on.
		return { outcome: 'unreadable' };
	}
}
