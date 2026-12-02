import { loadConfig, type AppConfig } from '../config/env.js';
import { ROUTES } from '../contract/constants.js';
import { normalizeShopDomain } from '../security/shopDomain.js';
import { LINK_ACCOUNT_REL, LINK_ACCOUNT_TARGET } from './linkAccount.js';

/**
 * The re-authorisation seam: where a merchant whose store granted less than this
 * app asks for leaves the settings screen to widen the grant.
 *
 * Two small pure functions and two constants. It composes a URL and it says how
 * that URL must be opened. It navigates nothing, reads no store and touches no
 * session, so the embedded screen (`src/ui/embedded.ts`) and the renderer
 * (`src/ui/render.ts`) inject it rather than reimplementing it, and every rule
 * below is asserted in `test/reauthorise.test.ts` without a browser.
 *
 *
 * ## 1. Why a link has to exist at all
 *
 * Shopify does not re-consent an installed store by itself. When this app widens
 * the set it declares — as it just did, from two read permissions to seven
 * (`src/contract/constants.ts` §1) — every store that installed under the old
 * set keeps its old grant, and no notice, no version and no background job can
 * change that: only the merchant can, by walking through their store's
 * permission screen once more.
 *
 * So the app has to ASK, in the one place the merchant is already looking, and
 * the asking has to be a link they can press. Without it the outbound lane of
 * the connector stays permanently refused for that store, with a typed failure
 * in the Factuarea backend that names the missing permission and a merchant who
 * is never told what to do about it.
 *
 *
 * ## 2. The destination is this app's own install entry
 *
 *     <APP_URL><ROUTES.installEntry>?shop=<canonical store domain>
 *
 * Not Shopify's `/admin/oauth/authorize` address directly. That one is composed
 * by `src/oauth/authorizeUrl.ts` from the application identifier, the requested
 * set, the registered return address and a SINGLE-USE state minted by
 * `src/security/installState.ts`. A link that skipped the entry point would have
 * to mint that state here — a second place issuing install state, which is the
 * one thing that module exists to prevent — or travel without one, which the
 * return leg refuses. Pointing at the entry point instead means the authorisation
 * is started exactly the way every other authorisation in this app is started.
 *
 * The path is read from `ROUTES` and never spelled as a literal: the router
 * serves the same constant, so the link cannot end up pointing at an address
 * this app stopped answering.
 *
 * The destination is ABSOLUTE, and that is why this function needs the
 * configuration at all. The merchant presses INSIDE the Shopify admin's frame,
 * whose origin is the admin's and not this app's, so a relative path would
 * resolve against `admin.shopify.com` and 404 there. `buildLinkAccountUrl` takes
 * a base URL for exactly the same reason.
 *
 *
 * ## 3. THE STORE IS THE ONE THE TOKEN ASSERTS, NEVER THE ONE THE QUERY CLAIMS
 *
 * The same rule as the account link, and it is here for the same reason. The
 * `shop` parameter of the current request is client data: it can name any store
 * at all, including one the person pressing has nothing to do with. A destination
 * composed from it would send THIS merchant to the permission screen of SOMEBODY
 * ELSE'S store — an authorisation that succeeds, a token that works, and a
 * connection to a store nobody chose.
 *
 * The only shop identity this app recognises is the `dest` claim of a session
 * token whose signature verified, which is what `verifySessionToken()` returns.
 * The parameter of `buildReauthoriseUrl` is named for it so that passing the
 * wrong thing has to be written down and read.
 *
 * The value is then normalised rather than merely inspected, with the module
 * that owns that rule (`src/security/shopDomain.ts`), and a value that is not a
 * permanent store domain is REJECTED with nothing composed. Repairing one would
 * be the silent failure this whole package refuses to have: a link to a valid,
 * reachable, perfectly public Shopify host that belongs to another merchant.
 *
 *
 * ## 4. What this module does NOT decide
 *
 *   - IT DOES NOT CHANGE ANY STATE. Pressing the link proves the merchant opened
 *     a page. The grant is re-read on the NEXT load of the screen, from the same
 *     Admin API query that proves the credential, and until then the screen keeps
 *     saying what is still missing. Claiming the permissions were granted at the
 *     moment of the press is the cheap lie that produces the expensive support
 *     ticket, and `linkStateAfterLaunch()` in `./linkAccount.ts` refuses it for
 *     the same reason.
 *   - IT DOES NOT DECIDE WHAT THE INSTALL ENTRY ANSWERS. Measured on 2026-09-19,
 *     `src/oauth/installEntry.ts` verified a browser request signature over the
 *     whole query before reading anything out of it and rejected EVERY arrival
 *     whose signature did not verify, an ABSENT one included — and a press from
 *     the settings screen carries none, because the merchant composed the
 *     navigation and Shopify did not, so the very link this module exists to
 *     compose ended in a 400.
 *
 *     That was closed inside this same change (`design.md` D11, correction
 *     D-E127.7), and what that module does TODAY is sort an arrival by the
 *     signature outcome alone. ABSENT is a merchant-initiated arrival: the shop
 *     domain is normalised and the browser is redirected straight to that store's
 *     permission screen with a freshly minted state, without the stored record
 *     being read or written and without a single query to Shopify. A signature
 *     that is PRESENT and does not verify is still rejected with 400 and an empty
 *     body, because naming a real store the signer never named is precisely the
 *     attack. Admitting a merchant-initiated arrival is that module's decision and
 *     lives in that module; this one composes the address and says so here rather
 *     than leaving the next reader to discover it.
 */

