import { existsSync } from 'node:fs';
import type { IncomingHttpHeaders } from 'node:http';
import { join } from 'node:path';

import { AdminApiError, type AdminGraphQLClient } from '../admin/graphqlClient.js';
import { ApiVersionExpiringSoon, assertFresh } from '../admin/apiVersion.js';
import { SHOP_SETTINGS_DOCUMENT, type ShopSettingsResult } from '../admin/documents.js';
import type { AppConfig } from '../config/env.js';
import { ROUTES, SHOPIFY_HEADERS, STATUS } from '../contract/constants.js';
import { CredentialRevoked } from '../contract/errors.js';
import type { StoreSession } from '../contract/types.js';
import { securityHeadersFor } from '../http/securityHeaders.js';
import { readSessionTokenFromAuthorizationHeader, verifySessionToken } from '../security/sessionToken.js';
import { TokenCipherError } from '../sessions/encryption.js';
import { SESSION_FILE_SUFFIX, type SessionStore } from '../sessions/sessionStore.js';
import { renderSettingsScreen, type LinkState } from './render.js';
import { SCREEN_STRINGS } from './strings.js';

/**
 * The handler behind the embedded settings screen (`ROUTES.embeddedScreen`, `/`).
 *
 * It is the only surface of this app that serves a merchant anything, and it is
 * the one the App Store review opens first after installing. What it does, in
 * order, and why the order is what it is:
 *
 *   1. READ THE SESSION TOKEN, from the `Authorization` header or, on the very
 *      first load, from the `id_token` query parameter. See "Where the token comes
 *      from" below.
 *   2. VERIFY IT (`src/security/sessionToken.ts`), against the application secret,
 *      this application's client id, and the set of stores this app holds a
 *      session for. A rejection answers `STATUS.embeddedScreenRejected` (401) with
 *      an EMPTY BODY and no hint of which of the ten checks failed.
 *   3. RESOLVE THE STORE'S SESSION, keyed by the domain the TOKEN asserts and
 *      never by the `shop` parameter the browser sent.
 *   4. ASK SHOPIFY FOR THE STORE NAME, with the one query document this app has.
 *      That call doubles as the credential probe of `design.md` D10: a revoked
 *      credential means the app has to authorise the store again, and the answer
 *      is a redirect to the install entry rather than a screen.
 *   5. RENEW `lastAccessedAt`, which is the only clock the retention rule reads.
 *   6. RECORD THE ACCESS: four fields and a result, and never the data that came
 *      back (`docs/STAFF-ACCESS.md`, section 3).
 *   7. SERVE THE SCREEN, 200, with this store's framing headers.
 *
 *
 * ## Where the token comes from, and why two places is not two rules
 *
 * Shopify appends `id_token` to the app URL on the FIRST embedded load, before any
 * script on the page has run and therefore before anything could have set a
 * header. Every request the loaded page makes afterwards carries
 * `Authorization: Bearer <token>` instead. The two carry the SAME kind of token,
 * minted by the same bridge and signed with the same application secret, so
 * accepting both is one rule with two transports and not a second, weaker door.
 *
 * The header wins when both are present. A query parameter survives in browser
 * history, in a referrer and in an access log, so the transport that does not is
 * preferred whenever it is available.
 *
 * What matters far more than the source is that the token is VERIFIED either way.
 * Reading `id_token` from the query string is not trusting client data: nothing in
 * it is believed until its signature has been checked against the application
 * secret, which is the same sentence that applies to a header.
 *
 *
 * ## The `shop` parameter decides nothing
 *
 * It is parsed, and it is handed to `verifySessionToken` because the frozen
 * signature carries it — and that function deliberately ignores it. The identity
 * of the request is the `dest` claim of the verified token, and it is that value
 * that keys the session lookup, the outgoing Admin API call and the framing
 * header. A screen keyed off the parameter would let whoever holds any valid token
 * choose which store to be served.
 *
 *
 * ## Nothing is read from the request body
 *
 * This is a GET surface and this module never touches the request stream. The
 * single piece allowed to read a body in this repository is
 * `src/webhooks/rawBody.ts`, and the sweep in `test/webhookSignature.test.ts`
 * enforces it across `src/`.
 */

