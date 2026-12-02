import { loadConfig, type AppConfig } from '../config/env.js';
import { REQUESTED_SCOPES, ROUTES } from '../contract/constants.js';
import { ShopDomainRejected } from '../contract/errors.js';

/**
 * Composition of the address of Shopify's permission screen: the ONE place this
 * app decides what a merchant is asked to consent to, and where the answer comes
 * back to.
 *
 * This is the first half of the install leg (`design.md` D1). The entry point in
 * `./installEntry.ts` verifies a launch, mints a single-use state and hands both
 * to this function; the returned address is the whole content of the redirect it
 * answers with. Nothing else in this app builds an authorisation address, and
 * nothing else may: the four values below have to agree with four different
 * places outside this file, and a second composition would only agree with them
 * until the day one of them moved.
 *
 *
 * ## Every part is taken from somewhere else, and never spelled twice
 *
 *   - the APPLICATION IDENTIFIER comes from the validated configuration
 *     (`SHOPIFY_CLIENT_ID`), which is the same application the Factuarea backend
 *     authorises against. There is exactly one.
 *   - the PERMISSIONS are `REQUESTED_SCOPES`, frozen in
 *     `../contract/constants.js` and measured equal to the backend's
 *     `ShopifyOAuthAdapter::REQUIRED_SCOPES`. Both legs run against the same
 *     application, so a list that differed here would make the backend's leg ask
 *     the merchant for consent a second time — the exact experience the two-leg
 *     design exists to avoid. Since the outbound lane publishes back into the
 *     merchant's store, that list is now SEVEN permissions — two to read and five
 *     to write — and this file did not have to learn one of them: it holds no list
 *     of its own and never has. Reading them from the validated configuration
 *     would not be a second source either, because `loadConfig()` checks
 *     `SHOPIFY_SCOPES` against the frozen set and hands the FROZEN SET back
 *     (`../config/env.js`, `readScopes`); it would be a longer way to reach the
 *     same constant. Widening is therefore an edit to the contract and nothing
 *     else, which is the point: the decision is taken where the written
 *     justification for each permission lives, not here.
 *   - the RETURN ADDRESS is the app's public base joined to
 *     `ROUTES.oauthCallback`, never a literal path. That same value is registered
 *     in the Partner Dashboard and written into `shopify.app.toml`; Shopify
 *     compares what arrives here against what is registered and refuses the
 *     authorisation outright when the two differ, which is a failure with no
 *     error message a merchant could act on.
 *   - the STATE is the single-use value minted by `../security/installState.js`,
 *     which is what makes the return leg provably the continuation of this
 *     request and not a query string somebody assembled by hand.
 *
 *
 * ## The separator is a comma, and Shopify is not flexible about it
 *
 * The permissions travel as ONE parameter holding the whole list, comma
 * separated. The OAuth2 convention most libraries assume is a SPACE, and Shopify
 * does not take it: a space-separated list arrives as a single unknown permission
 * name, and the merchant is shown a consent screen asking for a permission that
 * does not exist, or no screen at all. Nothing here would report it — the failure
 * happens in the merchant's browser, on the first screen they ever see of this
 * app.
 *
 * `URLSearchParams` percent-encodes the separator as `%2C`, which is the comma and
 * decodes back to one; what must never appear between two permission names in the
 * composed query is a `+` or a `%20`. Going from two permissions to seven does not
 * change that rule and did not break it: `test/authorizeUrl.test.ts` asserts the
 * separator against the RAW query string, because the parsed value cannot show it.
 *
 *
 * ## Why the shop domain is checked here as well
 *
 * The only caller normalises the value with `normalizeShopDomain()` before
 * calling, so this check should never fire. It is kept for the same reason
 * `src/http/securityHeaders.ts` keeps its own copy of the rule, and the asymmetry
 * of consequence is what earns it its place: a bad state fails CLOSED — the
 * return leg refuses it, no code is exchanged, nothing is stored — while a bad
 * shop domain fails OPEN. An address composed against `other-merchant.myshopify.com`
 * is a public, reachable, perfectly legitimate Shopify host; the authorisation
 * would work, the token would work, and the merchant would have connected a store
 * that is not theirs with nothing anywhere reporting a problem. That is why the
 * domain is re-checked and the state is not.
 *
 * The expression is the same rule as `../security/shopDomain.js`, deliberately
 * duplicated rather than imported, and deliberately not a looser one: a guard
 * that accepted more than the normaliser produces is a guard that never fires.
 *
 *
 * ## This is NOT a legacy Admin API call, and the path is not an accident
 *
 * `/admin/oauth/authorize` is the store's own authorisation screen, served to a
 * browser. It is not an Admin API resource, it carries no access token, and it
 * has nothing to do with the single-query interface this app uses to READ from a
 * store (`../admin/graphqlClient.js`). The `check:legacy-calls` gate looks for
 * the shape of a resource path — `/admin/api/<version>/<resource>.json` and
 * `/admin/<resource>.json` — so this address does not match it, and it must not
 * be "fixed" into something that does.
 */

/**
 * Path of the store's permission screen, appended to the store's own origin.
 *
 * A constant rather than an inline literal because it appears in the composition
 * and in the reasoning above, and because a typo in it produces a 404 on the
 * merchant's very first interaction with this app.
 */
const AUTHORIZE_PATH = '/admin/oauth/authorize';

/**
 * The whole shape of a permanent Shopify store domain, anchored at both ends.
 *
 * Identical to `SHOP_DOMAIN_PATTERN` in `../security/shopDomain.js`, including
 * the 60-character handle ceiling measured from the backend's
 * `ShopifyStoreCredentials::MAX_HANDLE_LENGTH`. Anchored, so it asks "is the
 * whole value this shape?" rather than "does it contain something that looks
 * right?" — the second question passes `evil.myshopify.com.attacker.net`.
 */
const SHOP_DOMAIN_PATTERN = /^[a-z0-9][a-z0-9-]{0,59}\.myshopify\.com$/;

/**
 * Build the address of the permission screen for one store and one authorisation.
 *
 * @param shop Permanent `<handle>.myshopify.com` domain, already normalised by
 *   the caller with `normalizeShopDomain()`.
 * @param state Single-use value from `issueInstallState(shop)`, spent by the
 *   return leg before any code is exchanged.
 * @param config Validated environment. Defaults to reading it, and every caller
 *   in this app injects the one it already loaded; the default exists so the
 *   frozen two-argument signature in `../contract/constants.js` stays callable
 *   exactly as written, the same arrangement `resolveApiVersion()` uses.
 * @returns The absolute address to redirect the merchant's browser to.
 * @throws {ShopDomainRejected} `malformed()` when the value is not a permanent
 *   Shopify store domain. Nothing is composed and no address is returned.
 */
export function buildAuthorizeUrl(shop: string, state: string, config: AppConfig = loadConfig()): string {
	if (!SHOP_DOMAIN_PATTERN.test(shop)) {
		throw ShopDomainRejected.malformed();
	}

	const parameters = new URLSearchParams({
		client_id: config.shopifyClientId,
		scope: REQUESTED_SCOPES.join(','),
		redirect_uri: `${config.appUrl}${ROUTES.oauthCallback}`,
		state,
	});

	return `https://${shop}${AUTHORIZE_PATH}?${parameters.toString()}`;
}
