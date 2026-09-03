import { SHOPIFY_REQUEST_HEADERS } from '../contract/constants.js';
import { CredentialRevoked } from '../contract/errors.js';
import type { StoreSession } from '../contract/types.js';
import { resolveApiVersion } from './apiVersion.js';

/**
 * The ONE place this app talks to the Shopify Admin API.
 *
 *
 * ## Single emitter, and single query STYLE
 *
 * Every outbound call goes through `AdminGraphQLClient.query()`. Nothing else
 * composes an Admin API URL, sets the access-token header or reads a response
 * body, and that is what makes the App Store review's "no legacy REST calls"
 * requirement a property of this repository rather than a hope: there is one URL
 * builder to inspect (`adminGraphqlUrl()` below) and one place a second style
 * could ever appear (`design.md` D7).
 *
 * NOTE FOR THE LEGACY-CALL GATE (`scripts/check-legacy-admin-calls.mjs`, written
 * by its own phase). The GraphQL endpoint is `/admin/api/<version>/graphql.json`,
 * which has exactly the shape of the forbidden `/admin/api/<version>/<resource>.json`
 * REST path — the same path form, with `graphql` where the resource name goes. The
 * gate therefore has to exempt `graphql.json` specifically, by name and not by a
 * loosened expression: a gate relaxed enough to miss this line would also miss
 * `orders.json`, and a gate that flags it would be permanently red on the one file
 * that guarantees the property it checks.
 *
 *
 * ## The token arrives DECRYPTED, through an injected function
 *
 * `StoreSession.encryptedAccessToken` is what the store keeps, and decrypting it
 * is `decryptToken(ciphertext, keyHex)` in `src/sessions/encryption.ts`. This
 * module does NOT import it and does not know the encryption key: it receives a
 * `resolveAccessToken(session)` function and calls it. Two reasons, and the second
 * is the load-bearing one:
 *
 *   - the key is configuration, so a client that read it would need the whole
 *     environment to exist before a single unit test could construct one;
 *   - the emitter never holds key material, so no failure in it can log a key. The
 *     token it does hold is written into one header and into nothing else — never
 *     a message, never an error, never a log line.
 *
 * The composition (`resolveAccessToken: (session) => decryptToken(session.encryptedAccessToken, config.sessionEncryptionKey)`)
 * belongs to the phases that wire the install entry point and the server.
 *
 *
 * ## Four outcomes, four types, and none of them is a bare Error
 *
 * A caller has to be able to tell these apart, because the ACTION for each is
 * different and one of them is not a failure at all:
 *
 *   - {@link CredentialRevoked} (HTTP 401/403) — the token is dead. It is the
 *     SIGNAL that triggers a fresh authorisation, and swallowing it into a generic
 *     failure turns a self-healing case into an app the merchant cannot reopen.
 *     It is the contract's own error type, not a local one, precisely because
 *     `src/oauth/installEntry.ts` branches on it.
 *   - {@link AdminGraphQLError} (HTTP 200 with `errors` in the body) — GraphQL
 *     answers 200 for a query it refused to run. A client that only looked at the
 *     status code would read the empty `data` as "the store has no name".
 *   - {@link AdminRequestTimedOut} — the deadline passed. Retryable.
 *   - {@link AdminHttpError} / {@link AdminTransportError} — anything else Shopify
 *     or the network did. Not retryable without looking.
 */

/** Machine-readable identity of each Admin API failure raised here. */
export type AdminApiErrorCode =
	| 'admin_graphql_error'
	| 'admin_http_error'
	| 'admin_timed_out'
	| 'admin_transport_failed';

