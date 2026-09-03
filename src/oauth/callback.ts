import { STATUS } from '../contract/constants.js';
import { InstallStateRejected, InvalidSignature, ShopDomainRejected } from '../contract/errors.js';
import type { AppConfig } from '../config/env.js';
import { verifyBrowserRequestSignature } from '../security/browserRequestSignature.js';
import { consumeInstallState } from '../security/installState.js';
import { normalizeShopDomain } from '../security/shopDomain.js';
import { encryptToken } from '../sessions/encryption.js';
import type { SessionStore } from '../sessions/sessionStore.js';
import { createTokenExchange, TokenExchangeRejected, type TokenExchange } from './tokenExchange.js';

/**
 * The return leg of the install authorisation: `ROUTES.oauthCallback`.
 *
 * The merchant approved the permission screen, Shopify sent the browser back
 * here with a code and the state this app minted, and this handler turns that
 * into a stored, encrypted session and a redirect into the store's admin. It is
 * the second and last step of the install leg described in
 * `src/contract/constants.ts` section 1.
 *
 *
 * ## THE ORDER OF THE FIVE STEPS IS THE SECURITY OF THIS FILE
 *
 * Signature, then shop domain, then state, then exchange, then store. It reads
 * like bookkeeping and it is not: this is the one place in the app where a
 * request assembled by a THIRD PARTY can cause a credential to be written, and
 * every step before the exchange exists to establish that the return is the
 * continuation of an authorisation THIS app started for THAT store.
 *
 * Exchanging before verifying is the mistake, and it does not look like one. The
 * exchange succeeds: the code is real, Shopify hands back a real token, and the
 * app stores a real, working credential — for whichever store the query named.
 * Nothing errors, nothing looks broken, and the app now holds a session for a
 * store that is not the one that authorised it. That is why the return is
 * verified in full BEFORE a single byte reaches the token endpoint, and why
 * every rejection below leaves the session store exactly as it was:
 *
 *   1. THE SIGNATURE, over the whole query string, compared in constant time.
 *      Everything after this point trusts that the parameters came from Shopify
 *      and were not edited on the way, so nothing may run before it.
 *   2. THE SHOP DOMAIN, normalised to the one permanent form. It has to happen
 *      before the state check, because the state is compared against the
 *      normalised value by exact string equality
 *      (`src/security/installState.ts`).
 *   3. THE STATE, spent once and checked against that store. This is what ties
 *      the return to an authorisation this app started, and it is what stops a
 *      return composed by a third party from becoming a stored credential. The
 *      value is burnt whatever the outcome, mismatch included.
 *   4. THE EXCHANGE, the first step that leaves this process and the first that
 *      cannot be undone: making it spends the code.
 *   5. THE WRITE, encrypted, and only then the redirect.
 *
 *
 * ## Why the redirect goes into the admin and not to this app's own screen
 *
 * The last response is a 302 to `https://<shop>/admin/apps/<client id>`, which
 * is this app INSIDE the Shopify admin, and not to its embedded screen at
 * `ROUTES.embeddedScreen`.
 *
 * The reason is that the embedded screen has nothing to serve outside the admin.
 * It is authenticated by a session token that the Shopify App Bridge mints, and
 * the App Bridge only exists inside the admin frame (`design.md` D9: there is no
 * cookie of this app's own, on purpose, because a third-party cookie inside an
 * iframe is broken in whichever browsers block them). Sending the merchant
 * straight to the screen would land them on a page with no token, which answers
 * `STATUS.embeddedScreenRejected` — an app that finishes installing and then
 * shows a rejection. Going through the admin is what makes the admin load this
 * app in its frame and supply the token, and it is also where a merchant expects
 * to end up after installing something.
 *
 *
 * ## What this module does not do
 *
 * It does not read the request body. The authorisation return is a GET with a
 * query string and nothing else; the only piece in this repository that reads a
 * body is `src/webhooks/rawBody.ts`, and it exists for signed webhook notices.
 *
 * It logs nothing. The authorisation code and the access token both pass through
 * here, and neither may reach a log — see the prohibition at the top of
 * `./tokenExchange.ts`.
 */

/**
 * An incoming HTTP request, narrowed to what this handler reads.
 *
 * The same single field as `InstallEntryRequest` (`./installEntry.ts`), because
 * the two halves of the install leg are served by one router and a second shape
 * for one surface is a difference nobody decided. `url` may be the
 * path-and-query form Node hands back in `IncomingMessage.url` or an absolute
 * URL; both are resolved against `config.appUrl`.
 *
 * There are no headers here, and their absence is the point: the authorisation
 * return authenticates itself with the signature over its query string, so no
 * header can make it more or less genuine, and accepting one would invite a
 * later edit to read it.
 */
