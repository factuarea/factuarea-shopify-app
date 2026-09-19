import type { GrantCoverage } from '../contract/types.js';
import { linkAccountAnchorAttributes } from './linkAccount.js';
import { reauthoriseAnchorAttributes } from './reauthorise.js';
import { missingPermissionConsequence, SCREEN_STRINGS, type LinkState } from './strings.js';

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
 *
 *
 * ## Three blocks, and the third one claims nothing either
 *
 * The screen paints the store, the connection and — since this app started asking
 * for write permissions — the PERMISSIONS this store has granted. The third block
 * obeys the two rules the connection block already obeys (`design.md` D10): no
 * message says that something is happening while it is not, and every state
 * carries its next step.
 *
 * Three things follow from that, and all three are structural rather than
 * editorial:
 *
 *   - AN UNREADABLE GRANT IS NOT A STATE OF THE PERMISSIONS. {@link
 *     PermissionsState} is a union, so "the grant could not be read" and "this is
 *     what the grant covers" cannot both be represented at once — a pair of
 *     booleans would have let a caller ask for both and left this file to pick.
 *     When the grant could not be read the block is LEFT OUT and a notice says
 *     why, which is what its own sentence promises the merchant.
 *   - THE RE-AUTHORISATION ACTION APPEARS ONLY WHERE IT HAS WORK TO DO. A store
 *     that granted everything is offered nothing, because an action that does
 *     nothing teaches a merchant that this screen asks for things at random.
 *   - NO SENTENCE IS ASSEMBLED HERE. Every word in the block is one value of
 *     `src/ui/strings.ts`, including the sentence of each missing permission,
 *     which is looked up by identifier rather than composed around it. A
 *     permission identifier is not an explanation, and it reaches the document
 *     only as an attribute, escaped, for an operator reading the markup.
 */

/**
 * Where the admin bridge comes from. See the module docblock — this address is
 * fixed by Shopify and a copy of the script is prohibited.
 */
export const APP_BRIDGE_SCRIPT_SRC = 'https://cdn.shopify.com/shopifycloud/app-bridge.js';

/** Re-exported so a caller composing a state needs one import, not two. */
export type { LinkState };

/**
 * What the screen knows about the permissions this store has granted.
 *
 * A UNION AND NOT A PAIR OF FIELDS, and that is the whole design of this type.
 * There are three things the screen can be in a position to say — everything is
 * granted, something is missing, nobody could find out — and the third one is not
 * a state of the permissions at all: it is the ABSENCE of one. Modelled as
 * `{ covered: boolean; available: boolean }` the type would admit
 * `{ covered: true, available: false }`, which reads as "everything is granted
 * and we could not check", and every reader of the state would have to remember
 * which of the two wins. Here the compiler remembers instead: `coverage` exists
 * only on the branch where it was observed, so there is no way to paint a grant
 * nobody read (`design.md` D10, and the closing note of `SCREEN_STRINGS.notices`).
 *
 * A FAILED QUESTION IS NEITHER ANSWER. `unavailable` must not fall back to
 * "everything is granted", which would claim a consent nobody observed, nor to
 * "something is missing", which would send a merchant to re-authorise a store
 * that may need nothing. Both directions mislead, so neither is taken: the block
 * is left out and the merchant is told that it was left out rather than guessed.
 */
export type PermissionsState =
	| {
			/** The grant came back from Shopify and was compared against the declared set. */
			readonly outcome: 'read';

			/**
			 * What that grant covers and what it does not, as
			 * `src/security/grantCoverage.ts` computed it. `missing` arrives in the
			 * order the declared set enumerates its permissions, and this file paints
			 * it in that order rather than sorting it: two loads of the same screen
			 * have to read the same way round.
			 */
			readonly coverage: GrantCoverage;
	  }
	| {
			/**
			 * Shopify did not answer when asked which permissions this store granted.
			 *
			 * No field accompanies it. There is nothing true to carry: the reason the
			 * question failed is an operator's concern and lives in the access record,
			 * and the merchant's answer is one sentence that does not vary
			 * (`SCREEN_STRINGS.notices.permissionStateUnavailable`).
			 */
			readonly outcome: 'unavailable';
	  };

