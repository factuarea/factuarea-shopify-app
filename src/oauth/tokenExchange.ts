import { loadConfig, type AppConfig } from '../config/env.js';
import { ADMIN_REQUEST_TIMEOUT_MS, type AdminFetch } from '../admin/graphqlClient.js';
import { coverageOf, parseGrantedScopes } from '../security/grantCoverage.js';

/**
 * Exchange of an authorisation code for a store's access token.
 *
 * This is the second half of the install leg (`src/contract/constants.ts`
 * section 1): the merchant has approved the permission screen, Shopify has sent
 * the browser back to `ROUTES.oauthCallback` with a one-time code, and this
 * module turns that code into the offline access token this app stores. It is
 * the ONLY place in the repository that talks to the OAuth token endpoint, and
 * the only place a token exists in the clear.
 *
 *
 * ## NOTHING FROM THIS MODULE IS EVER LOGGED
 *
 * Two values pass through here and neither may reach a log, a message, an error
 * or a screen, in whole or in part:
 *
 *   - the AUTHORISATION CODE, which is a bearer credential until it is spent:
 *     anyone holding it can complete the exchange against the same application
 *     and obtain the same token;
 *   - the ACCESS TOKEN, which is the store.
 *
 * So this module contains no `console` call of any kind, and every failure it
 * raises names the STORE, the HTTP STATUS or the OPERATION and never a value.
 * That is the same prohibition `src/contract/errors.ts` states for the typed
 * catalogue, restated here because this file holds the two values the
 * prohibition is really about. The `check:no-buyer-pii` gate sweeps the
 * arguments of every durable write in `src/`, which is a second, mechanical
 * reason not to reach for a debug line here.
 *
 *
 * ## Why the failure type is local and not one of the seven
 *
 * `ShopifyAppErrorCode` in `src/contract/errors.ts` is a CLOSED set of seven
 * codes, each of which maps to an answer this app gives an HTTP caller. A
 * provider that refuses the exchange is not one of them: it is not an invalid
 * signature, not a rejected state, not a revoked credential of a token this app
 * already holds. Widening a closed catalogue to fit one caller is how a
 * catalogue stops meaning anything, so this module declares its own
 * {@link TokenExchangeRejected} — the same choice `TokenCipherError`
 * (`src/sessions/encryption.ts`) and `ApiVersionExpiringSoon`
 * (`src/admin/apiVersion.ts`) already made for the same reason.
 *
 *
 * ## Why the deadline is not optional
 *
 * The exchange sits between the merchant and the redirect that ends the install:
 * the browser is waiting on it. A request with no deadline holds that browser
 * open for as long as Shopify feels like taking, and the merchant reads it as an
 * app that hangs on install. The deadline is
 * {@link ADMIN_REQUEST_TIMEOUT_MS}, imported from the Admin client rather than
 * respelled here: the two calls go to the same provider and giving them two
 * different patiences would be a difference nobody decided.
 */

/**
 * The exchange, as its callers hold it.
 *
 * `src/oauth/callback.ts` takes one of these injected so it can be driven
 * without a network; production passes the one {@link createTokenExchange}
 * builds.
 */
export type TokenExchange = (shop: string, code: string) => Promise<string>;

/**
 * The transport, narrowed to what this module uses.
 *
 * It is `AdminFetch` under another name rather than a structurally identical
 * twin: the shape a caller has to satisfy is the same one the Admin client
 * already froze (`src/admin/graphqlClient.ts`), and two declarations of one
 * shape are two things to keep in step for no gain. `globalThis.fetch` satisfies
 * it, which is the default and the reason this package still has zero runtime
 * dependencies.
 */
export type TokenExchangeFetch = AdminFetch;

/** What the exchange needs from outside itself. */
export interface TokenExchangeDependencies {
	/** The one Shopify application's credentials. Never logged, never in a message. */
	readonly config: Pick<AppConfig, 'shopifyClientId' | 'shopifyClientSecret'>;
	/** Transport. Defaults to Node's global `fetch`. */
	readonly fetch?: TokenExchangeFetch;
	/** Deadline for the exchange. Defaults to {@link ADMIN_REQUEST_TIMEOUT_MS}. */
	readonly timeoutMs?: number;
}

