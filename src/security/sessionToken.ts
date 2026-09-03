import { createHmac, timingSafeEqual } from 'node:crypto';

import { SESSION_TOKEN_AUTHORIZATION_SCHEME } from '../contract/constants.js';
import type { SessionTokenRejectionReason, SessionTokenVerificationResult } from '../contract/types.js';

/**
 * Verification of the SESSION TOKEN the Shopify admin bridge hands to the
 * embedded screen.
 *
 * The embedded settings screen runs inside an iframe in the Shopify admin. It has
 * no cookie of its own and must not have one (`design.md` D9): browsers that
 * block third-party cookies break any cookie-based session inside an iframe, and
 * a cookie would be a SECOND source of identity that can disagree with the one
 * Shopify asserts. Instead, App Bridge mints a short-lived JWT signed with the
 * application secret and the screen sends it as
 * `Authorization: Bearer <token>` on every request it makes to this server. This
 * module is the only thing that decides whether such a token is worth anything.
 *
 *
 * ## The token, as Shopify documents it
 *
 * Three base64url segments joined by dots — `header.payload.signature` — with
 * `alg: HS256` and the digest taken over `header.payload` with the application
 * secret. The claims this module reads:
 *
 *   - `iss`  `https://<handle>.myshopify.com/admin` — who minted it
 *   - `dest` `https://<handle>.myshopify.com`       — the store it is FOR
 *   - `aud`  the application's `client_id`          — the app it is FOR
 *   - `exp`  seconds since the epoch                — when it stops being valid
 *   - `nbf`  seconds since the epoch                — when it starts being valid
 *
 * `sub`, `iat`, `jti` and `sid` also travel in the payload. They are not read
 * here: none of them is a check, and reading a claim this app does not act on is
 * how a claim quietly becomes a dependency.
 *
 *
 * ## Order of the checks, and why it is this order
 *
 * Nothing but the header's `alg` and the payload's being a JSON object is trusted
 * before the signature is verified, because everything else in the token is
 * attacker-controlled until then:
 *
 *   1. `absent`        — nothing was presented.
 *   2. `malformed`     — not three base64url segments, the header is not
 *                        `HS256`, the payload is not a JSON object.
 *   3. `signature`     — the digest does not match. Constant-time comparison.
 *   4. `malformed`     — a required claim is missing or is of the wrong type.
 *                        AFTER the signature, so shape complaints are only ever
 *                        made about material Shopify actually signed.
 *   5. `audience`      — `aud` is not this application's client id.
 *   6. `destination`   — `dest` is not `https://<handle>.myshopify.com`.
 *   7. `issuer`        — `iss` is not `<dest>/admin`.
 *   8. `expired`       — `exp` is in the past, past the clock tolerance.
 *   9. `not-yet-valid` — `nbf` is in the future, past the clock tolerance.
 *  10. `unknown-shop`  — `dest` names a store this app holds no session for.
 *
 * Every one of them answers the same 401 to the caller. The reason exists so the
 * LOG can say which check failed; the message the merchant sees is the same for
 * all ten (`SessionTokenRejected`), because telling an unauthenticated caller
 * which of ten checks it failed is a map of the checks.
 *
 *
 * ## The returned shop domain comes from the TOKEN, never from the parameter
 *
 * On success this function returns the shop domain it read out of the `dest`
 * claim, already lowercased by URL parsing. That value — and only that value — is
 * the identity of the request. The `shop` parameter is a query-string value the
 * browser sent; the token is what Shopify signed. A caller that keys a session
 * lookup, a store record or an outgoing Admin API call off the parameter has
 * handed the client the choice of which store to act as.
 *
 * The `shop` parameter is therefore accepted (the signature `verifySessionToken`
 * was frozen with keeps it) and DELIBERATELY DOES NOT DECIDE ANYTHING. It is not
 * compared against `dest` to produce a rejection, and the reason is not
 * leniency:
 *
 *   - a token is only ever useful to whoever holds it, and it only ever unlocks
 *     the store named in its own `dest`, so a disagreement between the two costs
 *     nothing — the holder of store B's token gets store B's data whatever the
 *     parameter says;
 *   - and making the parameter able to reject is the first step towards treating
 *     it as identity, which is the failure this whole section exists to prevent.
 *     A check that reads client data to decide is one edit away from a check that
 *     BELIEVES client data.
 *
 * A caller that wants to notice the disagreement compares the returned
 * `shopDomain` against its own parameter and logs it. It must not serve the
 * parameter's store either way.
 *
 *
 * ## The isolation check that belongs to THIS repository (task 5.3)
 *
 * A token whose `dest` names a store this app has no stored session for is
 * REJECTED with `unknown-shop`, and nothing is returned: not a shop domain, not
 * an expiry, not a partial answer a caller could mistake for a pass.
 *
 * This is the isolation guarantee this repository owns, and it is worth being
 * precise about what it is and what it is not. This app reads no Factuarea table
 * and has no company to scope a query by, so there is no multi-tenant query to
 * isolate here (`design.md` "Risks", same split `woocommerce-plugin-package`
 * declared). What it owns is the half that lives here: a token minted for store A
 * never produces a response about store B, and every outgoing Admin API call uses
 * the credential of ITS OWN store. The guarantee that an order never invoices
 * against another company is proved where it lives, in the backend connector and
 * in the ingestion kernel.
 *
 * Concretely, `unknown-shop` is what closes the window after an uninstall: the
 * uninstall notice deletes the session, and from that moment a token that is
 * still cryptographically perfect — signed, unexpired, right audience — stops
 * serving anything. Without this check a token minted in the last minute before
 * an uninstall would go on working until it expired.
 *
 * The membership predicate is INJECTED (`SessionTokenVerificationOptions`) rather
 * than imported. `src/sessions/sessionStore.ts` is written by another phase, its
 * reads are asynchronous, and this function's frozen return type is a value and
 * not a promise, so it could not await one anyway. The caller resolves
 * membership — from a synchronous existence check, or from a set it keeps warm —
 * and hands the answer in.
 *
 *
 * ## What this function does not do
 *
 * It NEVER throws. Every input it can be handed — no token, a token of two
 * segments, one whose payload is `null`, one whose `exp` is a string, one whose
 * signature segment is not base64url, one whose `exp` is a number so large that
 * `Date#toISOString` would throw on it — is an OUTCOME in the returned value.
 * The whole point of a check that faces the open internet is that the caller does
 * not have to wrap it, and a rejection that escapes as an exception answers 500
 * where the contract says 401.
 *
 * It also does not decide what happens next. The caller maps a rejection to
 * `STATUS.embeddedScreenRejected` and raises `SessionTokenRejected(reason)` if it
 * wants a typed failure.
 *
 * It does not read the environment. The secret and the expected audience are
 * passed in, so a test needs no environment and no module-level state, and so the
 * two values a deployment gets wrong most often are visible at the call site.
 */

