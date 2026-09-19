import type { AppConfig } from '../config/env.js';
import type { AdminGraphQLClient } from '../admin/graphqlClient.js';
import { SHOP_AND_GRANT_DOCUMENT, type ShopAndGrantResult } from '../admin/documents.js';
import { ROUTES, STATUS } from '../contract/constants.js';
import { CredentialRevoked, ShopDomainRejected } from '../contract/errors.js';
import type { SignatureVerificationResult, StoreSession } from '../contract/types.js';
import { verifyBrowserRequestSignature } from '../security/browserRequestSignature.js';
import { coverageOf } from '../security/grantCoverage.js';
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
 * EVERY path the review walks — including the two the write-permission extension
 * added, the short grant and the merchant-initiated arrival — which is what makes
 * the guarantee something that can break a build instead of something somebody
 * remembers. The merchant-initiated path does not weaken that guarantee, it leans
 * on it: its whole content is a redirect to Shopify's permission screen.
 *
 * The merchant's Factuarea account is linked LATER, from the embedded screen,
 * after the store is authorised (`src/ui/linkAccount.ts`, `design.md` D2). That
 * ordering is the reason this handler needs to know nothing about Factuarea at
 * all.
 *
 *
 * ## Order of the checks, and why it is this one
 *
 *   1. SIGNATURE, over the decoded query, before anything is read out of it, and
 *      it sorts the arrival into THREE cases rather than two — see below. Until
 *      it holds, `shop` is a claim and not a fact.
 *   2. SHOP DOMAIN, normalised and required to be a permanent Shopify domain, on
 *      both of the cases that get that far. Rejected rather than repaired:
 *      reshaping it would authorise against a store that is not the merchant's,
 *      and that failure is invisible because the authorisation succeeds.
 *   3. STORED SESSION, and only now is any state of this app touched. A request
 *      that fails either check above leaves the session store exactly as it was —
 *      and so does a merchant-initiated arrival, which never reaches this step.
 *
 *
 * ## Three kinds of arrival, sorted by the signature outcome alone
 *
 * The check is the same one it always was; what changed on 2026-09-19 is that its
 * answer is read as three cases instead of two (`design.md` D11, correction
 * D-E127.7). The three are told apart by the outcome
 * `verifyBrowserRequestSignature` already returns, and nothing here recomputes,
 * re-parses or second-guesses that verification.
 *
 *   - VALID — a launch from the Shopify admin. Everything below applies: the
 *     record is read, the credential is probed and the answer is decided from what
 *     the probe proved.
 *   - PRESENT AND NOT VERIFYING (`invalid`, `unreadable`) — a launch somebody
 *     edited. Rejected, empty body, no side effect, exactly as it always was. A
 *     well-formed `shop` inside it is not a mitigating circumstance: naming a real
 *     store the signer never named is precisely the attack.
 *   - ABSENT — a MERCHANT-INITIATED arrival. The re-authorisation link on the
 *     settings screen (`src/ui/reauthorise.ts`) and the revoked-credential
 *     redirect of the embedded screen (`src/ui/embedded.ts`) are composed by this
 *     app and pressed by the merchant, so Shopify never signs them. Until this
 *     correction both ended here in a 400, which made the re-authorisation story
 *     the extension exists for unreachable.
 *
 * WHY THE UNSIGNED PATH IS HARMLESS, written out because "accepts an unsigned
 * request" reads like a hole and this one is not. An unsigned `shop` is an
 * assertion, and the only thing done with it is the one act that is safe to
 * perform on an assertion: the browser is sent to THAT store's own permission
 * screen, which nobody reaches without an administrator session in that store.
 * Nothing is read from the session record, nothing is written to it, no request is
 * made to Shopify, and no parameter of the arriving query travels onwards — the
 * destination is composed from the application identifier, the declared set, the
 * registered return address and a freshly minted state, and from nothing else. The
 * guarantee that a request failing the checks leaves the record exactly as it was
 * is therefore untouched, because this path does not go near the record. And the
 * return leg is unchanged: `./callback.ts` still demands a VALID signature and
 * spends a single-use state before one credential is stored, so an unsigned
 * arrival can start an authorisation and can never finish one.
 *
 * *Rejected*: signing the link with a scheme of this app's own — a second
 * signature scheme, with its own clock and its own secret, to protect a redirect
 * that needs no protection; and forwarding the signed query the settings screen
 * was loaded with, which ties the link to a freshness this app does not control.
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
 * ## Four outcomes of the probe, not three
 *
 * The revalidation distinguishes "the credential is dead" from "Shopify did not
 * answer" from "the credential is alive and was never granted enough", and the
 * three are handled differently on purpose:
 *
 *   - REVOKED — {@link CredentialRevoked} (Shopify refused the token) or
 *     {@link TokenCipherError} (this app cannot decrypt what it stored, which is
 *     what a rotated `SESSION_ENCRYPTION_KEY` produces). Both mean the stored
 *     credential is unusable and the only repair is a fresh authorisation, so
 *     both authorise. That is what makes a key rotation self-healing: every store
 *     costs one silent redirect on its next launch and nothing has to be migrated.
 *   - INSUFFICIENT GRANT — the query answered, so the token is alive, and the
 *     permissions it answered with do not cover what this app declares
 *     (`src/security/grantCoverage.ts`). It is treated EXACTLY like a revocation,
 *     and it has to be: a store installed before the write permissions were
 *     requested passes a liveness probe forever — this very document works
 *     perfectly with a read-only token — so without this outcome the widened set
 *     would never reach one single installed store, and the outbound lane the
 *     merchant believes is running would stay silent with nothing on any screen
 *     able to say why (`design.md` D5). This is the piece the extension turns on.
 *   - UNPROVEN — a timeout, a transport failure, an HTTP error, a GraphQL error,
 *     or an answer whose shape this app cannot read. None of these is evidence
 *     that the credential is dead OR that the grant is short, and treating them as
 *     if they were would push every merchant through a consent redirect for the
 *     duration of a Shopify incident that has nothing to do with them — turning a
 *     transient fault into a consent the merchant never asked to give. The
 *     merchant goes to the embedded screen, which is the surface that can show a
 *     transient failure with a next step; an authorisation loop cannot.
 *   - HOLDS — alive AND sufficient. The screen is served.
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