/**
 * Everything the screen paints, decided before rendering starts.
 *
 * The rendering function is pure: it reads no clock, no environment and no store,
 * so a test asserts on the document produced by a state rather than on a screen
 * assembled from ambient values.
 *
 * THREE FIELDS ARE NOT IN THE FROZEN SKETCH of this type, and all three are
 * deliberate. `apiKey` is here because `renderSettingsScreen` takes exactly one
 * argument (`src/contract/constants.ts`, section 2) and the document cannot be
 * written without the application's client id — the alternative was a second
 * parameter, which would have broken the frozen signature. `notices` is here
 * because a transient upstream failure has to reach the merchant as a sentence on
 * the screen, and the sketch had one optional slot where two independent things
 * can go wrong at once. `reauthoriseUrl` is here for the reason written on the
 * field itself: composing it would make this function read configuration, and the
 * sketch names the permission state without saying where the address of the
 * action comes from.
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
	 * What this store has granted, or that nobody could find out.
	 *
	 * Decided before rendering by `src/ui/embedded.ts`, from the SAME Admin API
	 * query that proves the credential and reads the store name, compared against
	 * the declared set by `src/security/grantCoverage.ts`. See
	 * {@link PermissionsState} for why the failure is a branch of the union rather
	 * than a flag beside it.
	 */
	readonly permissions: PermissionsState;

	/**
	 * Where the re-authorisation action goes.
	 *
	 * Composed by `src/ui/reauthorise.ts` from the configured app URL and the shop
	 * domain of the VERIFIED session token, exactly as `linkAccountUrl` is composed
	 * by `src/ui/linkAccount.ts` from the same verified domain. It arrives ALREADY
	 * BUILT for one reason that is not style: `buildReauthoriseUrl()` reads the
	 * configuration, and this function reads nothing (see
	 * {@link renderSettingsScreen}). Calling it from here would put the environment
	 * back inside a pure renderer and take the destination out of the state a test
	 * can write down.
	 *
	 * Present whether or not anything is missing; whether the action is PAINTED is
	 * decided here, from the permission state.
	 */
	readonly reauthoriseUrl: string;

	/**
	 * Things that went wrong somewhere else, in the merchant's words.
	 *
	 * Empty in the ordinary case. Values come from `SCREEN_STRINGS.notices`; the
	 * screen never invents a sentence for a failure.
	 *
	 * ONE NOTICE IS NOT THE CALLER'S TO ADD: an unreadable grant produces
	 * `SCREEN_STRINGS.notices.permissionStateUnavailable` here, from
	 * {@link PermissionsState}, so that the missing block and the sentence
	 * explaining it can never be separated by a caller who set one and forgot the
	 * other. A caller that pushes it anyway is not punished with a duplicate; see
	 * {@link noticesFor}.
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
 * The re-authorisation action is the same kind of anchor, with the same target,
 * for one of the same two reasons: Shopify will not run an authorisation inside
 * the admin's frame either. Its attributes come from `src/ui/reauthorise.ts`
 * rather than being spelled out here, so the rule lives in one place and a change
 * to it shows up in one diff.
 *
 * THIS FUNCTION READS NOTHING. No clock, no environment, no store, no
 * configuration: every value it paints arrived in `state`. That is what lets a
 * test assert on the document a state produces rather than on a screen assembled
 * from ambient values, and it is why both destinations arrive already composed —
 * see {@link SettingsScreenState.reauthoriseUrl}.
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
${renderNotices(noticesFor(state))}<section class="block" aria-labelledby="store-label">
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
${renderPermissions(state.permissions, state.reauthoriseUrl)}<footer class="footer">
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

/**
 * The permission block, or nothing at all.
 *
 * NOTHING AT ALL is the answer when the grant could not be read, and it is the
 * whole of task 11.5: a heading with no state under it would be a block that says
 * something without saying what, and a state painted from an unread grant would
 * be an invention. The merchant is not left guessing either — the notice added by
 * {@link noticesFor} is on the screen, and its own words are that the permission
 * state "is left out rather than guessed".
 *
 * When the grant WAS read the block has the same three lines as the connection
 * block — status, explanation, next step — because the two answer the same shape
 * of question and a merchant should not have to learn a second layout to read the
 * second one. Under them go the sentences of what is missing, and under those the
 * action, which appears only while there is something for it to fix.
 *
 * `data-permissions-state` is the hook a test asserts on, in the shape
 * `data-link-state` already established: the words on the screen are
 * translatable, editable copy, and a test that recognised the state by its
 * sentence would fail the day somebody improves the sentence.
 */
function renderPermissions(permissions: PermissionsState, reauthoriseUrl: string): string {
	if (permissions.outcome === 'unavailable') {
		return '';
	}

	const covered = permissions.coverage.covered;
	const strings = covered ? SCREEN_STRINGS.permissions.granted : SCREEN_STRINGS.permissions.missing;

	// `covered` rather than the length of `missing`: the two are tied by the
	// contract of `GrantCoverage` — `missing` is empty exactly when `covered` is
	// true — and keying the status line and the action off the SAME field is what
	// makes it impossible to tell a merchant that something is missing and then
	// offer them no way to fix it.
	const offersAction = !covered && isRenderableDestination(reauthoriseUrl);

	return `<section class="block" aria-labelledby="permissions-label">
<h2 class="label" id="permissions-label">${escapeHtml(SCREEN_STRINGS.permissionsLabel)}</h2>
<p class="state-status" data-permissions-state="${escapeHtml(covered ? 'granted' : 'missing')}">${escapeHtml(
		strings.status,
	)}</p>
<p class="state-explanation">${escapeHtml(strings.explanation)}</p>
<p class="state-next-step">${escapeHtml(strings.nextStep)}</p>
${renderMissingConsequences(permissions.coverage.missing)}${
		offersAction ? renderReauthoriseAction(reauthoriseUrl) : ''
	}</section>
`;
}