/**
 * How far the two clocks may disagree, in seconds, before an `exp` in the past or
 * an `nbf` in the future is believed.
 *
 * Ten seconds. Shopify's session tokens live about a minute, so the tolerance has
 * to be small enough to stay a rounding error against that lifetime and large
 * enough to absorb the drift of a container clock that nobody is watching. It is
 * applied SYMMETRICALLY — `exp` is extended by it, `nbf` is relaxed by it — and it
 * is a constant rather than configuration on purpose: a deployment that can widen
 * its own tolerance can widen it until an expired token is accepted, and the
 * value would then differ between the environment where the tests ran and the one
 * where the app runs.
 */
export const CLOCK_TOLERANCE_SECONDS = 10;

/**
 * The two facts `verifySessionToken` cannot derive from its three frozen
 * arguments, plus an injectable clock.
 *
 * WHY THIS PARAMETER EXISTS AND WHY IT IS REQUIRED. `src/contract/constants.ts`
 * froze the signature as `verifySessionToken(token, secret, shop)`. Those three
 * arguments cannot express two of the nine rejection reasons the frozen result
 * type declares: `audience` needs this application's client id, and
 * `unknown-shop` needs to know which stores have a stored session. The parameter
 * is REQUIRED, not optional with a default, because both defaults available are
 * worse than a compiler error:
 *
 *   - skipping the check when the value is absent accepts a token minted for
 *     ANOTHER APPLICATION, and does it silently;
 *   - rejecting every token when the value is absent turns a wiring mistake into
 *     an app that answers 401 to every legitimate merchant, at runtime, with a
 *     reason code that blames the token.
 *
 * Required means the mistake is a compile error at the call site that names the
 * missing value. The positional prefix and the return type of the frozen
 * signature are unchanged, so a caller written against the frozen docblock does
 * not get a wrong answer — it gets an error telling it what to add.
 */