export interface OAuthCallbackRequest {
	readonly url: string;
}

/**
 * The answer this handler produces.
 *
 * The same three fields as `WebhookReceiverResponse` (`src/contract/types.ts`)
 * and for the same reason: the handler returns a value and never writes to the
 * response stream itself, so the router is the single place a response is
 * emitted and a test asserts on a value rather than on a mock.
 */
export interface OAuthCallbackResponse {
	readonly status: number;
	readonly headers: Readonly<Record<string, string>>;
	readonly body: string;
}

/** The handler, as the router holds it. */
export type OAuthCallbackHandler = (request: OAuthCallbackRequest) => Promise<OAuthCallbackResponse>;

/** What the handler needs from outside itself. */
export interface OAuthCallbackDependencies {
	readonly config: Pick<AppConfig, 'appUrl' | 'shopifyClientId' | 'shopifyClientSecret' | 'sessionEncryptionKey'>;
	/** Where the session is written. Injected; production passes `createSessionStore(config)`. */
	readonly sessionStore: SessionStore;
	/** The exchange. Defaults to one built over the same configuration and the global transport. */
	readonly exchange?: TokenExchange;
	/**
	 * Clock for the two timestamps written into the session record.
	 *
	 * It stamps the RECORD and nothing else. The lifetime of the install state is
	 * deliberately not driven from here: it is a security window measured in real
	 * time, and a caller able to move it could make an expired state look fresh.
	 * `consumeInstallState` keeps its own clock.
	 */
	readonly now?: () => Date;
}

/**
 * Status answered when Shopify refuses the exchange, or does not answer at all.
 *
 * 502 and not 400: the return itself verified — signature, shop and state all
 * held — so nothing about the request is malformed and blaming the caller would
 * be false. It is an upstream that would not complete, which is what 502 says.
 * And not 500 either, which would claim this app broke; the distinction is what
 * tells whoever reads the log after a failed install whether to look in this
 * repository or at Shopify's status page.
 */
export const STATUS_TOKEN_EXCHANGE_FAILED = 502;

/**
 * Status answered when this app's own machinery fails.
 *
 * Reached only when the session could not be encrypted or written — a broken
 * encryption key, a session directory that is not writable. That really is this
 * app's fault, and it is answered with a message that says so without naming a
 * path, a key or anything else an unauthenticated caller has no business seeing.
 */
export const STATUS_INSTALL_FAILED = 500;

/** Media type of every message body below. */
const TEXT_MEDIA_TYPE = 'text/plain; charset=utf-8';

/**
 * What the merchant is told when the signature does not verify.
 *
 * Taken from the catalogue so the wording has exactly one author, and built once
 * because it is a constant: `verifyBrowserRequestSignature` returns an outcome
 * rather than throwing, so there is nothing to raise here — only a status and
 * this text.
 */
const BROWSER_SIGNATURE_REJECTION = InvalidSignature.browserRequest().message;

/**
 * Build the callback handler.
 *
 * @throws {ConfigurationIncomplete} at construction time only, and only when no
 *   `exchange` is injected and the environment does not describe a runnable app.
 */