/**
 * The parts of an incoming request this handler reads.
 *
 * Structural on purpose: a Node `IncomingMessage` satisfies it as it stands, so
 * the server wires the handler without an adapter, and a test builds one from an
 * object literal without a socket.
 */
export interface EmbeddedScreenRequest {
	/** Path and query, exactly as `IncomingMessage.url` gives them. */
	readonly url: string | undefined;
	/** Request headers, lowercased by Node. */
	readonly headers: IncomingHttpHeaders;
}

/**
 * What the handler answers.
 *
 * The same shape as `WebhookReceiverResponse` in `src/contract/types.ts` and
 * deliberately a separate type: that one is documented as the answer of a WEBHOOK
 * receiver, and reusing it here would make a screen look like a webhook to anyone
 * reading a signature. The handler never writes to a response stream itself, so
 * the server is the only place a response is emitted and the tests assert on a
 * value.
 */
export interface EmbeddedScreenResponse {
	readonly status: number;
	readonly headers: Readonly<Record<string, string>>;
	readonly body: string;
}

/**
 * How an Admin API call ended, for the access record.
 *
 * Four outcomes rather than a boolean because the operator questions they answer
 * are different: `revoked` means the store has to authorise again, `timed-out`
 * means retry, and `failed` means look.
 */
export type AdminApiAccessOutcome = 'succeeded' | 'revoked' | 'timed-out' | 'failed';

/**
 * One line of the access log: four fields and a result.
 *
 * This is the record `docs/STAFF-ACCESS.md` section 3 promises and
 * `docs/PROTECTED-CUSTOMER-DATA.md` points at, so its shape is a commitment and
 * not a convenience. What is NOT in it is the point: the data that came back never
 * appears, in any field, in any form. The record says that a query ran against a
 * store; it never says what the answer was.
 */
export interface AdminApiAccessRecord {
	/** Who or what made the call. The screen, plus the store the verified token asserts. */
	readonly actor: string;
	/** ISO-8601 instant of the call. */
	readonly at: string;
	/** Permanent `<store>.myshopify.com` domain the call was made against. */
	readonly shopDomain: string;
	/** Name of the query document that ran, from `src/admin/documents.ts`. */
	readonly document: string;
	/** How it ended. */
	readonly outcome: AdminApiAccessOutcome;
}

/** Where an access record goes. */
export interface AdminApiAccessLogger {
	adminApiAccess(record: AdminApiAccessRecord): void;
}

/**
 * The configuration this handler needs, and no more.
 *
 * A `Pick` rather than the whole `AppConfig` for the same reason
 * `createSessionStore` takes one: it says exactly which keys a misconfiguration
 * could break, and a test builds one without inventing eleven values.
 */
export type EmbeddedScreenConfig = Pick<
	AppConfig,
	'shopifyClientId' | 'shopifyClientSecret' | 'sessionStoreDir' | 'adminApiVersion'
>;

/** Everything the handler is given. Nothing is imported from a module-level singleton. */
export interface EmbeddedScreenDependencies {
	readonly config: EmbeddedScreenConfig;

	/** Where store sessions live. Read for the credential, written to renew `lastAccessedAt`. */
	readonly sessionStore: SessionStore;

	/** The one client that talks to Shopify. Already wired with its token resolver. */
	readonly adminClient: AdminGraphQLClient;

	/**
	 * Whether a Factuarea account is linked to this store, and in what way.
	 *
	 * THIS IS A SEAM, AND THE REASON IS WORTH READING BEFORE WIRING IT.
	 *
	 * Neither `design.md` nor the specification names an endpoint through which
	 * this app can ask Factuarea whether a store is linked, and none exists in the
	 * backend today: the credential leg ends in Factuarea's own interface
	 * (`docs/LIMITATIONS.md`, section 1) and tells this app nothing. So the
	 * question is asked through an injected function, the default answer is
	 * `not_linked`, and the shortfall is declared rather than papered over.
	 *
	 * `not_linked` is the right default precisely because it is the answer that
	 * cannot mislead: it never claims that invoicing is running. The failure this
	 * whole screen is built to avoid is the opposite one.
	 *
	 * A rejected promise is treated as "could not ask", not as "not linked": the
	 * state falls back to `not_linked` AND the screen says that the question went
	 * unanswered, so an absence is never read as an answer.
	 */
	readonly resolveLinkState: (shopDomain: string) => Promise<LinkState>;