export interface SessionTokenVerificationOptions {
	/**
	 * This application's `client_id`, compared against the token's `aud`.
	 *
	 * `AppConfig.shopifyClientId`. Passed in rather than read from the
	 * environment so this module has no module-level state and no test needs an
	 * environment.
	 */
	readonly audience: string;

	/**
	 * Whether this app holds a stored session for that shop domain.
	 *
	 * Called with the domain read out of `dest`, already lowercased, and called
	 * LAST — after every cryptographic and temporal check has passed — so a
	 * caller may back it with a filesystem or cache lookup without that lookup
	 * being reachable by unauthenticated traffic.
	 */
	readonly isKnownShop: (shopDomain: string) => boolean;

	/**
	 * Current time in milliseconds since the epoch. Defaults to `Date.now`.
	 *
	 * Injectable so the golden vectors can pin an instant and the expiry tests
	 * mean the same thing on every machine and in a year. A test that computed
	 * its own expiry from the real clock would drift into passing for the wrong
	 * reason.
	 */
	readonly now?: () => number;
}

/** `header.payload.signature`, each segment non-empty base64url. */
const BASE64URL_SEGMENT_PATTERN = /^[A-Za-z0-9_-]+$/;

/**
 * The permanent domain of a Shopify store, as a token claim spells it.
 *
 * Deliberately NOT `normalizeShopDomain` from `src/security/shopDomain.ts`. That
 * function normalises MERCHANT-SUPPLIED input — it trims, lowercases, strips a
 * scheme, a path and a port — and it throws when it cannot. A `dest` claim is not
 * merchant input: Shopify signed it, so it is either exactly
 * `https://<handle>.myshopify.com` or the token is refused. Accepting a claim
 * that needed cleaning up would mean accepting one an attacker shaped.
 *
 * The handle alphabet and the 60-character ceiling are the same rule that module
 * owns; what differs is the tolerance, and that difference is the point.
 */
const SHOP_DOMAIN_PATTERN = /^[a-z0-9][a-z0-9-]{0,59}\.myshopify\.com$/;

/** Path a `dest` claim may carry: none, or the bare root a URL parser inserts. */
const DEST_PATHS = ['', '/'];

/** Path an `iss` claim carries. */
const ISS_PATH = '/admin';

/**
 * Largest `exp`/`nbf` this module will look at: 9999-12-31T23:59:59Z in seconds.
 *
 * `new Date(n * 1000).toISOString()` THROWS on an instant outside the range
 * JavaScript dates can represent, and this function never throws. A token
 * claiming an expiry in the year 300000 is refused as malformed rather than
 * allowed to crash the request that carries it.
 */
const MAX_CLAIM_SECONDS = 253_402_300_799;

/** The claims this module reads, after the signature has been verified. */
interface SessionTokenClaims {
	readonly iss: string;
	readonly dest: string;
	readonly aud: string;
	readonly exp: number;
	readonly nbf: number | undefined;
}

/**
 * Extracts the bearer value from an `Authorization` header.
 *
 * Lives here rather than in the router because the scheme and the header name
 * are part of what a session token IS, and a router that pulled the value apart
 * itself would be a second place that knows the format.
 *
 * @param headerValue Raw value of the `authorization` header, or `undefined`.
 * @returns The token, or `undefined` when the header is absent, empty, carries a
 *          different scheme or carries the scheme with nothing after it. All four
 *          are the same event to the caller — no token was presented — and
 *          `verifySessionToken` reports them as `absent`. Never throws.
 */
export function readSessionTokenFromAuthorizationHeader(
	headerValue: string | undefined,
): string | undefined {
	if (headerValue === undefined) {
		return undefined;
	}

	const prefix = `${SESSION_TOKEN_AUTHORIZATION_SCHEME} `;

	// Case-insensitive on the scheme because RFC 7235 says the scheme is
	// case-insensitive and some proxies rewrite it. The token itself is compared
	// byte for byte and is never touched here.
	if (headerValue.length <= prefix.length) {
		return undefined;
	}

	if (headerValue.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) {
		return undefined;
	}

	const token = headerValue.slice(prefix.length).trim();

	return token.length === 0 ? undefined : token;
}

