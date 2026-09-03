import type { AppConfig } from '../config/env.js';
import { normalizeShopDomain } from '../security/shopDomain.js';

/**
 * The account-link seam: where the merchant leaves this app to give Factuarea
 * its own credential for their store.
 *
 * This module is four small pure functions and one constant. It composes a URL,
 * it says how that URL must be opened, and it says what the screen is allowed to
 * claim once it has been opened. It performs no navigation itself and touches no
 * store, so the embedded screen (`src/ui/embedded.ts`) injects it rather than
 * reimplementing it, and every rule below is asserted in `test/linkAccount.test.ts`
 * without a browser.
 *
 *
 * ## 1. Why there is a second authorisation at all
 *
 * There are TWO authorisation legs against the SAME Shopify application
 * (`src/contract/constants.ts` §1, `design.md` D1):
 *
 *   - the INSTALL leg, which this app runs itself so that the first response
 *     after an install is Shopify's permission screen and nothing else;
 *   - the CREDENTIAL leg, which the Factuarea backend runs from
 *     `GET api/integrations/shopify/oauth-url`, and which produces the access
 *     token that actually issues invoices.
 *
 * The second leg cannot be started by this app on the merchant's behalf. That
 * lane sits behind `RouteMiddleware::PROTECTED` and `feature:integrations`, so it
 * requires a Factuarea session and a plan with the module open, and its exchange
 * consumes a PKCE state only that authenticated query can mint
 * (`ConnectIntegrationCommandHandler`). What this module produces is therefore a
 * link to a Factuarea SCREEN — a place where the merchant signs in as themselves
 * and the SPA starts the lane with their session — never a link to the lane
 * itself. Pointing at the lane would land an unauthenticated merchant on a
 * sign-in page with their store domain stranded in a query string nobody carries
 * forward.
 *
 *
 * ## 2. THE DESTINATION IS A CONTRACT THE FACTUAREA SPA HAS TO HONOUR
 *
 * `LINK_ACCOUNT_PATH` plus the two parameters below are the whole of it:
 *
 *     <FACTUAREA_BASE_URL>/settings/integrations?connect=shopify&shop=<store domain>
 *
 * The route exists today (`frontend/src/routes/settings.tsx`, measured on
 * 2026-09-03). Reading the two parameters — opening the store-connection dialog
 * for `connect`, prefilling the store domain from `shop` — is work of the
 * Factuarea SPA and is NOT done here; this package is not allowed to write under
 * `frontend/`. Until the SPA reads them, the merchant lands on the integrations
 * screen and connects the store by hand, which is one extra step and not a
 * failure: an unread query parameter is inert. That is the deliberate shape of
 * this dependency — it degrades to "you arrive at the right page" rather than to
 * an error.
 *
 * The store domain travels in its CANONICAL form, the same string the backend
 * stores as the integration's `external_store_id`. That is why it goes through
 * `normalizeShopDomain()` and is not merely checked: a value that reaches the
 * backend in a different spelling makes one merchant into two records.
 *
 *
 * ## 3. THE LIMITATION, DECLARED RATHER THAN DISCOVERED (task 13.4)
 *
 * The Factuarea OAuth callback redirects ALWAYS to one fixed address in its own
 * interface: `config('app.frontend_url').'/settings/integrations/callback'`
 * (`backend/app/Integration/Infrastructure/Http/Controller/OAuthCallbackController.php`,
 * measured). There is no destination parameter, no branch per provider, and no
 * way to send the merchant back to `https://<store>/admin/apps/<handle>`.
 *
 * So the round trip does not close: the merchant finishes the authorisation
 * INSIDE Factuarea, and comes back to the Shopify admin on their own. The
 * embedded screen learns that the account is linked on a LATER load, not on the
 * way back from one it never receives.
 *
 * Closing it end to end means teaching the backend controller to accept a return
 * destination per provider. That is a file in the Factuarea monorepo, it carries
 * its own security radius — "accept a destination from the caller" is the exact
 * shape of an open redirect — and this package may not touch the monorepo. It is
 * reported, not patched on the way past: `docs/LIMITATIONS.md` §1 and
 * `proposal.md ## Open questions (2)`.
 */