	/**
	 * Where the account link action goes, for this store.
	 *
	 * Composed by `src/ui/linkAccount.ts`. Injected rather than imported so this
	 * module does not depend on a phase written in parallel with it, and so a test
	 * can assert on the destination that reaches the markup.
	 */
	readonly linkAccountUrl: (shopDomain: string) => string;

	/** Where access records go. Defaults to one JSON line per record on standard output. */
	readonly logger?: AdminApiAccessLogger;

	/** Current time in milliseconds. Defaults to `Date.now`; injected by tests. */
	readonly now?: () => number;
}

/**
 * The rejection, written once.
 *
 * 401, no headers, empty body. The empty body is the decision: a caller that did
 * not present a valid token learns nothing — not whether the store exists, not
 * whether it is installed, not which of the ten checks its token failed. And no
 * framing header, because emitting one would require naming a store, and the only
 * store name available here came from a caller that just failed to prove anything.
 */
const REJECTED: EmbeddedScreenResponse = {
	status: STATUS.embeddedScreenRejected,
	headers: {},
	body: '',
};

/** Query parameter carrying the session token on the first embedded load. */
const ID_TOKEN_PARAMETER = 'id_token';

/** Query parameter carrying the store the browser claims. Parsed, never believed. */
const SHOP_PARAMETER = 'shop';

/**
 * Base used only to parse a request target that has no origin.
 *
 * `IncomingMessage.url` is a path and a query, which `new URL` cannot parse alone.
 * The host is never read back out — nothing in this module looks at
 * `url.hostname` — so any unresolvable name will do, and one that cannot resolve
 * is safer than a real one that could be reached by mistake.
 */
const REQUEST_TARGET_BASE = 'https://request.invalid';

/**
 * A shop domain that may safely become a file name.
 *
 * The same filesystem guard `src/sessions/sessionStore.ts` applies before it
 * touches a path, restated here because the predicate below builds a path and the
 * store does not export its guard. It is NOT the shop domain rule — that lives in
 * `src/security/shopDomain.ts` and is not restated anywhere (see
 * `src/contract/constants.ts`, section 4). Everything reaching it has already
 * passed the token's own `dest` pattern, so it should never fire; it exists so
 * that the day something reaches it that did not, the answer is "unknown store"
 * and not a path.
 */
const SAFE_SESSION_KEY_PATTERN = /^[a-z0-9][a-z0-9.-]{0,126}$/;

/**
 * Builds the handler.
 *
 * @param dependencies See {@link EmbeddedScreenDependencies}.
 * @returns A function from a request to a response. It never throws for an input a
 *          client can produce: every rejection, every upstream failure and every
 *          missing store is a response.
 */