/**
 * Base of every Admin API failure this module raises.
 *
 * It does NOT extend `ShopifyAppError`: that base carries one of the seven codes
 * frozen in `src/contract/errors.ts`, and none of them describes "the Admin API
 * did something unexpected". Inventing an eighth would widen a closed catalogue
 * from a module that only ever reports upwards. `CredentialRevoked` stays where it
 * is, in the contract, because it is the one outcome other modules branch on.
 *
 * No message here ever carries the access token, the application secret or any
 * part of either — same prohibition as `src/contract/errors.ts`, same reason. The
 * shop domain is included because it is not a secret and without it an operator
 * cannot tell which store an error is about.
 */
export class AdminApiError extends Error {
	public readonly code: AdminApiErrorCode;
	public readonly shopDomain: string;

	public constructor(code: AdminApiErrorCode, shopDomain: string, message: string) {
		super(message);
		this.name = new.target.name;
		this.code = code;
		this.shopDomain = shopDomain;
	}
}

/**
 * Shopify answered HTTP 200 and put errors in the body.
 *
 * This is the failure that looks like a success. GraphQL reports a rejected query
 * — a bad field, a missing scope, a throttled request — with status 200 and an
 * `errors` array, so a client that branches on the status code alone reads the
 * absent `data` as an empty store instead of as a failure.
 */
export class AdminGraphQLError extends AdminApiError {
	/** The messages Shopify returned, in order. Never any part of a credential. */
	public readonly errorMessages: readonly string[];

	public constructor(shopDomain: string, errorMessages: readonly string[]) {
		super(
			'admin_graphql_error',
			shopDomain,
			`The Shopify Admin API rejected the query for ${shopDomain} and answered HTTP 200 with errors in the body, ` +
				'so no data was read. Shopify reports a refused query this way, which is why the status code alone is ' +
				`not enough to tell success from failure. Errors: ${errorMessages.join(' | ')}. If they mention access ` +
				'or scopes, the store authorised an older permission set and has to authorise the app again; if they ' +
				'mention a field, the pinned Admin API version in src/contract/constants.ts no longer serves it.',
		);
		this.errorMessages = errorMessages;
	}
}

/**
 * Shopify answered with a status this app does not expect and cannot interpret.
 *
 * 401 and 403 are NOT here: they are {@link CredentialRevoked}, because they mean
 * something specific and are acted on rather than reported.
 */
export class AdminHttpError extends AdminApiError {
	public readonly status: number;

	public constructor(shopDomain: string, status: number) {
		super(
			'admin_http_error',
			shopDomain,
			`The Shopify Admin API answered HTTP ${status} for ${shopDomain}, which this app does not expect and ` +
				'cannot interpret, so nothing was read. A 404 usually means the pinned Admin API version no longer ' +
				'exists; a 429 means the store is being throttled and the call can be retried; a 5xx is Shopify. Check ' +
				"Shopify's status page and the pinned version in src/contract/constants.ts.",
		);
		this.status = status;
	}
}

/** The request did not finish within the deadline. Retryable. */
export class AdminRequestTimedOut extends AdminApiError {
	public readonly timeoutMs: number;

	public constructor(shopDomain: string, timeoutMs: number) {
		super(
			'admin_timed_out',
			shopDomain,
			`The Shopify Admin API did not answer for ${shopDomain} within ${timeoutMs} ms, so the request was ` +
				'abandoned and nothing was read. The deadline exists so a slow upstream cannot hold a merchant-facing ' +
				'screen open indefinitely. Retry: this failure says nothing about whether the store or the token is ' +
				"healthy. If it repeats, check Shopify's status page.",
		);
		this.timeoutMs = timeoutMs;
	}
}

/**
 * The request never produced a readable answer.
 *
 * Covers the two cases with the same remedy: the transport itself failed (DNS,
 * TLS, connection reset), and the answer arrived but was not the JSON body a
 * GraphQL endpoint is required to return.
 */
export class AdminTransportError extends AdminApiError {
	public constructor(shopDomain: string, detail: string) {
		super(
			'admin_transport_failed',
			shopDomain,
			`The request to the Shopify Admin API for ${shopDomain} produced no readable answer, so nothing was read: ` +
				`${detail} Check that this deployment can reach ${shopDomain} over HTTPS and that no proxy is ` +
				'rewriting the response.',
		);
	}
}