export function createOAuthCallbackHandler(dependencies: OAuthCallbackDependencies): OAuthCallbackHandler {
	const { config, sessionStore } = dependencies;
	const exchange = dependencies.exchange ?? createTokenExchange({ config });
	const now = dependencies.now ?? (() => new Date());

	return async function handleOAuthCallback(request: OAuthCallbackRequest): Promise<OAuthCallbackResponse> {
		let query: Readonly<Record<string, string>>;

		try {
			query = queryOf(request.url, config.appUrl);
		} catch {
			return rejection(
				'This authorisation return could not be read as a URL, so nothing was exchanged and nothing was ' +
					'stored. Open the app again from the Shopify admin to start a fresh authorisation.',
			);
		}

		// STEP 1 — the signature, before anything else is trusted. It never throws,
		// so its three failure outcomes are values rather than exceptions; all
		// three are one answer to the caller, which is why they collapse here.
		if (verifyBrowserRequestSignature(query, config.shopifyClientSecret).outcome !== 'valid') {
			return rejection(BROWSER_SIGNATURE_REJECTION);
		}

		let shop: string;

		try {
			// STEP 2 — the permanent domain in its one normalised form, because the
			// state was minted against that exact string.
			shop = normalizeShopDomain(query['shop']);
		} catch (error) {
			return rejectionFor(error);
		}

		const code = query['code'];

		// A return with no code cannot complete, whatever else is true of it. It is
		// checked before the state is spent so that a request which could never
		// have finished does not burn a single-use value the merchant would then
		// have to mint again. This ordering is not a security decision and does not
		// weaken one: step 1 already established that the query came from Shopify
		// unedited, so no attacker-controlled request reaches this line.
		if (code === undefined || code === '') {
			return rejection(
				`The authorisation return for ${shop} carried no authorisation code, so there was nothing to ` +
					'exchange and no session was stored. Open the app again from the Shopify admin to start a fresh ' +
					'authorisation.',
			);
		}

		try {
			// STEP 3 — the state, spent once, against this store. An absent state is
			// passed through as the empty string rather than short-circuited: it is
			// a value that was never minted, which is exactly what
			// `unknownOrAlreadyUsed` describes, and giving it its own branch would
			// be a second wording for one outcome.
			consumeInstallState(query['state'] ?? '', shop);
		} catch (error) {
			return rejectionFor(error);
		}

		let accessToken: string;

		try {
			// STEP 4 — the first irreversible step. Everything above had to hold for
			// it to be reached.
			accessToken = await exchange(shop, code);
		} catch (error) {
			if (error instanceof TokenExchangeRejected) {
				return answer(STATUS_TOKEN_EXCHANGE_FAILED, error.message);
			}

			throw error;
		}

		const authorisedAt = now().toISOString();

		try {
			// STEP 5 — encrypted first, then written. The token exists in the clear
			// only as the argument of this call, and the record holds four fields
			// and no fifth (`src/contract/types.ts`).
			await sessionStore.put({
				shopDomain: shop,
				encryptedAccessToken: encryptToken(accessToken, config.sessionEncryptionKey),
				// Both stamps are the same instant, and `installedAt` is NOT carried
				// over from a previous record even when one exists. A reinstall is a
				// new install (`design.md` D10), so reading the old record to
				// preserve a date would add a read to the install path in order to
				// make the retention clock older than the credential it protects.
				installedAt: authorisedAt,
				lastAccessedAt: authorisedAt,
			});
		} catch {
			return answer(
				STATUS_INSTALL_FAILED,
				`The store ${shop} authorised this app, but the session could not be stored, so the app is not ` +
					'usable yet. This is a fault of this deployment and not of the store: an operator should check ' +
					'that SESSION_ENCRYPTION_KEY holds valid key material and that SESSION_STORE_DIR is writable. ' +
					'Open the app again from the Shopify admin once it is fixed.',
			);
		}

		return {
			status: STATUS.redirect,
			headers: { Location: adminAppUrl(shop, config.shopifyClientId) },
			body: '',
		};
	};
}

/**
 * The app as the Shopify admin serves it, which is where an install ends.
 *
 * See "Why the redirect goes into the admin" at the top of this file. The shop
 * domain arrives normalised and cannot carry a path segment; the client id is
 * escaped anyway, because a value that reaches a URL is escaped where it is
 * composed rather than where somebody remembers to.
 */
function adminAppUrl(shop: string, clientId: string): string {
	return `https://${shop}/admin/apps/${encodeURIComponent(clientId)}`;
}

/**
 * The query parameters, URL-decoded, with the signature parameter still in.
 *
 * `verifyBrowserRequestSignature` expects exactly this — decoded values, and the
 * signature present so that it excludes it itself. Repeated parameters collapse
 * to the last occurrence, which is what `Object.fromEntries` does and what the
 * digest would then be computed over: a return carrying a parameter twice simply
 * fails to verify, which is the safe direction.
 *
 * @throws {TypeError} when `url` is neither absolute nor resolvable against the base.
 */
function queryOf(url: string, baseUrl: string): Readonly<Record<string, string>> {
	return Object.fromEntries(new URL(url, baseUrl).searchParams);
}

/** A response with a status and a plain-text message. */
function answer(status: number, body: string): OAuthCallbackResponse {
	return { status, headers: { 'Content-Type': TEXT_MEDIA_TYPE }, body };
}

/** A rejection with the frozen install-entry status and a message that says what to do next. */
function rejection(message: string): OAuthCallbackResponse {
	return answer(STATUS.installEntryRejected, message);
}

/**
 * The rejection for a rule of this app that threw.
 *
 * Only the two failures the steps above can raise become an answer —
 * `ShopDomainRejected` and `InstallStateRejected` — and both mean the same
 * thing to the caller: the return is not usable, nothing was exchanged, nothing
 * was stored. Anything else is a fault nobody predicted, and it is rethrown
 * rather than flattened into a 400 that would blame the merchant for it.
 */
function rejectionFor(error: unknown): OAuthCallbackResponse {
	if (error instanceof ShopDomainRejected || error instanceof InstallStateRejected) {
		return rejection(error.message);
	}

	throw error;
}