export function createEmbeddedScreenHandler(
	dependencies: EmbeddedScreenDependencies,
): (request: EmbeddedScreenRequest) => Promise<EmbeddedScreenResponse> {
	const { config, sessionStore, adminClient, resolveLinkState, linkAccountUrl } = dependencies;
	const logger = dependencies.logger ?? standardOutputAccessLogger();
	const now = dependencies.now ?? Date.now;
	const isKnownShop = storedSessionExists(config.sessionStoreDir);

	return async function handleEmbeddedScreen(
		request: EmbeddedScreenRequest,
	): Promise<EmbeddedScreenResponse> {
		const target = new URL(request.url ?? ROUTES.embeddedScreen, REQUEST_TARGET_BASE);

		const token =
			readSessionTokenFromAuthorizationHeader(request.headers[SHOPIFY_HEADERS.authorization]) ??
			target.searchParams.get(ID_TOKEN_PARAMETER) ??
			undefined;

		const verification = verifySessionToken(
			token,
			config.shopifyClientSecret,
			target.searchParams.get(SHOP_PARAMETER) ?? undefined,
			{ audience: config.shopifyClientId, isKnownShop, now },
		);

		if (verification.outcome === 'rejected') {
			return REJECTED;
		}

		const shopDomain = verification.shopDomain;
		const session = await sessionStore.get(shopDomain);

		// The store passed `isKnownShop` a moment ago, so `null` here means the
		// record vanished or became unreadable in between — an uninstall notice
		// landing mid-request, or a corrupted file. Both are "authorise again", and
		// both answer the same 401 as an unknown store rather than a broken screen.
		if (session === null) {
			return REJECTED;
		}

		const at = new Date(now()).toISOString();
		const lookup = await readStoreName(adminClient, session);

		logger.adminApiAccess({
			actor: `embedded-screen:${shopDomain}`,
			at,
			shopDomain,
			document: documentNameOf(SHOP_SETTINGS_DOCUMENT),
			outcome: lookup.outcome,
		});

		// A revoked credential is not an error to show; it is the second reinstall
		// path of `design.md` D10. The install entry re-authorises the store, which
		// is the only thing that can fix it, and it is the surface that owns doing
		// so from inside the admin frame.
		if (lookup.outcome === 'revoked') {
			return redirectToInstallEntry(shopDomain);
		}

		await sessionStore.put({ ...session, lastAccessedAt: at });

		const notices: string[] = [];

		if (lookup.outcome !== 'succeeded') {
			notices.push(SCREEN_STRINGS.notices.storeNameUnavailable);
		}

		const link = await readLinkState(resolveLinkState, shopDomain, notices);

		const body = renderSettingsScreen({
			apiKey: config.shopifyClientId,
			shopName: lookup.shopName ?? shopDomain,
			shopDomain,
			link,
			linkAccountUrl: linkAccountUrl(shopDomain),
			notices,
			apiVersionWarning: apiVersionWarningFor(config.adminApiVersion, new Date(now())),
		});

		return {
			status: STATUS.embeddedScreenServed,
			headers: { ...securityHeadersFor(shopDomain), 'Content-Type': 'text/html; charset=utf-8' },
			body,
		};
	};
}

/** What the one Admin API call produced. */
interface StoreNameLookup {
	readonly outcome: AdminApiAccessOutcome;
	/** The store's name, when Shopify returned one. */
	readonly shopName: string | undefined;
}

/**
 * Runs the single query document against the store, and classifies whatever
 * happened.
 *
 * A revoked credential and an unreadable one are the SAME event to this screen:
 * `TokenCipherError` means the stored ciphertext no longer decrypts — a rotated
 * encryption key, a truncated file — and `CredentialRevoked` means Shopify refused
 * the token. In both cases this app holds no usable credential for the store and
 * the only remedy is to authorise again, so treating them differently would be two
 * code paths for one outcome (`src/sessions/encryption.ts`, closing note of §6).
 *
 * Everything else is transient as far as this screen is concerned: the merchant
 * still gets their screen, with the permanent domain in place of the store name
 * and a notice saying why. Refusing to render a connection state because a
 * decorative field is missing would turn a slow upstream into an app that looks
 * broken.
 */
async function readStoreName(
	adminClient: AdminGraphQLClient,
	session: StoreSession,
): Promise<StoreNameLookup> {
	try {
		const result = await adminClient.query<ShopSettingsResult>(session, SHOP_SETTINGS_DOCUMENT);
		const name = result?.shop?.name;

		// The client returns whatever Shopify sent, typed by the caller's
		// expectation rather than validated against it, so the shape is checked
		// here. A missing name is a lookup that did not produce one, not a screen
		// that paints `undefined` at the merchant.
		return typeof name === 'string' && name.trim().length > 0
			? { outcome: 'succeeded', shopName: name }
			: { outcome: 'failed', shopName: undefined };
	} catch (error) {
		if (error instanceof CredentialRevoked || error instanceof TokenCipherError) {
			return { outcome: 'revoked', shopName: undefined };
		}

		if (error instanceof AdminApiError) {
			return {
				outcome: error.code === 'admin_timed_out' ? 'timed-out' : 'failed',
				shopName: undefined,
			};
		}

		throw error;
	}
}

/**
 * Asks the injected resolver for the connection state, and turns a failure into a
 * sentence instead of into an answer.
 *
 * @param notices Appended to, in place, when the question could not be asked.
 */
