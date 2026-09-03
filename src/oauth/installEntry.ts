import type { AppConfig } from '../config/env.js';
import type { AdminGraphQLClient } from '../admin/graphqlClient.js';
import { SHOP_SETTINGS_DOCUMENT, type ShopSettingsResult } from '../admin/documents.js';
import { ROUTES, STATUS } from '../contract/constants.js';
import { CredentialRevoked, ShopDomainRejected } from '../contract/errors.js';
import type { StoreSession } from '../contract/types.js';
import { verifyBrowserRequestSignature } from '../security/browserRequestSignature.js';
import { issueInstallState, type Clock } from '../security/installState.js';
import { normalizeShopDomain } from '../security/shopDomain.js';
import { TokenCipherError } from '../sessions/encryption.js';
import type { SessionStore } from '../sessions/sessionStore.js';
import { buildAuthorizeUrl } from './authorizeUrl.js';

/**
 * The path a merchant's browser arrives at when a store opens this app, and the
 * only path this app answers without a session token.
 *
 * It answers with a REDIRECT and with nothing else, and that sentence is the
 * whole requirement it exists to satisfy.
 *
 *
 * ## Nothing of this app's own is served before the authorisation. Ever.
 *
 * No sign-in page, no sign-up form, no welcome screen, no "do you already have a
 * Factuarea account?" check, no plan check, no cookie, no interstitial of any
 * kind. This is not a preference and it is not politeness: the App Store review
 * installs the app and expects Shopify's permission screen to be the FIRST thing
 * the merchant sees. Anything served before it is a rejection of the whole
 * submission, and the rejection arrives weeks later, from a third party, with no
 * appeal and no partial credit.
 *
 * Concretely, and so that a future edit has to argue with a sentence rather than
 * with an absence: this handler returns either a redirect or a rejection with an
 * EMPTY BODY. It never returns HTML. `test/installEntry.test.ts` asserts that on
 * all four paths the review walks, which is what makes the guarantee something
 * that can break a build instead of something somebody remembers.
 *
 * The merchant's Factuarea account is linked LATER, from the embedded screen,
 * after the store is authorised (`src/ui/linkAccount.ts`, `design.md` D2). That
 * ordering is the reason this handler needs to know nothing about Factuarea at
 * all.
 *
 *
 * ## Order of the checks, and why it is this one
 *
 *   1. SIGNATURE, over the decoded query, before anything is read out of it.
 *      A launch is a public URL anybody can call with any parameters they like;
 *      until the signature holds, `shop` is a claim and not a fact.
 *   2. SHOP DOMAIN, normalised and required to be a permanent Shopify domain.
 *      Rejected rather than repaired: reshaping it would authorise against a
 *      store that is not the merchant's, and that failure is invisible because
 *      the authorisation succeeds.
 *   3. STORED SESSION, and only now is any state of this app touched. A request
 *      that fails either check above leaves the session store exactly as it was.
 *
 * A rejection is {@link STATUS.installEntryRejected} — 400, and deliberately not
 * 401. There is nothing to authenticate at this path: a launch whose signature
 * does not verify is a malformed request, and answering 401 would invite a client
 * to retry with credentials that do not exist. The 401 this app owes the review
 * is the one its compliance receivers answer, and it lives there
 * (`src/webhooks/complianceGuard.ts`, `design.md` D5).
 *
 *
 * ## The reinstall has TWO independent paths, and both are needed
 *
 * A reinstall has to authorise again — the review tests it explicitly, by
 * uninstalling and reinstalling — and a stored session from the previous
 * installation must never be reused to skip that step.
 *
 *   - PATH ONE: the uninstall notice deletes the store's session
 *     (`src/webhooks/appUninstalled.ts`), so the next launch finds nothing here
 *     and authorises. This is the cheap path and it covers the normal case.
 *   - PATH TWO: when a session IS found, its credential is revalidated with one
 *     presentation query BEFORE anything is served, and a refusal authorises
 *     again.
 *
 * Why both, written out because dropping either one looks like a saving:
 *
 *   - relying on the notice ALONE leaves a window in which a dead session looks
 *     alive. The notice can be lost, the app can be down when it is delivered,
 *     the retries can run out, the store can reauthorise the application for
 *     other reasons. In that window the merchant opens the app, gets the screen,
 *     and every call behind it fails against a credential Shopify has already
 *     forgotten — with nothing on the screen able to say why.
 *   - relying on the REVALIDATION alone spends one Admin API call on every launch
 *     of every store, forever, to catch a case that is rare.
 *
 * With both, the common case is cheap and the rare case is correct. The reinstall
 * test is written against the SECOND path, because it is the one a webhook cannot
 * simulate (`design.md` D10).
 *
 *
 * ## Three outcomes of the probe, not two
 *
 * The revalidation distinguishes "the credential is dead" from "Shopify did not
 * answer", and the two are handled differently on purpose:
 *
 *   - REVOKED — {@link CredentialRevoked} (Shopify refused the token) or
 *     {@link TokenCipherError} (this app cannot decrypt what it stored, which is
 *     what a rotated `SESSION_ENCRYPTION_KEY` produces). Both mean the stored
 *     credential is unusable and the only repair is a fresh authorisation, so
 *     both authorise. That is what makes a key rotation self-healing: every store
 *     costs one silent redirect on its next launch and nothing has to be migrated.
 *   - UNPROVEN — a timeout, a transport failure, an HTTP error, a GraphQL error.
 *     None of these is evidence that the credential is dead, and treating them as
 *     if they were would push every merchant through a consent redirect for the
 *     duration of a Shopify incident that has nothing to do with them. The
 *     merchant goes to the embedded screen, which is the surface that can show a
 *     transient failure with a next step; an authorisation loop cannot.
 *   - HOLDS — the screen is served.
 *
 *
 * ## What this handler does NOT do
 *
 *   - it does not delete the stored session when the probe says the credential is
 *     revoked. Deleting is the uninstall notice's job (`design.md` D10) and the
 *     compliance receivers'; the return leg overwrites the record with the fresh
 *     credential anyway (`./callback.ts`). A handler that deleted here would give
 *     one row two owners, and would turn a Shopify hiccup that is answered as
 *     "revoked" into data loss.
 *   - it does not read the request body, and no request has one: a launch is a
 *     GET. The single piece allowed to read a body in this app is
 *     `src/webhooks/rawBody.ts`, and a sweep in the test suite enforces it.
 *   - it does not log. There is nothing here worth a line that would not also
 *     carry a shop domain into an operational log on every launch.
 */