/**
 * The exchange refused to produce a usable access token.
 *
 * A plain `Error` and not one of the seven codes of `src/contract/errors.ts`,
 * for the reason written at the top of this file. `status` is the HTTP status
 * Shopify answered with, or `null` when the request never got one — a timeout or
 * a transport failure — because "no status" and "status 0" are different facts
 * and an operator reading a log should be able to tell them apart.
 *
 * NO MESSAGE BUILT HERE CONTAINS THE AUTHORISATION CODE, THE ACCESS TOKEN, THE
 * APPLICATION SECRET OR THE RESPONSE BODY. The body is excluded on purpose and
 * not by oversight: an OAuth error body echoes the parameters it was sent, which
 * is how a rejected exchange ends up putting a live authorisation code into a
 * log file that has a different set of readers than the code does.
 */
export class TokenExchangeRejected extends Error {
	/** HTTP status Shopify answered with, or `null` when no answer arrived. */
	public readonly status: number | null;

	/** Store the exchange was for. Not a secret: the merchant chose it and it travels in every notice. */
	public readonly shopDomain: string;

	public constructor(shopDomain: string, status: number | null, message: string) {
		super(message);
		this.name = 'TokenExchangeRejected';
		this.shopDomain = shopDomain;
		this.status = status;
	}

	/** Shopify answered, and the answer was not a success. */
	public static providerRefused(shopDomain: string, status: number): TokenExchangeRejected {
		return new TokenExchangeRejected(
			shopDomain,
			status,
			`Shopify refused to exchange the authorisation code for ${shopDomain} and answered HTTP ${status}, so ` +
				'no access token was obtained and no session was stored. An authorisation code may only be spent ' +
				'once and expires within minutes, so the usual cause is a return that was replayed or opened late; ' +
				'the other cause is that SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET are not the credentials of the ' +
				'application this store authorised. Open the app again from the Shopify admin to start a fresh ' +
				'authorisation, and if it keeps failing, check both keys against the Partner Dashboard.',
		);
	}

	/** Shopify answered with a success status and a body this module could not read as a token grant. */
	public static malformedGrant(shopDomain: string, status: number, problem: string): TokenExchangeRejected {
		return new TokenExchangeRejected(
			shopDomain,
			status,
			`Shopify answered HTTP ${status} to the authorisation code exchange for ${shopDomain}, but ${problem} ` +
				'so no access token was obtained and no session was stored. A success without a usable token would ' +
				'otherwise store a record that looks connected and refuses every call. Open the app again from the ' +
				'Shopify admin to start a fresh authorisation; if it repeats, check the Shopify status page and that ' +
				'no proxy is rewriting the response of this deployment.',
		);
	}

	/**
	 * The grant arrived, and it grants less than this app asked for.
	 *
	 * THE MESSAGE NAMES WHAT IS ABSENT, AND NOTHING ELSE. It does not echo the
	 * grant that arrived and it does not restate the full requested set. Both
	 * used to be here, and with two read permissions on each side they read
	 * fine; with seven names requested they turn the sentence into a wall of
	 * identifiers in which the one fact an operator acts on — which permissions
	 * to go and get — is the hardest thing to find. The absent names are also
	 * the only part that differs between two stores in trouble, so they are the
	 * part worth carrying.
	 *
	 * Permission names are not secrets, so this is legibility and not the
	 * prohibition at the top of this file — which stands unchanged and is about
	 * the authorisation code and the access token. Neither appears here, and
	 * neither can: nothing in this constructor sees them.
	 *
	 * `missing` comes from `coverageOf`, so it arrives in DECLARED order. Two
	 * stores short of the same permissions therefore produce the same sentence,
	 * which is what makes it quotable in a support conversation instead of a
	 * list whose order depends on how a grant happened to be serialised.
	 */
	public static insufficientScopes(
		shopDomain: string,
		status: number,
		missing: readonly string[],
	): TokenExchangeRejected {
		return new TokenExchangeRejected(
			shopDomain,
			status,
			`The authorisation granted for ${shopDomain} does not cover every permission this app requested: ` +
				`${missing.join(', ')} ${missing.length === 1 ? 'was' : 'were'} not granted, so the token was ` +
				'discarded and no session was stored. A token that grants less than the app needs fails later, ' +
				'one screen at a time, instead of here. Check that the access scopes in shopify.app.toml match ' +
				'src/contract/constants.ts, then open the app again from the Shopify admin to authorise with the ' +
				'full set.',
		);
	}

