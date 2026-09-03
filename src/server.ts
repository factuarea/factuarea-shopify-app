import {
	createServer as createHttpServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from 'node:http';

import { ROUTES, STATUS } from './contract/constants.js';
import type { WebhookReceiverResponse } from './contract/types.js';
import type { AppConfig } from './config/env.js';
import type { InstallEntryHandler } from './oauth/installEntry.js';
import type { OAuthCallbackHandler } from './oauth/callback.js';
import type { EmbeddedScreenRequest, EmbeddedScreenResponse } from './ui/embedded.js';
import { guardComplianceWebhook, type WebhookHandler } from './webhooks/complianceGuard.js';

/**
 * The router: the one place a path becomes a handler and a handler becomes bytes
 * on a socket.
 *
 * Everything about this file is deliberately small, and the smallness is the
 * feature. Three of the four properties the App Store review measures are
 * properties of ORDER and of EXACTNESS, and every one of them is decided here:
 *
 *   1. THE FIRST RESPONSE AFTER AN INSTALL IS THE AUTHORISATION REDIRECT. The
 *      launch path reaches its handler with nothing in front of it — no session
 *      layer, no sign-in, no welcome page — because there is nothing in front of
 *      it to put there. A framework with a middleware stack would make that a
 *      claim about somebody else's default configuration.
 *   2. AN UNSIGNED COMPLIANCE NOTICE IS ANSWERED WITH EXACTLY 401. The status
 *      and the headers come from this app's own guard
 *      (`./webhooks/complianceGuard.ts`) and are written out UNCHANGED. A
 *      generic authentication layer would decide that code itself, and its
 *      choice changes with an upgrade (`design.md` D5).
 *   3. NOTHING TOUCHES A WEBHOOK BODY BEFORE THE RAW-BODY READER. See the
 *      comment above `handleWebhook` below; that is task 21.2 and it is the
 *      failure that produces no error at all.
 *
 * ## What this router adds to a response: NOTHING
 *
 * A handler returns `{ status, headers, body }` and those three things are what
 * reaches the socket. No header is merged in, none is removed, none is
 * rewritten. Two reasons, and both are contracts somebody else already wrote:
 *
 *   - the webhook rejection is specified as carrying EXACTLY `Content-Length: 0`
 *     and nothing else, and a router that merged its own header map into every
 *     response would break that while every unit test kept passing, because the
 *     tests assert on the handler's value and not on the wire;
 *   - the framing header is per-store. `securityHeadersFor(shop)`
 *     (`./http/securityHeaders.ts`) names ONE store in `frame-ancestors`, and the
 *     only surface holding a store domain Shopify has vouched for is the embedded
 *     screen, which applies the map itself after verifying the session token. This
 *     router could only name a store a caller CLAIMED, and emitting a
 *     `frame-ancestors` for that would hand an attacker the framing permission the
 *     header exists to withhold. So the screen owns its headers and the router
 *     preserves them; that is what "the router applies the security headers to
 *     every screen response" means here, and it is the only form of it that is
 *     true.
 *
 * Node's own `http` server adds `Date` and `Connection` and nothing else. There
 * is no `Server` header and no `X-Powered-By`, because there is no framework
 * here to add one — which is also why adding one later would silently undo
 * `test/securityHeaders.test.ts`'s guarantee without touching that file.
 *
 * ## Exact matching, and why 404 rather than a redirect
 *
 * A path is matched by its EXACT pathname and its EXACT method. `/auth/` is not
 * `/auth`, and a `GET` on a webhook path is a 405 and not a 401. Shopify calls
 * fixed addresses that `shopify.app.toml` declares and `scripts/check-app-manifest.mjs`
 * compares against `ROUTES`; a router that helpfully redirected a near-miss would
 * make a manifest typo work in testing and fail in review, which is the worst
 * possible place to discover it.
 */

/** A response as every handler in this app produces one. */
interface RouteResponse {
	readonly status: number;
	readonly headers: Readonly<Record<string, string>>;
	readonly body: string;
}

/** The embedded screen handler, as `./ui/embedded.ts` builds it. */
export type EmbeddedScreenHandler = (
	request: EmbeddedScreenRequest,
) => Promise<EmbeddedScreenResponse>;

/** The four signed receivers, one per webhook path. */
export interface WebhookReceivers {
	readonly customersDataRequest: WebhookHandler;
	readonly customersRedact: WebhookHandler;
	readonly shopRedact: WebhookHandler;
	readonly appUninstalled: WebhookHandler;
}

/** Everything the router is handed. It builds nothing and reads no environment of its own. */
export interface ServerDependencies {
	/**
	 * The application secret, and only that.
	 *
	 * It is the secret Shopify signs every webhook body of this app with, and the
	 * router passes it to the guard. A `Pick` rather than the whole `AppConfig`
	 * because this file must not grow the ability to make a decision that depends
	 * on anything else.
	 */
	readonly config: Pick<AppConfig, 'shopifyClientSecret'>;
	/** Handler of {@link ROUTES.installEntry}. */
	readonly installEntry: InstallEntryHandler;
	/** Handler of {@link ROUTES.oauthCallback}. */
	readonly oauthCallback: OAuthCallbackHandler;
	/** Handler of {@link ROUTES.embeddedScreen}. */
	readonly embeddedScreen: EmbeddedScreenHandler;
	/** The four signed receivers. */
	readonly webhookReceivers: WebhookReceivers;
}

/**
 * Liveness path, answered with the two bytes `ok` and nothing else.
 *
 * It is NOT in `ROUTES` and that is deliberate. `ROUTES` enumerates the addresses
 * SHOPIFY calls — the manifest declares them, the coherence gate compares them,
 * and adding an operational path there would put a value in front of that gate
 * that has no counterpart to compare against. This one is called by the container
 * runtime, by a load balancer and by nobody else.
 *
 * It reveals NOTHING: no version, no build, no configuration, no store count. A
 * health endpoint is unauthenticated by definition, so everything it says is said
 * to everyone; "the process is up" is the whole question it is asked and the whole
 * answer it gives.
 */
export const HEALTH_CHECK_PATH = '/healthz';

/** Body of a healthy answer. */
const HEALTH_CHECK_BODY = 'ok';

/**
 * Status for a path this app serves under another method.
 *
 * Not in `STATUS` because no surface of the Shopify contract produces it: it is a
 * property of the router, which is the only piece that knows the whole path
 * table. Answering 404 instead would hide a manifest that declared the right
 * address with the wrong shape.
 */
const STATUS_METHOD_NOT_ALLOWED = 405;

/**
 * Status for a handler that threw.
 *
 * Reached only when a receiver fails for real — a session file that cannot be
 * deleted, a disk that is full. It is answered 500 ON PURPOSE for the webhook
 * paths: Shopify retries a notice that does not answer 2xx, and a delete that did
 * not happen must be retried. Swallowing it into a 200 would lose the notice
 * silently, which for `shop/redact` means data that should have gone and did not.
 */
const STATUS_INTERNAL_ERROR = 500;

/**
 * Base used only to split a request target into a pathname.
 *
 * `IncomingMessage.url` is a path plus a query, which `new URL` cannot parse on
 * its own. The host is never read back — nothing below looks at it — so a name
 * that cannot resolve is safer than a real one that could be reached by accident.
 */
const REQUEST_TARGET_BASE = 'https://request.invalid';

/** What a matched route does with the request. */
interface Route {
	readonly method: string;
	readonly handle: (request: IncomingMessage, target: string) => Promise<RouteResponse>;
}

/**
 * Build the HTTP server.
 *
 * @param dependencies Handlers and the application secret. See {@link ServerDependencies}.
 * @returns A server that is not listening yet; `src/index.ts` decides the port.
 */
export function createServer(dependencies: ServerDependencies): Server {
	const routes = buildRoutes(dependencies);

	return createHttpServer((request, response) => {
		void dispatch(routes, request, response);
	});
}

/** The whole path table, built once. */
function buildRoutes(dependencies: ServerDependencies): ReadonlyMap<string, Route> {
	const { config, installEntry, oauthCallback, embeddedScreen, webhookReceivers } = dependencies;
	const secret = config.shopifyClientSecret;

	const routes = new Map<string, Route>();

	routes.set(HEALTH_CHECK_PATH, {
		method: 'GET',
		handle: async () => ({
			status: STATUS.webhookAccepted,
			headers: { 'Content-Type': 'text/plain; charset=utf-8' },
			body: HEALTH_CHECK_BODY,
		}),
	});

	// The launch path. Nothing runs before this handler, which is the whole
	// requirement: its first act is to verify the launch signature and its only
	// possible answers are a redirect to Shopify's permission screen and a
	// rejection. There is no screen of this app's own to serve here, so there is
	// none to accidentally serve first.
	routes.set(ROUTES.installEntry, {
		method: 'GET',
		handle: async (_request, target) => installEntry({ url: target }),
	});

	// The authorisation return. Same shape as the launch — it authenticates itself
	// with the signature over its query string — so it is handed the target and no
	// headers, which is what its request type accepts.
	routes.set(ROUTES.oauthCallback, {
		method: 'GET',
		handle: async (_request, target) => oauthCallback({ url: target }),
	});

	// The embedded screen. This one DOES need the headers: the session token
	// arrives in `Authorization`, and on the first load inside the admin frame it
	// arrives in the query instead. The handler reads both and believes only the
	// token.
	routes.set(ROUTES.embeddedScreen, {
		method: 'GET',
		handle: async (request, target) => embeddedScreen({ url: target, headers: request.headers }),
	});

	const receivers: ReadonlyArray<readonly [string, WebhookHandler]> = [
		[ROUTES.customersDataRequest, webhookReceivers.customersDataRequest],
		[ROUTES.customersRedact, webhookReceivers.customersRedact],
		[ROUTES.shopRedact, webhookReceivers.shopRedact],
		[ROUTES.appUninstalled, webhookReceivers.appUninstalled],
	];

	for (const [path, receiver] of receivers) {
		routes.set(path, {
			method: 'POST',
			handle: async (request) => handleWebhook(request, secret, receiver),
		});
	}

	return routes;
}

/**
 * Hand a webhook request to the guard, UNTOUCHED. Task 21.2.
 *
 * THE ORDER HERE IS THE WHOLE POINT, AND INVERTING IT FAILS SILENTLY.
 *
 * `guardComplianceWebhook` verifies an HMAC computed over the RAW BYTES of the
 * body. `IncomingMessage` is a stream: it can be consumed exactly once. So if
 * anything reads it before the guard does — a body parser, a logging middleware
 * that echoes the payload, a framework that eagerly buffers `application/json`,
 * or even a well-meaning `JSON.parse` here to "route by topic" — one of two
 * things happens, and both are worse than an exception:
 *
 *   - the stream is already consumed, and the reader downstream sees an EMPTY
 *     body, so the digest is computed over nothing and never matches; or
 *   - the body was parsed and re-serialised, and the bytes differ from what was
 *     signed by a space or a key order, so the digest is computed over
 *     SOMETHING ELSE and never matches.
 *
 * Neither raises an error. Both produce a valid, authentic Shopify notice
 * answered with 401 — which is the exact status the review demands for a FORGED
 * notice, so every self-test and every review probe still passes while every real
 * compliance notice is being rejected. After eight consecutive failures in four
 * hours Shopify deletes the store's webhook subscriptions, and the first symptom
 * anyone sees is stores that silently stopped working.
 *
 * That is why `./webhooks/rawBody.ts` is the single reader in this repository,
 * why `test/webhookSignature.test.ts` sweeps `src/**` for any other module that
 * reads a request, and why the request below is passed by reference with nothing
 * done to it first.
 */
async function handleWebhook(
	request: IncomingMessage,
	secret: string,
	receiver: WebhookHandler,
): Promise<WebhookReceiverResponse> {
	return guardComplianceWebhook(request, secret, receiver);
}

/** Route one request and write whatever comes back. */
async function dispatch(
	routes: ReadonlyMap<string, Route>,
	request: IncomingMessage,
	response: ServerResponse,
): Promise<void> {
	const target = request.url ?? '/';

	let pathname: string;

	try {
		pathname = new URL(target, REQUEST_TARGET_BASE).pathname;
	} catch {
		// A request target `new URL` cannot parse is not a path this app serves.
		write(response, notFound());
		return;
	}

	const route = routes.get(pathname);

	if (route === undefined) {
		write(response, notFound());
		return;
	}

	if (request.method !== route.method) {
		write(response, methodNotAllowed(route.method));
		return;
	}

	try {
		write(response, await route.handle(request, target));
	} catch {
		// The error is not described to the caller. What went wrong here is either
		// this app's own failure or a detail of its storage, and neither is
		// anything an unauthenticated caller has business learning. What matters to
		// Shopify is the status: 500 means "retry", and for a redaction notice that
		// is the difference between data that goes and data that stays.
		write(response, internalError());
	}
}

/** 404 with an empty body: no path list, no hint, no redirect to a near miss. */
function notFound(): RouteResponse {
	return { status: STATUS.notFound, headers: { 'Content-Length': '0' }, body: '' };
}

/** 405 naming the one method the path accepts, which is what `Allow` is for. */
function methodNotAllowed(method: string): RouteResponse {
	return {
		status: STATUS_METHOD_NOT_ALLOWED,
		headers: { Allow: method, 'Content-Length': '0' },
		body: '',
	};
}

/** 500 with an empty body. */
function internalError(): RouteResponse {
	return { status: STATUS_INTERNAL_ERROR, headers: { 'Content-Length': '0' }, body: '' };
}

/**
 * Write a response verbatim.
 *
 * The headers are the handler's own map, copied into `writeHead` and never
 * merged with anything of the router's. See the header of this file for why that
 * is a contract and not a style choice.
 */
function write(response: ServerResponse, result: RouteResponse): void {
	if (response.headersSent || response.writableEnded) {
		// The socket went away mid-handler. There is nothing to say and nothing to
		// log: a client that hung up is not an event.
		return;
	}

	response.writeHead(result.status, { ...result.headers });
	response.end(result.body);
}
