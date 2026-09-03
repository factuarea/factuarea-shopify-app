import { linkAccountAnchorAttributes } from './linkAccount.js';
import { SCREEN_STRINGS, type LinkState } from './strings.js';

/**
 * The embedded settings screen, as one HTML document.
 *
 *
 * ## The admin bridge library is LOADED FROM SHOPIFY. Never bundled
 *
 * This is a rule of the App Store review, not a preference, and breaking it is a
 * rejection rather than a warning:
 *
 *     A PUBLIC APP MUST LOAD THE ADMIN BRIDGE FROM
 *     `https://cdn.shopify.com/shopifycloud/app-bridge.js`,
 *     AND MUST NOT SHIP, VENDOR, PROXY, MIRROR OR PIN A COPY OF IT.
 *
 * Shopify ships that script unversioned on purpose: the admin and the bridge are
 * two halves of one moving contract, and Shopify updates them together. A copy in
 * this repository — vendored into the image, re-served from this app's own origin,
 * pinned to a version, or fetched at build time — freezes one half of that
 * contract. What it produces is not a build error. It is an embedded screen that
 * keeps working for months and then stops resizing, stops receiving navigation, or
 * stops being able to mint a session token, on a day nobody deployed anything.
 *
 * The consequences are also why `package.json` has no runtime dependency for it,
 * and why this file writes the URL out as a constant instead of reading it from
 * configuration: a configurable CDN origin is a copy waiting for an operator to
 * point it somewhere else.
 *
 * The `shopify-api-key` meta tag has to come BEFORE the script, because the script
 * reads it while it initialises. It carries the application's client id, which is
 * public — it travels in every authorisation URL the merchant sees — and it is NOT
 * the client secret, which never leaves the server.
 *
 *
 * ## Everything interpolated is escaped, and there is no template engine
 *
 * The document is a template string, so every value spliced into it goes through
 * {@link escapeHtml} at the splice. That is the whole safety argument, and it
 * only holds while it has no exceptions — a single unescaped interpolation is
 * enough, and the values here are not all ours: the store name comes back from
 * Shopify and is whatever the merchant typed into their own settings.
 *
 * There is no template engine because there is no dependency: the package ships
 * zero runtime dependencies (`design.md` D3), and one screen with four states
 * does not pay for one.
 *
 *
 * ## No script of our own, and no client-side state
 *
 * The only script on the page is Shopify's bridge. The connection state is decided
 * on the server, painted into the document and read again on the next load; the
 * screen keeps nothing in browser storage. Two reasons, and both are correctness
 * rather than minimalism: storage inside a third-party iframe is blocked or
 * partitioned by several browsers, so a state kept there would be present on some
 * merchants' machines and absent on others' with no way to tell which; and a state
 * the browser remembers is a second source of truth that can outlive the thing it
 * describes, which is exactly the "it says connected and nothing is invoiced"
 * failure the state messages exist to prevent.
 */

/**
 * Where the admin bridge comes from. See the module docblock — this address is
 * fixed by Shopify and a copy of the script is prohibited.
 */
export const APP_BRIDGE_SCRIPT_SRC = 'https://cdn.shopify.com/shopifycloud/app-bridge.js';

/** Re-exported so a caller composing a state needs one import, not two. */
export type { LinkState };

/**
 * Everything the screen paints, decided before rendering starts.
 *
 * The rendering function is pure: it reads no clock, no environment and no store,
 * so a test asserts on the document produced by a state rather than on a screen
 * assembled from ambient values.
 *
 * TWO FIELDS ARE NOT IN THE FROZEN SKETCH of this type, and both are deliberate.
 * `apiKey` is here because `renderSettingsScreen` takes exactly one argument
 * (`src/contract/constants.ts`, section 2) and the document cannot be written
 * without the application's client id — the alternative was a second parameter,
 * which would have broken the frozen signature. `notices` is here because a
 * transient upstream failure has to reach the merchant as a sentence on the
 * screen, and the sketch had one optional slot where two independent things can
 * go wrong at once.
 */
export interface SettingsScreenState {
	/**
	 * The application's `client_id` (`AppConfig.shopifyClientId`), for the
	 * `shopify-api-key` meta tag the bridge reads. Public, and never the secret.
	 */
	readonly apiKey: string;

	/** The store's own name, as the merchant set it in Shopify. Decoration, never an identity. */
	readonly shopName: string;

	/** Permanent `<store>.myshopify.com` domain. The identity, and it comes from the verified token. */
	readonly shopDomain: string;

	/** Which of the four connection states this store is in. */
	readonly link: LinkState;