	/** The exchange did not finish within the deadline. */
	public static timedOut(shopDomain: string, timeoutMs: number): TokenExchangeRejected {
		return new TokenExchangeRejected(
			shopDomain,
			null,
			`Shopify did not answer the authorisation code exchange for ${shopDomain} within ${timeoutMs} ms, so ` +
				'the request was abandoned and no session was stored. The deadline exists because the browser of the ' +
				'merchant is waiting on this call. Open the app again from the Shopify admin to retry: this failure ' +
				'says nothing about whether the store or the credentials are healthy.',
		);
	}

	/** The request never produced a readable answer at all. */
	public static transportFailed(shopDomain: string, detail: string): TokenExchangeRejected {
		return new TokenExchangeRejected(
			shopDomain,
			null,
			`The authorisation code exchange for ${shopDomain} produced no readable answer, so no session was ` +
				`stored: ${detail} Check that this deployment can reach ${shopDomain} over HTTPS and that no proxy ` +
				'is rewriting the response, then open the app again from the Shopify admin.',
		);
	}
}

/**
 * Build an exchange over an injected transport and configuration.
 *
 * This is what `src/index.ts` wires and what the tests drive. It exists so the
 * exchange can be exercised without a network and without an environment, which
 * is the same injection point convention `createAdminGraphQLClient` and
 * `createSessionStore` already use.
 */
export function createTokenExchange(dependencies: TokenExchangeDependencies): TokenExchange {
	const transport = dependencies.fetch ?? globalThis.fetch;
	const timeoutMs = dependencies.timeoutMs ?? ADMIN_REQUEST_TIMEOUT_MS;
	const { shopifyClientId, shopifyClientSecret } = dependencies.config;

	return async function exchange(shop: string, code: string): Promise<string> {
		// The signal is the authority on WHY the call ended, not the shape of the
		// rejection: a timed-out `fetch` rejects with an AbortError whose cause is
		// a TimeoutError in some runtimes and with the TimeoutError itself in
		// others, so branching on either name misreports a timeout as a network
		// failure on the runtime that spells it the other way. Same reasoning, and
		// same code, as `src/admin/graphqlClient.ts`.
		const signal = AbortSignal.timeout(timeoutMs);

		let response: Awaited<ReturnType<TokenExchangeFetch>>;

		try {
			response = await transport(tokenEndpoint(shop), {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Accept: 'application/json',
				},
				body: JSON.stringify({
					client_id: shopifyClientId,
					client_secret: shopifyClientSecret,
					code,
				}),
				signal,
			});
		} catch (cause) {
			if (signal.aborted) {
				throw TokenExchangeRejected.timedOut(shop, timeoutMs);
			}

			throw TokenExchangeRejected.transportFailed(
				shop,
				`the request failed before any answer arrived (${reasonOf(cause)}).`,
			);
		}

		// The status is checked BEFORE the body is read, and the body of a refusal
		// is never read at all. Shopify answers a refused exchange with a body that
		// echoes what it was sent; reading it to "improve the message" is how a
		// live authorisation code reaches a log.
		if (response.status < 200 || response.status > 299) {
			throw TokenExchangeRejected.providerRefused(shop, response.status);
		}

		let body: string;

		try {
			body = await response.text();
		} catch (cause) {
			throw TokenExchangeRejected.transportFailed(shop, `the answer could not be read (${reasonOf(cause)}).`);
		}

		const grant = parseGrant(shop, response.status, body);

		assertScopesCoverRequest(shop, response.status, grant.scope);

		return grant.accessToken;
	};
}