/**
 * How long a single Admin API call may take.
 *
 * 15 seconds, measured equal to `integrations.shopify.request_timeout_seconds` in
 * the Factuarea backend on 2026-09-03, so the two deployments give the same
 * upstream the same patience. It is bounded rather than generous on purpose: this
 * call sits between the merchant and a screen inside the Shopify admin, and a
 * request with no deadline holds that screen open for as long as Shopify feels
 * like taking.
 */
export const ADMIN_REQUEST_TIMEOUT_MS = 15_000;

/** The subset of a `fetch` response this client reads. */
export interface AdminFetchResponse {
	readonly status: number;
	text(): Promise<string>;
}

/** The request this client makes. */
export interface AdminFetchInit {
	readonly method: string;
	readonly headers: Readonly<Record<string, string>>;
	readonly body: string;
	readonly signal: AbortSignal;
}

/**
 * The transport, narrowed to what this client uses.
 *
 * `globalThis.fetch` satisfies it, which is the default. It is an injection point
 * so the tests can drive all four outcomes without a network, and so this package
 * keeps its zero runtime dependencies: the transport is Node's own.
 */
export type AdminFetch = (url: string, init: AdminFetchInit) => Promise<AdminFetchResponse>;

/**
 * The only interface anything outside this module holds.
 *
 * Frozen in `src/contract/constants.ts` section 2 and implemented here exactly
 * once.
 */
export interface AdminGraphQLClient {
	query<T>(session: StoreSession, document: string, variables?: Readonly<Record<string, unknown>>): Promise<T>;
}

/** What the client needs from outside itself. */
export interface AdminGraphQLClientDependencies {
	/**
	 * Turns a stored session into the access token to send.
	 *
	 * Wired as `(session) => decryptToken(session.encryptedAccessToken, config.sessionEncryptionKey)`
	 * by whoever builds the client. Injected rather than imported so this module
	 * never touches key material — see the note at the top of the file.
	 */
	readonly resolveAccessToken: (session: StoreSession) => string;
	/** Pinned Admin API version. Defaults to the configured, calendar-checked pin. */
	readonly apiVersion?: string;
	/** Transport. Defaults to Node's global `fetch`. */
	readonly fetch?: AdminFetch;
	/** Deadline for one call. Defaults to {@link ADMIN_REQUEST_TIMEOUT_MS}. */
	readonly timeoutMs?: number;
}

/**
 * Build the client.
 *
 * The version is resolved ONCE, when the client is built, and not per call: it
 * cannot change while the process runs, and resolving it per call would re-read
 * and re-validate the environment on the merchant's critical path.
 *
 * @throws {UnknownApiVersion} at construction time when no version is supplied and
 *   the configured pin is not in the calendar — which is the startup refusal
 *   `design.md` D8 asks for.
 */
export function createAdminGraphQLClient(dependencies: AdminGraphQLClientDependencies): AdminGraphQLClient {
	const apiVersion = dependencies.apiVersion ?? resolveApiVersion();
	const transport = dependencies.fetch ?? globalThis.fetch;
	const timeoutMs = dependencies.timeoutMs ?? ADMIN_REQUEST_TIMEOUT_MS;

	return {
		async query<T>(
			session: StoreSession,
			document: string,
			variables?: Readonly<Record<string, unknown>>,
		): Promise<T> {
			const shopDomain = session.shopDomain;
			const signal = AbortSignal.timeout(timeoutMs);

			const body = JSON.stringify(
				variables === undefined ? { query: document } : { query: document, variables },
			);

			let response: AdminFetchResponse;

			try {
				response = await transport(adminGraphqlUrl(shopDomain, apiVersion), {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Accept: 'application/json',
						[SHOPIFY_REQUEST_HEADERS.adminAccessToken]: dependencies.resolveAccessToken(session),
					},
					body,
					signal,
				});
			} catch (cause) {
				// The signal is the authority on WHY the call ended, not the shape
				// of the rejection: a timed-out `fetch` rejects with an AbortError
				// whose cause is a TimeoutError in some runtimes and with the
				// TimeoutError itself in others, and branching on either name would
				// misreport a timeout as a network failure on the runtime that
				// spells it the other way.
				if (signal.aborted) {
					throw new AdminRequestTimedOut(shopDomain, timeoutMs);
				}

				throw new AdminTransportError(shopDomain, `the request failed before any answer arrived (${reasonOf(cause)}).`);
			}

			if (response.status === 401 || response.status === 403) {
				throw new CredentialRevoked(shopDomain);
			}

			if (response.status < 200 || response.status > 299) {
				throw new AdminHttpError(shopDomain, response.status);
			}

			return readGraphqlBody<T>(shopDomain, await readText(shopDomain, response));
		},
	};
}