	/**
	 * Where the account link action goes.
	 *
	 * Composed by `src/ui/linkAccount.ts` from the configured Factuarea base URL
	 * and the shop domain of the VERIFIED token. Rendered as a top-level
	 * navigation; see {@link renderSettingsScreen}.
	 */
	readonly linkAccountUrl: string;

	/**
	 * Things that went wrong somewhere else, in the merchant's words.
	 *
	 * Empty in the ordinary case. Values come from `SCREEN_STRINGS.notices`; the
	 * screen never invents a sentence for a failure.
	 */
	readonly notices: readonly string[];

	/**
	 * Set when the pinned Shopify API version is inside its warning margin.
	 *
	 * Separate from `notices` because it is not a failure of this request and it
	 * asks nothing of the merchant; it is rendered quietly, at the end.
	 */
	readonly apiVersionWarning?: string | undefined;
}

/** The five characters that can end a piece of text and start markup. */
const HTML_ESCAPES: ReadonlyMap<string, string> = new Map([
	['&', '&amp;'],
	['<', '&lt;'],
	['>', '&gt;'],
	['"', '&quot;'],
	["'", '&#39;'],
]);

/** Characters {@link escapeHtml} replaces. `&` is in the class first, and the map applies once per character. */
const HTML_ESCAPE_PATTERN = /[&<>"']/g;

/**
 * Makes a value safe to splice into markup, in text and in a quoted attribute
 * alike.
 *
 * Both apostrophe and double quote are escaped so one function covers both
 * positions: an escaper that only handled text would be correct until somebody
 * used it in an attribute, and the two would look identical at the call site.
 *
 * `&` is replaced by the same single pass as the rest — the pattern matches each
 * character once and the map is consulted per match — so an already-escaped entity
 * is escaped again rather than left alone. That is the right direction: rendering
 * `&amp;amp;` shows a merchant an ugly ampersand, while failing to escape one
 * shows them somebody else's markup.
 *
 * @param value Any text.
 * @returns The same text with the five markup characters replaced by entities.
 */
export function escapeHtml(value: string): string {
	return value.replace(HTML_ESCAPE_PATTERN, (character) => HTML_ESCAPES.get(character) ?? character);
}

/**
 * Whether a destination may be rendered as a link.
 *
 * Only absolute HTTPS. This is defence in depth rather than validation of our own
 * data: the destination is composed by another module from configured values, so
 * a `javascript:` or `data:` URL cannot arrive from a merchant. It can arrive from
 * a misconfiguration, and an anchor is the one place in this document where a
 * value becomes executable, so the check is cheap and the failure it prevents is
 * not.
 */
function isRenderableDestination(value: string): boolean {
	return value.startsWith('https://');
}

/** Connection states that still offer the link action. */
const STATES_OFFERING_THE_LINK_ACTION: readonly LinkState[] = ['not_linked', 'link_pending'];

/**
 * Renders the whole settings screen.
 *
 * The account link is an ordinary anchor with `target="_top"`, which is what makes
 * the navigation TOP-LEVEL: it replaces the whole tab instead of loading inside
 * the admin's iframe. That is required twice over — Shopify does not allow an
 * authorisation to run inside the frame, and the destination needs a Factuarea
 * session that cannot be established inside it either. It is an anchor rather than
 * a scripted navigation so that the behaviour is in the markup, where a reviewer
 * and a test can both see it, instead of in a listener that has to run first.
 *
 * @param state Everything to paint. See {@link SettingsScreenState}.
 * @returns A complete HTML document, ready to be sent with
 *          `Content-Type: text/html; charset=utf-8`.
 */
export function renderSettingsScreen(state: SettingsScreenState): string {
	const stateStrings = SCREEN_STRINGS.states[state.link];
	const offersLinkAction =
		STATES_OFFERING_THE_LINK_ACTION.includes(state.link) && isRenderableDestination(state.linkAccountUrl);

	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="shopify-api-key" content="${escapeHtml(state.apiKey)}">
<script src="${APP_BRIDGE_SCRIPT_SRC}"></script>
<title>${escapeHtml(SCREEN_STRINGS.documentTitle)}</title>
<style>${STYLESHEET}</style>
</head>
<body>
<main class="screen">
<h1 class="app-name">${escapeHtml(SCREEN_STRINGS.appName)}</h1>
${renderNotices(state.notices)}<section class="block" aria-labelledby="store-label">
<h2 class="label" id="store-label">${escapeHtml(SCREEN_STRINGS.storeLabel)}</h2>
<p class="store-name">${escapeHtml(state.shopName)}</p>
<p class="store-domain">${escapeHtml(state.shopDomain)}</p>
</section>
<section class="block" aria-labelledby="connection-label">
<h2 class="label" id="connection-label">${escapeHtml(SCREEN_STRINGS.connectionLabel)}</h2>
<p class="state-status" data-link-state="${escapeHtml(state.link)}">${escapeHtml(stateStrings.status)}</p>
<p class="state-explanation">${escapeHtml(stateStrings.explanation)}</p>
<p class="state-next-step">${escapeHtml(stateStrings.nextStep)}</p>
${offersLinkAction ? renderLinkAction(state.linkAccountUrl) : ''}</section>
<footer class="footer">
<p class="note">${escapeHtml(SCREEN_STRINGS.returnNote)}</p>
<p class="note">${escapeHtml(SCREEN_STRINGS.noChargeNote)}</p>
${state.apiVersionWarning === undefined ? '' : `<p class="note">${escapeHtml(state.apiVersionWarning)}</p>\n`}</footer>
</main>
</body>
</html>
`;
}

/**
 * The action, its destination and the warning that it leaves the admin.
 *
 * The three anchor attributes come from `src/ui/linkAccount.ts`, which owns the
 * decision that the navigation is TOP-LEVEL, rather than being spelled out here.
 * `target="_top"` is the whole of that decision — Shopify will not run an
 * authorisation inside the app's own frame, and the destination needs a Factuarea
 * session that cannot be established inside it either — and a second copy of it in
 * this file is a copy that can be edited without anyone reading the reason.
 */
function renderLinkAction(destination: string): string {
	const anchor = linkAccountAnchorAttributes(destination);

	return `<p class="action"><a class="action-link" href="${escapeHtml(anchor.href)}" target="${escapeHtml(
		anchor.target,
	)}" rel="${escapeHtml(anchor.rel)}">${escapeHtml(SCREEN_STRINGS.linkAction)}</a></p>