/**
 * Verifies an embedded session token and, on success, reports the shop domain the
 * token itself asserts.
 *
 * @param token   The bare JWT, with the `Bearer ` scheme already removed — see
 *                `readSessionTokenFromAuthorizationHeader`. `undefined` and the
 *                empty string are `absent`, not errors.
 * @param secret  The Shopify application secret (`SHOPIFY_CLIENT_SECRET`), which
 *                is what App Bridge signs session tokens with.
 * @param shop    The shop domain the REQUEST claims, if it carried one. Read the
 *                section above: it is accepted for the frozen signature's sake
 *                and it decides nothing. The identity is the returned
 *                `shopDomain`.
 * @param options This application's client id, the stored-session predicate and
 *                an optional clock. See `SessionTokenVerificationOptions`.
 * @returns `valid` with the shop domain from the token and its expiry, or
 *          `rejected` with the reason of the first check that failed. Never
 *          throws, for any input.
 */
export function verifySessionToken(
	token: string | undefined,
	secret: string,
	shop: string | undefined,
	options: SessionTokenVerificationOptions,
): SessionTokenVerificationResult {
	// `shop` is intentionally not read. It is the parameter the frozen signature
	// carries and the value this function refuses to treat as identity; the long
	// reason is in the module docblock, under "The returned shop domain comes
	// from the TOKEN".

	if (token === undefined || token.trim().length === 0) {
		return rejected('absent');
	}

	const segments = token.split('.');

	if (segments.length !== 3) {
		return rejected('malformed');
	}

	const [headerSegment, payloadSegment, signatureSegment] = segments;

	// `noUncheckedIndexedAccess` makes the destructuring above yield
	// `string | undefined` even though the length was just checked. The guard is
	// what turns that into three strings; it is unreachable, and it is cheaper
	// than three non-null assertions that would each be a place to be wrong.
	if (headerSegment === undefined || payloadSegment === undefined || signatureSegment === undefined) {
		return rejected('malformed');
	}

	if (
		!BASE64URL_SEGMENT_PATTERN.test(headerSegment) ||
		!BASE64URL_SEGMENT_PATTERN.test(payloadSegment) ||
		!BASE64URL_SEGMENT_PATTERN.test(signatureSegment)
	) {
		return rejected('malformed');
	}

	const header = decodeJsonObject(headerSegment);

	if (header === undefined) {
		return rejected('malformed');
	}

	// Read before the signature because it says WHICH signature to compute, and
	// pinned to one value because the alternatives are attacks: `none` asks to
	// skip verification altogether, and any asymmetric algorithm asks to verify a
	// token with a key the sender chose.
	if (header['alg'] !== 'HS256') {
		return rejected('malformed');
	}

	const typ = header['typ'];

	if (typ !== undefined && typ !== 'JWT') {
		return rejected('malformed');
	}

	const payload = decodeJsonObject(payloadSegment);

	if (payload === undefined) {
		return rejected('malformed');
	}

	if (!signatureMatches(`${headerSegment}.${payloadSegment}`, signatureSegment, secret)) {
		return rejected('signature');
	}

	// Everything below this line is reading material Shopify signed.

	const claims = readClaims(payload);

	if (claims === undefined) {
		return rejected('malformed');
	}

	if (claims.aud !== options.audience) {
		return rejected('audience');
	}

	const shopDomain = shopDomainFromDestination(claims.dest);

	if (shopDomain === undefined) {
		return rejected('destination');
	}

	if (!issuerMatchesDestination(claims.iss, shopDomain)) {
		return rejected('issuer');
	}

	const nowSeconds = (options.now ?? Date.now)() / 1000;

	if (nowSeconds > claims.exp + CLOCK_TOLERANCE_SECONDS) {
		return rejected('expired');
	}

	if (claims.nbf !== undefined && nowSeconds < claims.nbf - CLOCK_TOLERANCE_SECONDS) {
		return rejected('not-yet-valid');
	}

	// Last, and only for a token that is otherwise perfect: this is the isolation
	// check of task 5.3, and running it here keeps a store lookup out of reach of
	// unauthenticated traffic.
	if (!options.isKnownShop(shopDomain)) {
		return rejected('unknown-shop');
	}

	return {
		outcome: 'valid',
		shopDomain,
		expiresAt: new Date(claims.exp * 1000).toISOString(),
	};
}

/** The rejection half of the frozen result, in one place so no reason is spelled twice. */
function rejected(reason: SessionTokenRejectionReason): SessionTokenVerificationResult {
	return { outcome: 'rejected', reason };
}

/**
 * Decodes one base64url segment into a plain JSON object.
 *
 * `undefined` for anything else: invalid base64url, text that is not JSON, and —
 * the case worth naming — JSON that parses to `null`, to an array or to a number.
 * `typeof null === 'object'` in JavaScript, so a payload of `null` would sail
 * past a bare `typeof` check and then read every claim as `undefined`, which is
 * indistinguishable from a token that simply omitted them.
 */