/**
 * The request, narrowed to what this handler reads.
 *
 * One field, and the narrowness is the point. A launch authenticates itself with
 * the signature in its own query string; there is no header this handler is
 * entitled to trust, so it is given none, and a future edit that wanted to trust
 * one would have to widen this type in a diff somebody reads. The wiring in
 * `src/server.ts` builds it from `IncomingMessage.url`.
 *
 * Modelled as a plain value rather than as `IncomingMessage` so the handler is a
 * pure function of its input: the whole of it is exercised in
 * `test/installEntry.test.ts` without a socket, a server or a port.
 */
export interface InstallEntryRequest {
	/** Request target exactly as it arrived, i.e. `IncomingMessage.url`. */
	readonly url: string;
}

/**
 * The response, as a value the router emits.
 *
 * Same three fields as `WebhookReceiverResponse` in `../contract/types.js` and
 * deliberately a separate type: they describe two different surfaces with two
 * different status vocabularies, and merging them would invite a receiver to
 * answer a redirect or this handler to answer a webhook's 401.
 */
export interface InstallEntryResponse {
	readonly status: number;
	readonly headers: Readonly<Record<string, string>>;
	readonly body: string;
}

/** What the handler needs from outside itself. */
export interface InstallEntryDependencies {
	/** Validated environment. Supplies the application secret, the client id and the app's public base. */
	readonly config: AppConfig;
	/** Where a store's session is looked up. Never written by this handler. */
	readonly sessionStore: SessionStore;
	/**
	 * Client used for the one presentation query that revalidates a stored
	 * credential.
	 *
	 * REQUIRED, and not optional with a fallback of "skip the check". An optional
	 * dependency would let a wiring that forgot it compile, run, and quietly lose
	 * the second reinstall path — a guardrail that is present in the source, green
	 * in the tests and absent in production.
	 */
	readonly adminClient: AdminGraphQLClient;
	/** Reads the current time. Injected only by tests; production omits it. */
	readonly now?: Clock;
}

