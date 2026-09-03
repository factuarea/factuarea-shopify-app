import { createHmac, timingSafeEqual } from 'node:crypto';

import { BROWSER_SIGNATURE_PARAMETER } from '../contract/constants.js';
import type { SignatureVerificationResult } from '../contract/types.js';

/**
 * Verification of the signature Shopify puts on BROWSER REQUESTS — the app
 * launch from the admin and the return leg of an authorisation.
 *
 * The scheme, as Shopify documents it and as this module implements it:
 *
 *   1. Take every query parameter EXCEPT the signature ones.
 *   2. Sort them lexicographically by key.
 *   3. Join them as `key=value` pairs with `&`, escaping the characters listed
 *      under "Escaping" below.
 *   4. HMAC-SHA256 that message with the application secret, in HEXADECIMAL.
 *   5. Compare against the received value in constant time.
 *
 *
 * ## NEVER USE THIS TO VERIFY A WEBHOOK BODY
 *
 * This function verifies query strings and NOTHING ELSE. It must never be called
 * to check the signature of a webhook notice, and no caller may adapt it to do
 * so by feeding it a body, a header value or a serialised payload. Webhook bodies
 * are verified by `src/security/webhookSignature.ts`, and that module must never
 * be pointed at a query string either. The prohibition runs in both directions.
 *
 * The reason is that the two schemes differ in BOTH of the things that matter,
 * and neither difference produces an error when they are swapped:
 *
 *   - this one is HEXADECIMAL over the SORTED QUERY STRING, a text this app
 *     rebuilds from parsed parameters;
 *   - the webhook one is BASE64 over the RAW BYTES of the body exactly as they
 *     arrived, carried in the `X-Shopify-Hmac-Sha256` header.
 *
 * And here is the trap, which is why this paragraph is a prohibition and not a
 * note (`design.md` D4). If the two were one generic `verifyHmac(encoding)`
 * helper and a caller passed the wrong encoding, BOTH code paths would keep
 * passing their own unit tests: each test would generate its expected digest with
 * the very function under test, so a hex digest would be compared against a hex
 * digest and the suite would stay green while production rejected every real
 * notice from Shopify. The failure would surface as an App Store review hitting a
 * compliance endpoint that answers the right code for the wrong reason, or as an
 * install leg that rejects every legitimate merchant.
 *
 * Two defences follow from that, and both are load-bearing:
 *
 *   - the two schemes live in two modules that share no helper, and there is no
 *     `verifyHmac(encoding)` in this repository — adding one undoes this file;
 *   - the expected digests are GOLDEN CONSTANTS in
 *     `test/vectors/browser-request-signature.json`, produced once by a
 *     throwaway transcription of the documented rule, and the test reads them
 *     rather than recomputing them with the function it is testing.
 *
 *
 * ## Escaping
 *
 * A parameter value can itself contain the characters that separate parameters,
 * so Shopify specifies an escape before the pairs are joined. It is asymmetric,
 * and the asymmetry is not a typo:
 *
 *   - in KEYS:   `%` becomes `%25`, `&` becomes `%26`, `=` becomes `%3D`
 *   - in VALUES: `%` becomes `%25`, `&` becomes `%26`, and `=` is left ALONE
 *
 * `%` is replaced FIRST in both. Replacing `&` first would produce a `%26` whose
 * `%` the next pass would rewrite into `%2526`, and every value carrying an
 * ampersand would fail to verify.
 *
 * Values arrive here URL-DECODED, because that is what the signature covers: the
 * digest is computed over the plain text a parser hands back, not over the
 * percent-encoding the browser happened to send. A caller that passes still-
 * encoded values will get `invalid` for a perfectly good request.
 *
 *
 * ## What this function does not do
 *
 * It does not throw. Every input it can be handed — a missing parameter, a
 * signature of the wrong length, one built from characters that are not
 * hexadecimal, an empty query — is an OUTCOME in the returned value and never an
 * exception, because the whole point of this check is to survive hostile input
 * without the caller having to wrap it. Turning a rejection into a thrown error
 * would let an unhandled path answer 500 where the contract says 400, and a 500
 * on the install entry is an App Store rejection.
 *
 * It also does not decide what happens next. Callers map the outcome to a status
 * code (`STATUS.installEntryRejected` for the launch, `STATUS.embeddedScreen…`
 * elsewhere) and raise `InvalidSignature.browserRequest()` if they want a typed
 * failure. The decision is theirs because the same rejection means different
 * things on different routes.
 */

