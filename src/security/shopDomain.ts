import { ShopDomainRejected } from '../contract/errors.js';

/**
 * The one place that decides whether a value is the permanent domain of a
 * Shopify store, and the one place that turns an acceptable spelling of one into
 * its canonical form.
 *
 * Every path into this app carries a shop domain: the launch request, the
 * authorisation return, the webhook header, the session token's `dest` claim.
 * All four go through here, and the value that comes out is the value used as
 * the store key everywhere else — the session-store key, the Admin API host, the
 * argument of an error message. One rule, one implementation, one set of tests.
 *
 *
 * ## Why the outbound allowlist does NOT cover this check
 *
 * This is the validation that looks redundant and is not, and the distinction is
 * worth stating plainly because getting it wrong costs a merchant their data
 * without anything appearing to fail.
 *
 * An outbound allowlist — the deployment's egress policy, a proxy's destination
 * list, a firewall rule — protects against a FORBIDDEN destination: an internal
 * address, a loopback host, a machine the company never authorised. That is a
 * real protection and it is not this one.
 *
 * This check protects against a FOREIGN destination. `other-merchant.myshopify.com`
 * is a public, legitimate, perfectly reachable Shopify host. It passes any
 * allowlist that permits Shopify at all — which every deployment of this app must
 * permit, because that is where the Admin API lives — and it is precisely the
 * destination no merchant's authorisation may ever end up at. An allowlist cannot
 * tell the two apart: to it, both are "a Shopify host". Only the request's own
 * claim about WHICH store it is can be checked, and checking it is what this
 * module does.
 *
 * The corollary is the reason this module REJECTS rather than repairs. Trimming
 * a foreign or malformed value until it looks like a valid store domain would
 * authorise against a store that is not the merchant's, and the failure would be
 * invisible: the authorisation would succeed, the token would work, the API calls
 * would return 200, and the invoices would be built from somebody else's orders.
 * A rejection is loud; a silent redirection to the wrong store is not.
 *
 *
 * ## Measured parity with the Factuarea backend
 *
 * The backend stores this exact string as the integration's `external_store_id`,
 * so the two implementations have to agree on what a store domain is or the same
 * merchant becomes two records. Measured on 2026-09-03 against
 * `ShopifyStoreCredentials::normalizeStoreDomain()`
 * (`backend/app/Integration/Domain/ValueObject/ShopifyStoreCredentials.php`):
 *
 *   - trim, then reject an empty value as MISSING rather than as malformed;
 *   - lowercase, because a host name is case-insensitive and storing
 *     `MyStore.myshopify.com` and `mystore.myshopify.com` apart would give one
 *     store two rows;
 *   - discard scheme, path, query string and fragment, because pasting
 *     `https://mystore.myshopify.com/` out of the browser's address bar is the
 *     normal case and not an attack;
 *   - require the WHOLE remaining host to match the store form: the
 *     `.myshopify.com` suffix, the handle alphabet `[a-z0-9][a-z0-9-]*`, and the
 *     60-character handle ceiling Shopify imposes.
 *
 * ONE DELIBERATE DIVERGENCE, and it is written here rather than discovered later.
 * The backend extracts the host with `parse_url()`, which silently drops a port
 * and any embedded credentials, so `mystore.myshopify.com:8443` normalises there
 * to `mystore.myshopify.com` and is accepted. Here it is REJECTED. Two reasons,
 * both measured rather than assumed:
 *
 *   - Shopify never sends one. The `shop` parameter of a launch request, of an
 *     authorisation return and of the `X-Shopify-Shop-Domain` header is always
 *     the bare permanent domain. A port or a `user@` prefix arriving here did not
 *     come from Shopify, and the honest answer to something that did not come
 *     from Shopify is a rejection, not a repair.
 *   - The direction of the parity that matters holds anyway. Everything this app
 *     ACCEPTS, the backend also accepts and normalises to the same string, so the
 *     two never disagree about a store they both know. The reverse direction —
 *     the backend accepting a spelling this app refuses — cannot split a merchant
 *     in two, because the value this app hands onwards is always one it accepted.
 *     Being the stricter of the two is the safe side to err on.
 *
 *
 * ## The form is checked with ONE anchored expression
 *
 * `SHOP_DOMAIN_PATTERN` below is anchored at both ends and describes the whole
 * value. It is not a search for something forbidden inside the string, and that
 * is the point: asking "does it contain anything suspicious?" lets through
 * everything nobody thought to enumerate, while asking "is it exactly this shape?"
 * lets through only what was written down. The cases that make the difference,
 * all of which are rejected here and all of which have a test:
 *
 *   - `mystore.com` — a custom selling domain. Points at the same storefront for
 *     a buyer, but Shopify does not authorise against it, so accepting it would
 *     produce an exchange failure nobody could interpret.
 *   - `evil.myshopify.com.attacker.net` — CONTAINS `.myshopify.com`. A substring
 *     test passes it; an anchored whole-value test does not.
 *   - `a.b.myshopify.com` — an extra label. The handle alphabet has no dot in it,
 *     so a subdomain cannot pass as a handle.
 *   - `-mystore.myshopify.com` — a handle starting with a hyphen, which is not a
 *     legal host label.
 *   - `.myshopify.com` — the suffix with no handle at all.
 */