/**
 * Browsing context the account link must open in.
 *
 * `_top` breaks OUT of the Shopify admin's iframe and replaces the whole window.
 * Two independent reasons, and either one alone would be enough (task 13.2):
 *
 *   - SHOPIFY FORBIDS IT. An OAuth authorisation may not run inside the embedded
 *     frame. Attempting it does not produce a clean error either: Shopify's
 *     authorisation screen refuses to be framed, so the merchant gets a blank
 *     panel with nothing in it that explains why.
 *   - THE DESTINATION NEEDS ITS OWN SESSION. The Factuarea screen is served to a
 *     signed-in Factuarea user, with its own cookies. Inside a third-party frame
 *     those cookies are third-party cookies, which a growing share of browsers
 *     drop outright — so the same link would work for some merchants and
 *     silently sign out others.
 *
 * `_self` and `_parent` are both wrong: `_self` stays in the app frame, and
 * `_parent` climbs exactly one level, which is the admin's own frame and not the
 * top window. Neither leaves the admin.
 */
export const LINK_ACCOUNT_TARGET = '_top';

/**
 * `rel` of the anchor form, kept next to the target it accompanies.
 *
 * `noopener` severs the `window.opener` back-reference so the destination cannot
 * reach back into the page that opened it. With `target="_top"` this page is
 * being replaced anyway, so it is defence in depth rather than the load-bearing
 * part — but it costs one word, and the day somebody changes the target to
 * `_blank` it becomes load-bearing without anybody having to remember.
 */
export const LINK_ACCOUNT_REL = 'noopener';

/**
 * Path of the Factuarea screen the merchant is sent to.
 *
 * Not exported: it is one half of the destination contract and the other half is
 * the parameter names below. Callers ask for the whole URL, so no other module
 * needs the pieces, and a piece that can be imported is a piece that can be
 * recomposed slightly differently somewhere else.
 */
const LINK_ACCOUNT_PATH = '/settings/integrations';

/** Query parameter naming which integration the screen should start connecting. */
const CONNECT_PARAMETER = 'connect';

/** Query parameter carrying the canonical store domain. */
const SHOP_PARAMETER = 'shop';

/**
 * Provider slug, spelled exactly as the Factuarea backend spells it.
 *
 * It is the `{provider}` of `GET api/integrations/{provider}/oauth-url` and of
 * `GET /oauth/callback/{provider}`, and the `provider` column of the integration
 * record. One spelling, lowercase, no synonyms.
 */
const PROVIDER_SLUG = 'shopify';

/**
 * State of the merchant's Factuarea account as far as THIS app can tell.
 *
 * Three values, and the middle one is the entire point of this module. The
 * embedded screen owns how each is worded; this module owns which one is true
 * after the merchant presses the button.
 */
export type AccountLinkState = 'not_linked' | 'link_pending' | 'linked';

/**
 * Build the account-link URL for one store.
 *
 * @param config Only `factuareaBaseUrl` is read. It arrives already validated by
 *   `loadConfig()`: absolute, `http:`/`https:`, no query string, no fragment, no
 *   trailing slash — which is what lets this function concatenate rather than
 *   re-parse.
 * @param verifiedShopDomain The store domain as asserted by the VERIFIED session
 *   token — the `dest` claim, which is what `verifySessionToken()` returns and
 *   the only shop identity this app recognises. The name says "verified" because
 *   the argument that must NEVER be passed here is the `shop` query parameter of
 *   the current request: that is client data, it can say any store at all, and a
 *   link composed from it would send this merchant to authorise SOMEBODY ELSE'S
 *   store against their own Factuarea account (task 13.1).
 * @returns `<base>/settings/integrations?connect=shopify&shop=<domain>`.
 * @throws {ShopDomainRejected} `missing()` when the domain is blank,
 *   `malformed()` when it is not a permanent Shopify store domain. Nothing is
 *   composed: a link built from an unchecked value is a link that sends the
 *   merchant somewhere nobody chose.
 */