/**
 * The legacy signature parameter, kept out of the signed material alongside
 * `hmac`.
 *
 * Shopify's older app-proxy style requests carried `signature` instead of
 * `hmac`. It is not a shared contract value and does not belong in
 * `src/contract/constants.ts`: exactly one module has to know it exists, which
 * is this one, and a constant nobody else reads that lives in a shared file is a
 * second truth waiting to drift. It is excluded rather than supported — a request
 * signed only with `signature` still comes back `absent`, because this app does
 * not serve app-proxy traffic — so that a request carrying both cannot be signed
 * over a message that includes one of them.
 */
const LEGACY_SIGNATURE_PARAMETER = 'signature';

/**
 * Shape a received signature has to have before it is worth comparing: exactly
 * the 64 hexadecimal characters of a SHA-256 digest.
 *
 * Case-insensitive because the comparison below is made over the DECODED BYTES,
 * where case does not exist; Shopify sends lowercase and this accepts either
 * rather than rejecting a digest that is arithmetically identical.
 *
 * The check is not decoration. `Buffer.from(value, 'hex')` truncates silently at
 * the first character that is not hexadecimal, so `Buffer.from('zz…', 'hex')`
 * yields an EMPTY buffer, and comparing an empty buffer would either throw in
 * `timingSafeEqual` or — worse, if someone "fixed" that by comparing lengths
 * first — quietly classify garbage as a plain mismatch. Validating the shape
 * first is what makes the `unreadable` outcome mean something.
 */
const HEX_DIGEST_PATTERN = /^[0-9a-fA-F]{64}$/;

/**
 * Verifies the signature of a browser request against the application secret.
 *
 * @param query  Query parameters, keys and values already URL-decoded. The
 *               signature parameter itself is expected to be present in here;
 *               it is excluded from the signed material by this function.
 * @param secret The Shopify application secret (`SHOPIFY_CLIENT_SECRET`).
 * @returns `valid` when the digest matches; `absent` when the request carries no
 *          signature at all; `unreadable` when it carries something that is not
 *          a SHA-256 hex digest; `invalid` when it carries one that does not
 *          match. Never throws.
 */
export function verifyBrowserRequestSignature(
	query: Readonly<Record<string, string>>,
	secret: string,
): SignatureVerificationResult {
	const received = query[BROWSER_SIGNATURE_PARAMETER];

	// No signature and an empty signature are the same event to a caller — there
	// is nothing to read — and they are reported as `absent` rather than as
	// `unreadable`, which is reserved for a value that IS there and is not a
	// digest. Both are rejections; the distinction exists so the log says which
	// of the two happened.
	if (received === undefined || received.length === 0) {
		return { outcome: 'absent' };
	}

	if (!HEX_DIGEST_PATTERN.test(received)) {
		return { outcome: 'unreadable' };
	}

	const expected = Buffer.from(computeHexDigest(query, secret), 'hex');
	const offered = Buffer.from(received, 'hex');

	// Unreachable while the pattern above holds — both sides are 32 bytes — and
	// kept anyway because `timingSafeEqual` THROWS on a length mismatch, and this
	// function's contract is that it never throws. A future edit to the pattern
	// would otherwise turn a rejection into a 500.
	if (expected.length !== offered.length) {
		return { outcome: 'invalid' };
	}

	return timingSafeEqual(expected, offered) ? { outcome: 'valid' } : { outcome: 'invalid' };
}

/**
 * Rebuilds the signed message from the query and digests it.
 *
 * Sorting is by RAW KEY, before escaping, which is what Shopify's own reference
 * implementation does (it sorts the parameter map, then formats it). Sorting the
 * already-joined `key=value` strings instead looks equivalent and is not: for the
 * keys `a` and `a-b`, key order puts `a` first while pair order puts `a-b=…`
 * first, because `-` sorts below `=`. That divergence would only appear for the
 * store that happened to send such a pair.
 */
function computeHexDigest(query: Readonly<Record<string, string>>, secret: string): string {
	const message = Object.entries(query)
		.filter(([key]) => key !== BROWSER_SIGNATURE_PARAMETER && key !== LEGACY_SIGNATURE_PARAMETER)
		.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
		.map(([key, value]) => `${escapeKey(key)}=${escapeValue(value)}`)
		.join('&');

	return createHmac('sha256', secret).update(message, 'utf8').digest('hex');
}

/** `%`, `&` and `=` escaped in a key. `%` first — see "Escaping" above. */
function escapeKey(key: string): string {
	return key.replaceAll('%', '%25').replaceAll('&', '%26').replaceAll('=', '%3D');
}

/** `%` and `&` escaped in a value; `=` is left alone. `%` first. */
function escapeValue(value: string): string {
	return value.replaceAll('%', '%25').replaceAll('&', '%26');
}