/**
 * The whole shape of a permanent Shopify store domain, anchored at both ends.
 *
 * `[a-z0-9]` for the first character and `[a-z0-9-]{0,59}` for the rest gives a
 * handle of 1 to 60 characters, which is the ceiling measured in the backend
 * (`ShopifyStoreCredentials::MAX_HANDLE_LENGTH`, 60). The bound lives inside the
 * expression rather than in a separate length check so there is exactly one thing
 * to read and exactly one thing to keep in step with the backend.
 *
 * The suffix is spelled with escaped dots on purpose: an unescaped `.` would
 * match any character and turn `myXshopifyYcom` into a valid store.
 */
const SHOP_DOMAIN_PATTERN = /^[a-z0-9][a-z0-9-]{0,59}\.myshopify\.com$/;

/**
 * Scheme prefixes stripped before the form is checked.
 *
 * Only these two, and only at the start. Any other scheme — `ftp://`,
 * `javascript:`, a made-up one — is left in place and therefore fails the
 * anchored expression, which is the correct outcome: this app talks to Shopify
 * over HTTPS and nothing else, so no other scheme has a meaning worth preserving.
 */
const ACCEPTED_SCHEME_PREFIX = /^https?:\/\//;

/**
 * Everything from the first path, query or fragment separator onwards.
 *
 * These three are discarded because a merchant pasting the address bar is the
 * normal case. A port separator and an embedded-credentials separator are NOT in
 * this list, on purpose — see the divergence note above.
 */
const AUTHORITY_TERMINATOR = /[/?#].*$/;

/**
 * Normalise a claimed shop domain and require it to be a Shopify store domain.
 *
 * Returns the canonical `<handle>.myshopify.com` form — lowercased, with no
 * scheme, path, query or fragment — which is the value every other module uses as
 * the store's identity.
 *
 * @throws {ShopDomainRejected} `missing()` when nothing was supplied, `malformed()`
 *   when what was supplied is not a permanent Shopify store domain.
 */
export function normalizeShopDomain(value: string | undefined): string {
	if (value === undefined) {
		throw ShopDomainRejected.missing();
	}

	const trimmed = value.trim();

	if (trimmed === '') {
		throw ShopDomainRejected.missing();
	}

	const candidate = trimmed
		.toLowerCase()
		.replace(ACCEPTED_SCHEME_PREFIX, '')
		.replace(AUTHORITY_TERMINATOR, '');

	if (!SHOP_DOMAIN_PATTERN.test(candidate)) {
		throw ShopDomainRejected.malformed();
	}

	return candidate;
}