/**
 * What one presentation query proved about a stored credential.
 *
 * FOUR values and not a boolean with a flag beside it, which is the whole reason
 * the fourth one was added to the type rather than checked next to the call
 * (`design.md` D5): a new member makes the compiler point at every place that
 * decides something from this, and {@link servesTheScreen} below is the only such
 * place. A boolean `grantIsShort` added alongside would have been the kind of
 * thing that gets read on one path and forgotten on the other.
 */
type CredentialProbe = 'holds' | 'revoked' | 'unproven' | 'insufficient-grant';

/**
 * What kind of arrival this is, decided from the signature outcome and from
 * nothing else.
 *
 * The verification itself is not reimplemented here, and must not be: this maps
 * the four outcomes `verifyBrowserRequestSignature` already distinguishes onto the
 * three behaviours the handler has. Written as a total switch so that a fifth
 * outcome added to `SignatureVerificationResult` fails to compile here instead of
 * falling into whichever branch happened to be last.
 */
type Arrival = 'shopify-launch' | 'merchant-initiated' | 'tampered';

function classifyArrival(outcome: SignatureVerificationResult['outcome']): Arrival {
	switch (outcome) {
		case 'valid':
			return 'shopify-launch';
		// No signature at all: the merchant pressed a link this app composed, which
		// Shopify never saw and therefore never signed.
		case 'absent':
			return 'merchant-initiated';
		// A signature IS there and does not verify: `invalid` is a digest that does
		// not match the message, `unreadable` is a value that is not a digest. Both
		// are a launch somebody edited, and both are rejected.
		case 'invalid':
		case 'unreadable':
			return 'tampered';
	}
}

/**
 * Whether what the probe proved is enough to serve the embedded screen.
 *
 * The one place the four outcomes turn into a decision, and a total switch rather
 * than a comparison against the two that authorise: `probe !== 'revoked'` is how
 * the short grant would have been let through on the day it was added to the type.
 */
function servesTheScreen(probe: CredentialProbe): boolean {
	switch (probe) {
		case 'holds':
		case 'unproven':
			return true;
		case 'revoked':
		case 'insufficient-grant':
			return false;
	}
}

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
	 * The query is {@link SHOP_AND_GRANT_DOCUMENT}: the cheapest document that
	 * still needs a valid token, and — since the extension — the one that also
	 * carries what the store granted. One that read nothing would not prove the
	 * token works; one that read more would cost the merchant data this app has no
	 * business holding. It stays ONE round trip: the answer proves the credential
	 * and answers the grant question in the same breath (`design.md` D3).
	 *
	 * READING THE ANSWER HAPPENS INSIDE THE GUARD, on purpose. A field renamed in a
	 * future API version, a null where a list was promised, a shape this app does
	 * not recognise: none of those is evidence that the store granted too little,
	 * and none of them may become a 500 on the one path that must never serve one.
	 * They land in the catch and come out as `unproven`, which is what they are.
	 *
	 * The granted set is compared and DISCARDED. It is never returned, never
	 * logged and never persisted: the record per store is four fields and stays
	 * four (`design.md` D12).
	 */
	async function probe(session: StoreSession): Promise<CredentialProbe> {
		try {
			const answer = await adminClient.query<ShopAndGrantResult>(session, SHOP_AND_GRANT_DOCUMENT);
			const granted = answer.currentAppInstallation.accessScopes.map((scope) => scope.handle);

			return coverageOf(granted).covered ? 'holds' : 'insufficient-grant';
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

		const arrival = classifyArrival(verifyBrowserRequestSignature(query, config.shopifyClientSecret).outcome);

		if (arrival === 'tampered') {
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

		if (arrival === 'merchant-initiated') {
			// The merchant pressed a link this app composed, so nothing here is
			// Shopify's word for anything. The store record is not read and not
			// written, no query is sent, and the browser is sent to the permission
			// screen of the store the claim names — which is the only act that is
			// harmless to perform on a claim, and the one the merchant was asking
			// for by pressing. See "Three kinds of arrival" above.
			return redirectTo(buildAuthorizeUrl(shop, issueInstallState(shop, now), config));
		}

		const session = await sessionStore.get(shop);

		if (session !== null && servesTheScreen(await probe(session))) {
			// The store is authorised, its credential was not refused and its grant
			// covers what this app declares — or could not be established at all —
			// so the merchant belongs on the screen rather than in front of a
			// consent dialogue they already answered.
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