/**
 * One sentence per missing permission, in the order the declared set enumerates
 * them.
 *
 * THE ORDER IS THE ONE THAT ARRIVED. `GrantCoverage.missing` is documented as
 * coming in declared order, so this function iterates rather than sorts: sorting
 * here would be a second opinion about an order that already has an owner, and
 * the two would drift.
 *
 * THE SENTENCE IS LOOKED UP, NEVER COMPOSED. `missingPermissionConsequence()`
 * owns the table, and a permission it does not know produces NO markup at all —
 * not a blank bullet, and above all not the identifier standing in for the
 * sentence. There is nothing true to say about a permission this app never asked
 * for, and `write_third_party_fulfillment_orders` on its own tells a merchant the
 * name of something they cannot act on (`src/ui/strings.ts`,
 * {@link missingPermissionConsequence}). It cannot arise from a coverage result —
 * the table is total over the declared set and the compiler holds it that way —
 * so this is the behaviour on a path that should not exist rather than a case
 * that is expected.
 *
 * The identifier still reaches the document, escaped, as `data-permission`: it is
 * what an operator reading the markup of a support ticket needs, and an attribute
 * is where it can be without becoming an explanation the merchant reads.
 */
function renderMissingConsequences(missing: readonly string[]): string {
	const items = missing
		.map((permission) => {
			const consequence = missingPermissionConsequence(permission);

			return consequence === undefined
				? undefined
				: `<li class="consequence" data-permission="${escapeHtml(permission)}">${escapeHtml(consequence)}</li>`;
		})
		.filter((item): item is string => item !== undefined);

	if (items.length === 0) {
		return '';
	}

	return `<ul class="consequences">
${items.join('\n')}
</ul>
`;
}

/**
 * The re-authorisation action, its destination and the warning that it leaves the
 * admin.
 *
 * The three anchor attributes come from `src/ui/reauthorise.ts` for the same
 * reason {@link renderLinkAction} takes its own from `src/ui/linkAccount.ts`:
 * `target="_top"` is a decision with a written argument behind it, and a second
 * copy of it here is a copy that can be edited without anyone reading the reason.
 *
 * The note underneath is not decoration. It says, BEFORE the press, that pressing
 * changes nothing on this screen — the permissions are read again on the next
 * load — which is the sentence that stops a merchant from pressing, seeing the
 * same block, and opening a support ticket about a button that "does not work"
 * (`design.md` D11).
 */
function renderReauthoriseAction(destination: string): string {
	const anchor = reauthoriseAnchorAttributes(destination);

	return `<p class="action"><a class="action-link" href="${escapeHtml(anchor.href)}" target="${escapeHtml(
		anchor.target,
	)}" rel="${escapeHtml(anchor.rel)}">${escapeHtml(SCREEN_STRINGS.reauthoriseAction)}</a></p>
<p class="note">${escapeHtml(SCREEN_STRINGS.reauthoriseActionNote)}</p>
`;
}

/**
 * The notices to paint: the caller's, plus the one an unreadable grant produces.
 *
 * DERIVED HERE RATHER THAN ASKED OF THE CALLER, because the notice and the
 * missing block are two halves of one answer. A caller that set the state and
 * forgot the notice would serve a screen with no permission block and no
 * explanation for its absence, which is the "nobody looked" the strings module
 * exists to prevent; and the caller cannot add it for a state that does not need
 * it, because this function is the only thing that reads the state.
 *
 * A caller that pushes it as well gets one copy, not two. The check is an
 * equality against the one value that can be duplicated this way, not a general
 * de-duplication of `notices`: two DIFFERENT notices are two different failures
 * and both belong on the screen.
 */
function noticesFor(state: SettingsScreenState): readonly string[] {
	const unavailable = SCREEN_STRINGS.notices.permissionStateUnavailable;

	if (state.permissions.outcome !== 'unavailable' || state.notices.includes(unavailable)) {
		return state.notices;
	}

	return [...state.notices, unavailable];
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
 * cache header from an app whose entire surface is five receivers and one screen,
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
	'.consequences{margin:.75rem 0 0;padding:0 0 0 1.25rem}',
	'.consequence{margin:.35rem 0 0}',
	'.action{margin:1rem 0 0}',
	'.action-link{display:inline-block;padding:.55rem 1rem;border-radius:.375rem;background:#202223;color:#fff;text-decoration:none;font-weight:600}',
	'.action-link:focus-visible{outline:2px solid #202223;outline-offset:2px}',
	'.notices{margin:0 0 1.25rem;padding:1rem 1.25rem;background:#fff8db;border:1px solid #e1b878;border-radius:.5rem}',
	'.notice{margin:0}',
	'.notice + .notice{margin-top:.5rem}',
	'.footer{margin:0}',
	'.note{margin:0 0 .5rem;color:#6d7175;font-size:.9rem}',
].join('');