export function buildLinkAccountUrl(
	config: Pick<AppConfig, 'factuareaBaseUrl'>,
	verifiedShopDomain: string,
): string {
	const shop = normalizeShopDomain(verifiedShopDomain);

	// Values are percent-encoded one at a time rather than through
	// URLSearchParams: that class encodes a space as `+`, which is correct for a
	// form body and merely conventional in a query string, and this URL is read
	// by a PHP router, a React router and a human debugging a support ticket. One
	// spelling, and it is the one every reader decodes the same way.
	const query =
		`${CONNECT_PARAMETER}=${encodeURIComponent(PROVIDER_SLUG)}` +
		`&${SHOP_PARAMETER}=${encodeURIComponent(shop)}`;

	return `${config.factuareaBaseUrl}${LINK_ACCOUNT_PATH}?${query}`;
}

/** The anchor attributes the embedded screen renders for the account link. */
export interface LinkAccountAnchorAttributes {
	readonly href: string;
	readonly target: typeof LINK_ACCOUNT_TARGET;
	readonly rel: typeof LINK_ACCOUNT_REL;
}

/**
 * The attributes of the account-link control, as a value the screen interpolates.
 *
 * TWO FORMS ARE CORRECT, and both end up in the same browsing context, so the
 * screen may use either:
 *
 *   - MARKUP: `<a href="…" target="_top" rel="noopener">`, which is what this
 *     function returns and what works with JavaScript disabled or still loading.
 *   - APP BRIDGE: `open(url, '_top')`, the navigation call the admin bridge
 *     exposes. It is the form to prefer when the screen is already scripting the
 *     press — an external origin opened through the bridge is the documented way
 *     to leave the embedded frame, and the bridge handles the admin's own
 *     bookkeeping around the navigation.
 *
 * What is NOT correct, in either form, is anything that stays inside the frame:
 * `window.location.assign(url)` from the embedded document, a plain `<a>` with no
 * target, or `target="_self"`. Those navigate the app's own frame, which is the
 * one place Shopify will not run an authorisation — see `LINK_ACCOUNT_TARGET`.
 *
 * Returned frozen: the screen interpolates these into a document, and a caller
 * that could rewrite `target` here could turn the link into the one shape this
 * module exists to prevent.
 */
export function linkAccountAnchorAttributes(url: string): Readonly<LinkAccountAnchorAttributes> {
	return Object.freeze({
		href: url,
		target: LINK_ACCOUNT_TARGET,
		rel: LINK_ACCOUNT_REL,
	});
}

/**
 * The account state immediately after the merchant launches the link.
 *
 * It is `link_pending`, and it is NOT `linked`. The distinction is the whole of
 * task 13.3 and it is worth stating plainly, because the shortcut is tempting and
 * costs nothing at the moment it is taken:
 *
 * PRESSING THE BUTTON PROVES NOTHING. It proves the merchant opened a page. From
 * here, every one of these ends with a merchant who is not linked: they never
 * had a Factuarea account, they signed in as the wrong company, their plan does
 * not include the integrations module, they declined Shopify's screen, they
 * closed the tab. This app is not told about any of them — it does not receive
 * the callback (see §3 of the module docblock), so it cannot observe the outcome
 * at all.
 *
 * Marking the account linked on the press would therefore be a claim about
 * something unobserved, and it is the cheap lie that produces the expensive
 * support ticket: the screen says "connected", nothing is ever invoiced, and the
 * merchant has no way to work out why. `link_pending` says exactly what is known
 * — the link was started, the confirmation has not arrived — and the screen only
 * moves to `linked` when Factuarea itself confirms it on a later load.
 */
export function linkStateAfterLaunch(): 'link_pending' {
	return 'link_pending';
}