/** The handler: a pure function of one request. */
export type InstallEntryHandler = (request: InstallEntryRequest) => Promise<InstallEntryResponse>;

/** What one presentation query proved about a stored credential. */
type CredentialProbe = 'holds' | 'revoked' | 'unproven';

/** A rejection: no redirect, no body, and no side effect of any kind. */
const REJECTED: InstallEntryResponse = Object.freeze({
	status: STATUS.installEntryRejected,
	headers: Object.freeze({}),
	body: '',
});

/** A redirect, and the only other thing this handler can answer. */
function redirectTo(location: string): InstallEntryResponse {
	return Object.freeze({
		status: STATUS.redirect,
		headers: Object.freeze({ Location: location }),
		body: '',
	});
}

/**
 * Build the handler of {@link ROUTES.installEntry}.
 *
 * @returns A handler that answers every launch with a redirect or a rejection,
 *   and never with a screen of its own.
 */
export function createInstallEntryHandler(dependencies: InstallEntryDependencies): InstallEntryHandler {
	const { config, sessionStore, adminClient, now } = dependencies;

	/**
	 * Run the presentation query against a stored session and report what it
	 * proved.
	 *
	 * The query is {@link SHOP_SETTINGS_DOCUMENT}: the cheapest document that
	 * still needs a valid token. One that read nothing would not prove the token
	 * works; one that read more would cost the merchant data this app has no
	 * business holding.
	 */
	async function probe(session: StoreSession): Promise<CredentialProbe> {
		try {
			await adminClient.query<ShopSettingsResult>(session, SHOP_SETTINGS_DOCUMENT);

			return 'holds';
		} catch (cause) {
			if (cause instanceof CredentialRevoked || cause instanceof TokenCipherError) {
				return 'revoked';
			}

			return 'unproven';
		}
	}

	return async function installEntry(request: InstallEntryRequest): Promise<InstallEntryResponse> {
		let target: URL;

		try {
			// The app's own base is the resolution base because a request target is
			// a path. Kept inside the guard because this handler's contract is that
			// hostile input produces a rejection and never an exception the router
			// would have to turn into a 500.
			target = new URL(request.url, config.appUrl);
		} catch {
			return REJECTED;
		}

		// URL-decoded values, with the signature parameter still among them: that
		// is what `verifyBrowserRequestSignature` expects, and it excludes the
		// parameter itself.
		const query = Object.fromEntries(target.searchParams);

		if (verifyBrowserRequestSignature(query, config.shopifyClientSecret).outcome !== 'valid') {
			return REJECTED;
		}

		let shop: string;

		try {
			shop = normalizeShopDomain(query['shop']);
		} catch (cause) {
			if (cause instanceof ShopDomainRejected) {
				return REJECTED;
			}

			throw cause;
		}

		const session = await sessionStore.get(shop);

		if (session !== null && (await probe(session)) !== 'revoked') {
			// The store is authorised and its credential was not refused, so the
			// merchant belongs on the screen rather than in front of a consent
			// dialogue they already answered.
			//
			// The query travels on VERBATIM — `target.search`, not a re-serialised
			// copy — for two reasons. It is the signed material, so forwarding it
			// unchanged keeps the signature intact for anything downstream that
			// checks it; and it carries `host`, which the App Bridge needs to boot
			// inside the admin frame. The location is relative on purpose: a
			// redirect that cannot name a host cannot be turned into an open one.
			return redirectTo(`${ROUTES.embeddedScreen}${target.search}`);
		}

		return redirectTo(buildAuthorizeUrl(shop, issueInstallState(shop, now), config));
	};
}