<p class="note">${escapeHtml(SCREEN_STRINGS.linkActionNote)}</p>
`;
}

/** Zero or more things that went wrong, above everything else on the screen. */
function renderNotices(notices: readonly string[]): string {
	if (notices.length === 0) {
		return '';
	}

	const items = notices.map((notice) => `<p class="notice">${escapeHtml(notice)}</p>`).join('\n');

	return `<section class="notices" role="status">
${items}
</section>
`;
}

/**
 * The whole appearance of the screen, inline.
 *
 * Inline rather than a served file because it removes a request, a route and a
 * cache header from an app whose entire surface is four receivers and one screen,
 * and because a stylesheet fetched from this app's origin inside the admin frame
 * is one more thing that can be blocked by a content policy on a merchant's
 * machine and nowhere else.
 *
 * It contains no text, so nothing here is visible copy: the language gate and the
 * screen test both read the document's text, and a rule that painted a label with
 * generated content would put a sentence somewhere neither of them looks.
 */
const STYLESHEET = [
	'*{box-sizing:border-box}',
	'body{margin:0;padding:1.5rem;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#202223;background:#f6f6f7}',
	'.screen{max-width:44rem;margin:0 auto}',
	'.app-name{margin:0 0 1.25rem;font-size:1.35rem;font-weight:600}',
	'.block{margin:0 0 1.25rem;padding:1.25rem;background:#fff;border:1px solid #e1e3e5;border-radius:.5rem}',
	'.label{margin:0 0 .5rem;font-size:.8rem;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:#6d7175}',
	'.store-name{margin:0;font-size:1.1rem;font-weight:600}',
	'.store-domain{margin:.15rem 0 0;color:#6d7175;font-variant-numeric:tabular-nums}',
	'.state-status{margin:0;font-weight:600}',
	'.state-explanation{margin:.5rem 0 0}',
	'.state-next-step{margin:.5rem 0 0;font-weight:600}',
	'.action{margin:1rem 0 0}',
	'.action-link{display:inline-block;padding:.55rem 1rem;border-radius:.375rem;background:#202223;color:#fff;text-decoration:none;font-weight:600}',
	'.action-link:focus-visible{outline:2px solid #202223;outline-offset:2px}',
	'.notices{margin:0 0 1.25rem;padding:1rem 1.25rem;background:#fff8db;border:1px solid #e1b878;border-radius:.5rem}',
	'.notice{margin:0}',
	'.notice + .notice{margin-top:.5rem}',
	'.footer{margin:0}',
	'.note{margin:0 0 .5rem;color:#6d7175;font-size:.9rem}',
].join('');