function decodeJsonObject(segment: string): Record<string, unknown> | undefined {
	try {
		const text = Buffer.from(segment, 'base64url').toString('utf8');
		const parsed: unknown = JSON.parse(text);

		if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return undefined;
		}

		return parsed as Record<string, unknown>;
	} catch {
		return undefined;
	}
}

/**
 * Recomputes the digest over `header.payload` and compares it in constant time.
 *
 * The comparison is over DECODED BYTES rather than over the base64url text
 * because two different encodings of the same 32 bytes exist (the last character
 * of a 43-character base64url string carries only two significant bits), and a
 * text comparison would call one of them a mismatch.
 */
function signatureMatches(signedMaterial: string, signatureSegment: string, secret: string): boolean {
	const expected = createHmac('sha256', secret).update(signedMaterial, 'utf8').digest();
	const offered = Buffer.from(signatureSegment, 'base64url');

	// `timingSafeEqual` THROWS when the two buffers differ in length, and this
	// function never throws. A signature of the wrong length is a mismatch, which
	// is what a caller does with it anyway.
	if (expected.length !== offered.length) {
		return false;
	}

	return timingSafeEqual(expected, offered);
}

/**
 * Pulls the five claims this module acts on out of a signed payload, or
 * `undefined` when one is missing or of the wrong type.
 *
 * Type-checking claims is not pedantry. `exp: "1767225660"` — a string, which is
 * what a hand-rolled minting script produces — compares `false` against every
 * number, so an arithmetic expiry check on it would silently treat the token as
 * never expiring.
 */
function readClaims(payload: Record<string, unknown>): SessionTokenClaims | undefined {
	const iss = payload['iss'];
	const dest = payload['dest'];
	const aud = payload['aud'];
	const exp = payload['exp'];
	const nbf = payload['nbf'];

	if (typeof iss !== 'string' || typeof dest !== 'string' || typeof aud !== 'string') {
		return undefined;
	}

	if (!isRepresentableInstant(exp)) {
		return undefined;
	}

	if (nbf !== undefined && !isRepresentableInstant(nbf)) {
		return undefined;
	}

	return { iss, dest, aud, exp, nbf: nbf === undefined ? undefined : (nbf as number) };
}

/** A finite, non-negative number of seconds that `Date` can represent. */
function isRepresentableInstant(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_CLAIM_SECONDS;
}

/**
 * Reads the shop domain out of a `dest` claim, or `undefined` when the claim is
 * not the permanent domain of a Shopify store.
 *
 * Everything a URL can carry beyond scheme, host and an empty path is rejected
 * rather than ignored: a port, credentials, a query, a fragment or a path. They
 * are all ways to write a string that LOOKS like a store URL to a reader and
 * parses as something else — `https://factuarea-dev.myshopify.com@evil.example`
 * has hostname `evil.example`, and it is the userinfo check that catches the
 * mirror image of it.
 */
function shopDomainFromDestination(dest: string): string | undefined {
	const url = parseUrl(dest);

	if (url === undefined || !DEST_PATHS.includes(url.pathname)) {
		return undefined;
	}

	return url.hostname;
}

/**
 * Whether `iss` is the admin URL of the very store `dest` named.
 *
 * The two are checked against EACH OTHER and not merely against a shape, because
 * a token whose issuer and destination name different stores is not a token
 * Shopify mints — and if one ever arrived, there would be no honest way to choose
 * which of the two stores it is about. `dest` is the value this module returns,
 * so `iss` is the one that has to agree with it.
 */
function issuerMatchesDestination(iss: string, shopDomain: string): boolean {
	const url = parseUrl(iss);

	return url !== undefined && url.pathname === ISS_PATH && url.hostname === shopDomain;
}

/**
 * Parses a claim as `https://<handle>.myshopify.com[...]`, or `undefined`.
 *
 * `new URL` throws on anything it cannot parse; this module never throws, so
 * every use of it goes through here.
 */
function parseUrl(value: string): URL | undefined {
	let url: URL;

	try {
		url = new URL(value);
	} catch {
		return undefined;
	}

	if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') {
		return undefined;
	}

	if (url.search !== '' || url.hash !== '') {
		return undefined;
	}

	return SHOP_DOMAIN_PATTERN.test(url.hostname) ? url : undefined;
}