/**
 * Browsing context the re-authorisation link must open in.
 *
 * REUSED from the account link rather than duplicated, because it is the same
 * value for the same reason and not a coincidence of spelling (task 8.4): both
 * links leave the Shopify admin's iframe, and the rule that forces them out of
 * it is one rule. Shopify will not run an authorisation inside the embedded
 * frame — its permission screen refuses to be framed, so the merchant gets a
 * blank panel with nothing in it that explains why — and `_self` stays in this
 * app's frame while `_parent` climbs one level, to the admin's frame rather than
 * to the top window.
 *
 * Aliased under a name of this module's own so that call sites read as what they
 * are. If the two ever stop being the same rule — they have not, and the reason
 * above is the whole of why — this is the line that changes, and the change is
 * visible in a diff instead of being spread across two literals.
 */
export const REAUTHORISE_TARGET = LINK_ACCOUNT_TARGET;

/**
 * `rel` of the anchor form, kept next to the target it accompanies, and reused
 * from the account link for the same reason as the target above.
 *
 * `noopener` severs the `window.opener` back-reference so the destination cannot
 * reach back into the page that opened it. With `target="_top"` this page is
 * being replaced anyway, so it is defence in depth rather than the load-bearing
 * part — but it costs one word, and the day somebody changes the target to
 * `_blank` it becomes load-bearing without anybody having to remember.
 */
export const REAUTHORISE_REL = LINK_ACCOUNT_REL;

/**
 * Query parameter carrying the canonical store domain.
 *
 * Spelled to match what the install entry reads out of the query
 * (`src/oauth/installEntry.ts`). Not exported: it is one half of a destination
 * contract whose other half is the path, callers ask for the whole URL, and a
 * piece that can be imported is a piece that can be recomposed slightly
 * differently somewhere else.
 */
const SHOP_PARAMETER = 'shop';

/**
 * Build the re-authorisation URL for one store.
 *
 * @param verifiedShopDomain The store domain as asserted by the VERIFIED session
 *   token — the `dest` claim. The name says "verified" because the argument that
 *   must NEVER be passed here is the `shop` query parameter of the current
 *   request; see §3 of the module docblock for what that produces.
 * @param config Only `appUrl` is read. It arrives already validated by
 *   `loadConfig()`: absolute, `http:`/`https:`, no query string, no fragment, no
 *   trailing slash — which is what lets this function concatenate rather than
 *   re-parse. Defaults to reading it, and every caller in this app injects the
 *   one it already loaded; the default exists so the frozen one-argument call in
 *   `../contract/constants.js` stays callable exactly as written, the same
 *   arrangement `buildAuthorizeUrl()` uses.
 * @returns `<app base>/auth?shop=<domain>`, absolute.
 * @throws {ShopDomainRejected} `missing()` when the domain is blank,
 *   `malformed()` when it is not a permanent Shopify store domain. Nothing is
 *   composed: a link built from an unchecked value is a link that sends the
 *   merchant somewhere nobody chose.
 */
export function buildReauthoriseUrl(
	verifiedShopDomain: string,
	config: Pick<AppConfig, 'appUrl'> = loadConfig(),
): string {
	const shop = normalizeShopDomain(verifiedShopDomain);

	// Percent-encoded rather than assembled through URLSearchParams: that class
	// encodes a space as `+`, which is correct for a form body and merely
	// conventional in a query string, and this URL is read by this app's own
	// router and by a human debugging a support ticket. One spelling, and it is
	// the one every reader decodes the same way.
	//
	// The normalised domain has nothing in it that needs encoding, so today this
	// is a no-op. It stays because it is the defence that is still standing on
	// the day the normaliser accepts one more character.
	const query = `${SHOP_PARAMETER}=${encodeURIComponent(shop)}`;

	return `${config.appUrl}${ROUTES.installEntry}?${query}`;
}

/** The anchor attributes the embedded screen renders for the re-authorisation control. */
export interface ReauthoriseAnchorAttributes {
	readonly href: string;
	readonly target: typeof REAUTHORISE_TARGET;
	readonly rel: typeof REAUTHORISE_REL;
}

/**
 * The attributes of the re-authorisation control, as a value the screen
 * interpolates.
 *
 * TWO FORMS ARE CORRECT, and both end up in the same browsing context, so the
 * screen may use either:
 *
 *   - MARKUP: `<a href="…" target="_top" rel="noopener">`, which is what this
 *     function returns and what works with JavaScript disabled or still loading.
 *   - APP BRIDGE: `open(url, '_top')`, the navigation call the admin bridge
 *     exposes, which is the form to prefer when the screen is already scripting
 *     the press.
 *
 * What is NOT correct, in either form, is anything that stays inside the frame:
 * `window.location.assign(url)` from the embedded document, a plain `<a>` with
 * no target, or `target="_self"`. Those navigate this app's own frame, which is
 * the one place Shopify will not run an authorisation — see
 * {@link REAUTHORISE_TARGET}.
 *
 * Returned frozen: the screen interpolates these into a document, and a caller
 * that could rewrite `target` here could turn the link into the one shape this
 * module exists to prevent.
 */
export function reauthoriseAnchorAttributes(url: string): Readonly<ReauthoriseAnchorAttributes> {
	return Object.freeze({
		href: url,
		target: REAUTHORISE_TARGET,
		rel: REAUTHORISE_REL,
	});
}