async function readLinkState(
	resolveLinkState: (shopDomain: string) => Promise<LinkState>,
	shopDomain: string,
	notices: string[],
): Promise<LinkState> {
	try {
		return await resolveLinkState(shopDomain);
	} catch {
		notices.push(SCREEN_STRINGS.notices.linkStateUnavailable);

		return 'not_linked';
	}
}

/**
 * The merchant-facing notice when the pinned Admin API version is inside its
 * warning margin, or `undefined`.
 *
 * The margin, the calendar and the red that arrives ninety days early all belong
 * to `src/admin/apiVersion.ts`; this only surfaces it. Anything other than
 * `ApiVersionExpiringSoon` is swallowed on purpose: the one other failure that
 * function raises is `UnknownApiVersion`, and a version the calendar does not know
 * already stopped the app from starting, so re-raising it here would turn a
 * startup guarantee into a 500 on a merchant's screen.
 */
function apiVersionWarningFor(version: string, now: Date): string | undefined {
	try {
		assertFresh(version, now);
	} catch (error) {
		if (error instanceof ApiVersionExpiringSoon) {
			return SCREEN_STRINGS.notices.apiVersionExpiringSoon;
		}
	}

	return undefined;
}

/** Send the merchant back through authorisation, carrying the store. */
function redirectToInstallEntry(shopDomain: string): EmbeddedScreenResponse {
	const location = `${ROUTES.installEntry}?${SHOP_PARAMETER}=${encodeURIComponent(shopDomain)}`;

	return { status: STATUS.redirect, headers: { Location: location }, body: '' };
}

/**
 * Whether this app holds a stored session for a shop domain, SYNCHRONOUSLY.
 *
 * `verifySessionToken` needs this answer as a value, not as a promise, because its
 * frozen return type is a value; and it calls it LAST, after every cryptographic
 * and temporal check has passed, so this filesystem probe is unreachable by
 * unauthenticated traffic. That ordering is the whole reason a blocking
 * `existsSync` is acceptable here: it runs once per legitimate screen load and
 * never on a stranger's request.
 *
 * The file naming is the store's, restated (see {@link SAFE_SESSION_KEY_PATTERN}).
 * The looser half of the check — whether the record is READABLE and holds the four
 * fields — is left to `SessionStore.get` immediately afterwards, which is the
 * piece that owns it; a session file that exists but is corrupt answers the same
 * 401 by that route.
 */
function storedSessionExists(sessionStoreDir: string): (shopDomain: string) => boolean {
	return (shopDomain) => {
		if (!SAFE_SESSION_KEY_PATTERN.test(shopDomain) || shopDomain.includes('..')) {
			return false;
		}

		return existsSync(join(sessionStoreDir, `${shopDomain}${SESSION_FILE_SUFFIX}`));
	};
}

/**
 * The operation name of a GraphQL document.
 *
 * Derived from the document rather than written next to it: a constant naming the
 * query would be a second copy of the same fact, and the copy that drifts is
 * always the one nobody reads. The access log says WHICH query ran, so the name
 * has to follow the document it names.
 */
function documentNameOf(document: string): string {
	const match = /^\s*(?:query|mutation)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(document);

	return match?.[1] ?? 'unnamed';
}

/**
 * The default destination of access records: one JSON line on standard output.
 *
 * Standard output because that is where this app's logs go and where the host
 * collects them (`docs/STAFF-ACCESS.md`, section 5). One line of JSON because an
 * access record is read by a person grepping a container log and by nothing else,
 * and a shape that survives a grep is worth more here than one that needs a
 * parser.
 *
 * A default that DOES something, rather than a no-op: the record is a commitment
 * of the Protected Customer Data dossier, and a silent default would let a wiring
 * mistake remove it with every test still green.
 */
function standardOutputAccessLogger(): AdminApiAccessLogger {
	return {
		adminApiAccess(record: AdminApiAccessRecord): void {
			// Every field of `record` is enumerated in `AdminApiAccessRecord`, and the
			// data the query returned is not among them. See its docblock.
			console.log(JSON.stringify({ kind: 'admin-api-access', ...record }));
		},
	};
}