/**
 * Exchange an authorisation code for a store's access token.
 *
 * This is the signature frozen in `src/contract/constants.ts` section 2, kept
 * exactly as frozen. It reads the environment and uses the global transport, so
 * it is the convenience form; anything that needs to inject either — the
 * callback handler, every test — builds one with {@link createTokenExchange}
 * instead.
 *
 * @param shop Permanent `<store>.myshopify.com` domain, already normalised by `normalizeShopDomain`.
 * @param code The one-time authorisation code from the return. Spent by this call; never logged.
 *
 * @returns The store's offline access token, in the clear. The caller encrypts it before it touches disk.
 *
 * @throws {TokenExchangeRejected} when Shopify refuses, answers something this
 *   module cannot read as a token grant, grants less than was requested, or does
 *   not answer within the deadline.
 * @throws {ConfigurationIncomplete} when the environment does not describe a runnable app.
 */
export function exchangeCodeForToken(shop: string, code: string): Promise<string> {
	return createTokenExchange({ config: loadConfig() })(shop, code);
}

/**
 * The OAuth token endpoint of one store.
 *
 * The ONLY place this address is composed. It is `/admin/oauth/access_token` and
 * it is NOT an Admin API path: it carries no API version, it is not versioned by
 * Shopify, and it is not the legacy REST style the `check:legacy-calls` gate
 * sweeps for. The gate matches paths ending in `.json`, so this one is outside
 * its pattern by shape rather than by an exemption — which is the right way to
 * be outside it.
 */
function tokenEndpoint(shop: string): string {
	return `https://${shop}/admin/oauth/access_token`;
}

/** What a successful exchange yields. */
interface TokenGrant {
	readonly accessToken: string;
	readonly scope: string;
}

/**
 * Turn a success body into a grant, or into the right typed failure.
 *
 * An absent, empty or non-string `access_token` is a REJECTION and not a value
 * to pass on. `encryptToken` refuses an empty string for exactly this reason
 * (`TokenCipherError.emptyPlaintext()`, `src/sessions/encryption.ts`), and being
 * refused there would be a correct outcome reached one layer too late: the state
 * would already be spent and the failure would name the cipher instead of the
 * exchange.
 */
function parseGrant(shop: string, status: number, body: string): TokenGrant {
	let payload: unknown;

	try {
		payload = JSON.parse(body);
	} catch {
		throw TokenExchangeRejected.malformedGrant(shop, status, 'the body was not JSON,');
	}

	if (typeof payload !== 'object' || payload === null) {
		throw TokenExchangeRejected.malformedGrant(shop, status, 'the body was not a JSON object,');
	}

	const record = payload as Record<string, unknown>;
	const accessToken = record['access_token'];
	const scope = record['scope'];

	if (typeof accessToken !== 'string' || accessToken === '') {
		throw TokenExchangeRejected.malformedGrant(shop, status, 'it carried no access token,');
	}

	if (typeof scope !== 'string') {
		throw TokenExchangeRejected.malformedGrant(shop, status, 'it did not say which permissions were granted,');
	}

	return { accessToken, scope };
}