/**
 * The Admin API endpoint of one store, at the pinned version.
 *
 * The ONLY place an Admin API URL is composed. See the note to the legacy-call
 * gate at the top of this file about the shape of this path.
 */
function adminGraphqlUrl(shopDomain: string, apiVersion: string): string {
	return `https://${shopDomain}/admin/api/${apiVersion}/graphql.json`;
}

/** The response body as text, or a transport failure. */
async function readText(shopDomain: string, response: AdminFetchResponse): Promise<string> {
	try {
		return await response.text();
	} catch (cause) {
		throw new AdminTransportError(shopDomain, `the answer could not be read (${reasonOf(cause)}).`);
	}
}

/**
 * Turn a GraphQL body into data, or into the right typed failure.
 *
 * The `errors` check comes FIRST and is not conditional on `data` being absent:
 * GraphQL may return partial data alongside errors, and treating a partial answer
 * as a whole one is how a screen ends up rendering half a store as if it were all
 * of it.
 */
function readGraphqlBody<T>(shopDomain: string, text: string): T {
	let parsed: unknown;

	try {
		parsed = JSON.parse(text);
	} catch {
		throw new AdminTransportError(shopDomain, 'the answer was not JSON, which a GraphQL endpoint always returns.');
	}

	if (typeof parsed !== 'object' || parsed === null) {
		throw new AdminTransportError(shopDomain, 'the answer was JSON but not an object, so it carries no GraphQL result.');
	}

	const body = parsed as { readonly errors?: unknown; readonly data?: unknown };
	const errorMessages = graphqlErrorMessages(body.errors);

	if (errorMessages.length > 0) {
		throw new AdminGraphQLError(shopDomain, errorMessages);
	}

	if (body.data === undefined || body.data === null) {
		throw new AdminTransportError(
			shopDomain,
			'the answer carried neither data nor errors, so it is not a GraphQL result at all.',
		);
	}

	return body.data as T;
}

/**
 * The messages inside a GraphQL `errors` array.
 *
 * An entry without a readable message still counts: what matters is that the query
 * was refused, and dropping the unreadable ones would let a body with one
 * malformed error through as a success.
 */
function graphqlErrorMessages(errors: unknown): readonly string[] {
	if (!Array.isArray(errors) || errors.length === 0) {
		return [];
	}

	return errors.map((entry: unknown) => {
		if (typeof entry === 'object' && entry !== null) {
			const message = (entry as { readonly message?: unknown }).message;

			if (typeof message === 'string' && message !== '') {
				return message;
			}
		}

		return 'an error with no readable message';
	});
}

/**
 * A short description of a thrown value, for a message.
 *
 * Only the `message` of an `Error`, never the value itself and never a stack: the
 * body of a failed request can contain anything, including a token echoed back by
 * a misbehaving proxy.
 */
function reasonOf(cause: unknown): string {
	return cause instanceof Error && cause.message !== '' ? cause.message : 'no further detail available';
}
