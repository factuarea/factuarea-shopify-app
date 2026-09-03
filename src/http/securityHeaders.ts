import { ShopDomainRejected } from '../contract/errors.js';

/**
 * The ONE place that decides which security headers this app sends, and the one
 * place that computes the framing directive for a store.
 *
 * `src/server.ts` applies the map this module returns to every HTML response it
 * writes, and asserts that it did. No other module writes a security header, and
 * no handler adds one of its own: a second writer means two policies for one
 * response, and the one that wins is whichever ran last — which is not a
 * decision anybody made.
 *
 *
 * ## Why the framing directive names ONE store and not a wildcard
 *
 * An embedded Shopify app is served inside an iframe in the merchant's admin, so
 * it MUST be frameable — but only by that merchant's admin. The directive is
 * therefore computed per store and names exactly two origins:
 *
 *     Content-Security-Policy: frame-ancestors https://<shop> https://admin.shopify.com;
 *
 * `https://<shop>` is the store's own permanent domain, which is where the older
 * per-store admin URL frames the app from; `https://admin.shopify.com` is the
 * unified admin. Both are required, and nothing else is.
 *
 * The two spellings that look easier and are wrong:
 *
 *   - `frame-ancestors *` — permits ANY site to frame the settings screen. The
 *     screen is served against a session token, so the framing site cannot read
 *     the response; what it can do is put the real screen inside its own page
 *     and collect what the merchant clicks. Shopify's review rejects it, and it
 *     is the reason this function takes an argument at all.
 *   - `frame-ancestors https://*.myshopify.com` — permits every OTHER merchant's
 *     admin to frame this merchant's screen. It looks tight because it is scoped
 *     to Shopify, and it is exactly the foreign-versus-forbidden distinction the
 *     shop-domain module is built around: `other-merchant.myshopify.com` is a
 *     legitimate Shopify origin and still has no business framing this store.
 *
 *
 * ## Why there is NO `X-Frame-Options` header here, and must never be
 *
 * `X-Frame-Options` is the legacy framing control, and it has no syntax for
 * "these two origins": `SAMEORIGIN` and `DENY` are the only values browsers
 * honour, and `ALLOW-FROM` was never implemented by Chrome and is dead in the
 * others. Any value this app could send is therefore a value that FORBIDS the
 * framing `frame-ancestors` just permitted.
 *
 * The consequence is why this is written down rather than assumed. Browsers do
 * not reconcile the two: the restrictive one wins and the iframe is refused. The
 * merchant does not see an error, a warning, or a broken image — the admin
 * renders an EMPTY PANEL where the app should be, and the only trace is a console
 * message in a frame nobody has open. It is a blank screen with a green
 * deployment behind it, which is the most expensive shape a bug can take, and it
 * is a one-line "hardening" edit away at all times. `securityHeaders.test.ts`
 * asserts the exact key set of this map for that reason: adding the header back
 * fails a test instead of silently unpublishing the app.
 *
 *
 * ## The other three, and their reasons
 *
 *   - `Strict-Transport-Security` — Shopify only calls, and only frames, over
 *     HTTPS, and the access token this app holds for a store travels on requests
 *     originating from these pages. Pinning the browser to HTTPS for a year with
 *     subdomains included removes the plaintext first hop that a downgrade needs.
 *   - `X-Content-Type-Options: nosniff` — the settings screen is HTML this app
 *     composes. Without it a browser may re-interpret a response as a type this
 *     app did not declare, which turns "content that renders as text" into
 *     "content that executes".
 *   - `Referrer-Policy: strict-origin-when-cross-origin` — a URL in this app can
 *     carry the shop domain and the launch parameters. This keeps the full path
 *     inside the origin and sends only the origin outwards, so a store's identity
 *     does not leak to whatever a merchant clicks through to.
 *
 * And the two headers whose ABSENCE is the requirement: `Server` and
 * `X-Powered-By`. Neither is emitted here, and `src/server.ts` must not emit them
 * either — Node's own `http` module sends neither by default, so keeping them
 * absent is a matter of not adding a framework that does. Publishing the runtime
 * and its version hands an attacker the version-to-CVE lookup for free and buys
 * nothing back; the App Store review looks for it.
 */

/**
 * The unified Shopify admin origin, which frames every embedded app.
 *
 * A literal and not configuration: it is the same origin for every merchant on
 * every plan, and a deployment that could override it could be configured into
 * `*` by an environment variable nobody reviews.
 */
const SHOPIFY_ADMIN_ORIGIN = 'https://admin.shopify.com';

/**
 * The shape a store domain has to have before it is interpolated into a header.
 *
 * The caller has already normalised the value — the shop domain reaching this
 * function comes from a verified session token or from a launch request whose
 * signature verified, both of which pass through `normalizeShopDomain()`. This is
 * defence in depth, deliberately duplicated rather than imported, and it earns
 * its place twice over:
 *
 *   - a header value is a place where a malformed input is not merely wrong but
 *     dangerous. A value carrying a carriage return or a line feed splits the
 *     response and lets a caller write headers of its own; this expression, being
 *     anchored and built from an alphabet that contains neither, rejects that
 *     before any string is composed.
 *   - a policy naming a domain nobody checked is a policy naming whatever the
 *     request asked for, which is the wildcard this module exists to avoid,
 *     spelled one store at a time.
 *
 * It is intentionally the same rule as `src/security/shopDomain.ts` and NOT a
 * looser one: a guard that accepts more than the normaliser produces would be a
 * guard that never fires.
 */
const SHOP_DOMAIN_PATTERN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

/**
 * Build the security headers for a response served to one store.
 *
 * Returns a frozen map keyed by canonically cased header names. Frozen because
 * the map is handed to the router and to the tests, and a caller that could add
 * a key to it could add `X-Frame-Options` to it — which is the one edit this
 * whole module is arranged to prevent.
 *
 * @param shop Permanent `<handle>.myshopify.com` domain of the store being
 *   served, already normalised by the caller.
 * @throws {ShopDomainRejected} `malformed()` when the value is not a permanent
 *   Shopify store domain. Nothing is composed and no header is returned: a
 *   response with no policy is refused rather than sent with a policy built from
 *   an unchecked value.
 */
export function securityHeadersFor(shop: string): Readonly<Record<string, string>> {
	if (!SHOP_DOMAIN_PATTERN.test(shop)) {
		throw ShopDomainRejected.malformed();
	}

	return Object.freeze({
		'Content-Security-Policy': `frame-ancestors https://${shop} ${SHOPIFY_ADMIN_ORIGIN};`,
		'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
		'X-Content-Type-Options': 'nosniff',
		'Referrer-Policy': 'strict-origin-when-cross-origin',
	});
}