/**
 * Refuse a grant that covers less than this app asked for.
 *
 * CONTAINMENT and not equality: Shopify may grant more than was requested — a
 * store that authorised a wider set earlier keeps it — and rejecting that would
 * refuse a perfectly usable token. What may not happen is the other direction,
 * because a token missing `read_orders` produces an app that installs cleanly
 * and then fails on every screen, which is the failure that costs a support
 * ticket instead of a redirect.
 *
 *
 * ## The comparison is not written here. It is `src/security/grantCoverage.ts`
 *
 * DECIDED, and written down because the alternative was defensible. This
 * function used to carry its own `Set` and its own `every`, which was right when
 * the exchange was the only place in the package that asked the question. It no
 * longer is: the install probe (`src/oauth/installEntry.ts`), the embedded
 * screen (`src/ui/embedded.ts`) and the `app/scopes_update` receiver
 * (`src/webhooks/appScopesUpdate.ts`) all ask it of the same declared set, and
 * `grantCoverage.ts` exists to be the single answer (`design.md` D4).
 *
 * So the exchange consumes that module instead of keeping a fourth copy, and
 * neither reason is tidiness. A private copy here would be the copy that drifts:
 * this one runs once per install and the other three run on every launch, so a
 * divergence would surface as "the install accepted a grant the settings screen
 * calls short" long after whoever caused it had moved on. And
 * `parseGrantedScopes` was frozen as the ONE gateway for Shopify's
 * comma-separated `scope` form — the form THIS module receives, and the only
 * place in the package that receives it — so a second private splitter here
 * would falsify that statement on the very file it was written for.
 *
 * NOTHING OBSERVABLE CHANGED in the substitution: the same names are compared
 * the same way against the same `REQUESTED_SCOPES`, the same
 * {@link TokenExchangeRejected.insufficientScopes} is raised at the same point
 * of the exchange, and the token is discarded before any caller sees it. The two
 * rules were already identical in every respect — exact names, containment,
 * surrounding whitespace tolerated, empty elements dropped — which is what made
 * this a substitution rather than a change of behaviour. What it buys is the
 * REASON for the failure: `coverageOf` hands back which permissions are absent,
 * so the refusal can name them instead of echoing the whole grant.
 *
 *
 * ## Exact names, now that five of the seven are write permissions
 *
 * The comparison is on exact scope names. Shopify's `write_x` implies `read_x`,
 * and this check gives no credit for that implication.
 *
 * That used to be justified by saying there was no configuration this app
 * accepts in which the implication could arise, because `REQUESTED_SCOPES` was
 * two READ scopes. THAT SENTENCE IS NO LONGER TRUE, and it is removed rather
 * than softened: the set now carries five write permissions, so a grant holding
 * `write_orders` without `read_orders` is a shape Shopify can genuinely produce,
 * and this check calls it short.
 *
 * It stays correct, because of what the exchange is actually asking. The
 * question is not "could this token do the work" but "did this store consent to
 * the set the application registered". The manifest, the environment —
 * `loadConfig` refuses one declaring anything else — and the backend connector
 * all declare the same seven names, and the second authorisation leg puts those
 * same seven in front of the merchant. A grant omitting one of them is consent
 * that does not match the registration, and the honest answer is to send the
 * merchant back to the permission screen rather than to infer the missing name
 * from a table Shopify owns and can change without telling this repository. The
 * same note, at more length, is in `src/security/grantCoverage.ts`.
 *
 *
 * ## Every NEW install is already protected here. No installed store is
 *
 * Nothing in this guard needed widening for the set to go from two names to
 * seven: containment is stated in terms of `REQUESTED_SCOPES`, so it grew with
 * it, and the seven are compared exactly as the two were. The useful half of
 * that: an install performed AFTER the extension cannot end holding a short
 * grant, because every install passes through here and here is where the token
 * is discarded.
 *
 * The stores that need work are the ones installed BEFORE it, and no amount of
 * strictness in this function reaches them — they never come back through the
 * exchange. They hold a token, the launch finds a stored session, and nothing
 * re-runs this check. Closing that is the install probe's job in
 * `src/oauth/installEntry.ts`: it reads the granted set out of the Admin query
 * and turns a short grant into the same redirect a revoked credential produces
 * (`design.md` D3 and D5). This function and that probe are the two halves of
 * one guarantee, and neither substitutes for the other.
 */
function assertScopesCoverRequest(shop: string, status: number, granted: string): void {
	const coverage = coverageOf(parseGrantedScopes(granted));

	if (coverage.covered) {
		return;
	}

	throw TokenExchangeRejected.insufficientScopes(shop, status, coverage.missing);
}

/**
 * A cause described in one short clause, with no value in it.
 *
 * `Error.message` is used when there is one because a transport failure names
 * DNS, TLS or a reset connection and that is what an operator needs; anything
 * else is described by its type, because stringifying an unknown throw is how a
 * value nobody inspected ends up in a log.
 */
function reasonOf(cause: unknown): string {
	return cause instanceof Error ? cause.message : `a non-error value of type ${typeof cause} was thrown`;
}
