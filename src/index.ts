import type { Server } from 'node:http';

import { assertFresh, ApiVersionExpiringSoon, resolveApiVersion } from './admin/apiVersion.js';
import { createAdminGraphQLClient } from './admin/graphqlClient.js';
import { loadConfig, type AppConfig } from './config/env.js';
import { ShopifyAppError } from './contract/errors.js';
import type { StoreSession } from './contract/types.js';
import { createOAuthCallbackHandler } from './oauth/callback.js';
import { createInstallEntryHandler } from './oauth/installEntry.js';
import { decryptToken } from './sessions/encryption.js';
import { purgeExpiredSessions } from './sessions/retention.js';
import { createSessionStore, type SessionStore } from './sessions/sessionStore.js';
import { createServer } from './server.js';
import { createEmbeddedScreenHandler } from './ui/embedded.js';
import { buildLinkAccountUrl } from './ui/linkAccount.js';
import type { LinkState } from './ui/render.js';
import { createAppScopesUpdateReceiver } from './webhooks/appScopesUpdate.js';
import { createAppUninstalledReceiver } from './webhooks/appUninstalled.js';
import { handleCustomersDataRequest } from './webhooks/customersDataRequest.js';
import { handleCustomersRedact } from './webhooks/customersRedact.js';
import { createShopRedactReceiver } from './webhooks/shopRedact.js';

/**
 * The entry point: validate, resolve, schedule, listen — in that order, and the
 * order is the design.
 *
 * Everything this file does is a decision made ONCE, at startup, so that no
 * request ever has to make it. Four things happen before the socket is open, and
 * three of them can stop the process:
 *
 *   1. THE ENVIRONMENT IS VALIDATED IN FULL (`./config/env.ts`). Starting
 *      half-configured is worse than not starting: an app with no session
 *      encryption key stores tokens it cannot protect, and one with the wrong
 *      client secret rejects every notice Shopify sends until Shopify deletes the
 *      store's subscriptions. A missing or malformed key stops startup naming the
 *      KEY, never the value.
 *   2. THE PINNED ADMIN API VERSION IS RESOLVED AGAINST THE CALENDAR
 *      (`./admin/apiVersion.ts`). A version the calendar does not list STOPS THE
 *      PROCESS. That is the requirement written in the specification, and its
 *      reason is that Shopify answers an unknown version by falling forward to a
 *      supported one — HTTP 200, another version's fields, and nothing anywhere
 *      that reports it.
 *   3. THE FRESHNESS OF THAT VERSION IS CHECKED, AND ONLY WARNS. This is the one
 *      deliberate asymmetry in the list and it is worth reading. `assertFresh`
 *      throws when fewer than ninety days of support remain, and that red belongs
 *      to continuous integration, where a human reads it and raises the pin. If it
 *      stopped the process instead, a perfectly working production deployment
 *      would refuse to restart ninety days before a date that has not arrived —
 *      an outage this app would have caused itself, over a version Shopify is
 *      still serving. So it is logged, loudly, and the embedded screen shows the
 *      merchant nothing about it beyond the notice `./ui/embedded.ts` already
 *      renders. Raising the pin is the fix; moving the date in the calendar is
 *      not, and the message says so.
 *   4. THE RETENTION PURGE IS SCHEDULED. See {@link PURGE_INTERVAL_MS}.
 *
 * ## Composition happens here and nowhere else
 *
 * Every module in this repository takes what it needs as an argument. Not one of
 * them reads `process.env`, opens the session directory or builds an HTTP client
 * on its own, which is what lets the whole of them be tested without a container,
 * a port or a network. The price of that is exactly this file: one place where
 * the real implementations are chosen and handed down. It is the only file in
 * `src/` that both reads the environment and touches the process.
 */

/**
 * How often the retention purge runs: once a day.
 *
 * DAILY is a commitment, not a default. `docs/PROTECTED-CUSTOMER-DATA.md` and
 * `docs/DATA-RETENTION.md` answer the review's retention question by naming a
 * period (`SESSION_RETENTION_DAYS` in `./sessions/retention.ts`) AND the
 * mechanism that enforces it, and a period nothing enforces is a sentence in a
 * document. A daily sweep bounds how long a record can outlive its period by one
 * day, which is the granularity the declared period is written in.
 *
 * The timer is `unref`ed so it never by itself keeps the process alive: what
 * keeps this process alive is the listening socket, and a shutdown must not wait
 * up to twenty-four hours for a timer to fire.
 */
export const PURGE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Signals that mean "finish and stop". */
const SHUTDOWN_SIGNALS = ['SIGTERM', 'SIGINT'] as const;

/**
 * Build every real implementation and start listening.
 *
 * @throws {ShopifyAppError} when the environment or the pinned version will not
 *   support a running app. Nothing is listening at that point, so the process
 *   simply stops.
 */
function start(): void {
	const config = loadConfig();

	// Stops the process when the calendar does not know the pin. See point 2 above.
	const apiVersion = resolveApiVersion(config);
	warnIfApiVersionIsExpiring(apiVersion);

	const sessionStore = createSessionStore(config);

	const adminClient = createAdminGraphQLClient({
		apiVersion,
		// The stored token is decrypted at the moment of use and never before. The
		// key lives in the environment and never in the store, so a session file on
		// its own yields nothing readable (`./sessions/encryption.ts`).
		resolveAccessToken: (session: StoreSession) =>
			decryptToken(session.encryptedAccessToken, config.sessionEncryptionKey),
	});

	const server = createServer({
		config,
		installEntry: createInstallEntryHandler({ config, sessionStore, adminClient }),
		oauthCallback: createOAuthCallbackHandler({ config, sessionStore }),
		embeddedScreen: createEmbeddedScreenHandler({
			config,
			sessionStore,
			adminClient,
			resolveLinkState,
			linkAccountUrl: (shopDomain: string) => buildLinkAccountUrl(config, shopDomain),
		}),
		webhookReceivers: {
			customersDataRequest: handleCustomersDataRequest,
			customersRedact: handleCustomersRedact,
			shopRedact: createShopRedactReceiver(sessionStore),
			appUninstalled: createAppUninstalledReceiver(sessionStore),
			// Built over the SAME session store as the uninstall receiver, because it
			// does the same thing for the same reason: a store whose grant stopped
			// covering what this app declares stops having a session, so the next
			// launch authorises instead of serving a screen the grant cannot back.
			appScopesUpdate: createAppScopesUpdateReceiver(sessionStore),
		},
	});

	schedulePurge(sessionStore);
	listen(server, config);
}

/**
 * Whether a Factuarea account is linked to a store.
 *
 * ALWAYS `not_linked`, and that is a declared shortfall rather than a stub left
 * behind. NOTHING TELLS THIS APP THAT A STORE GOT LINKED: the backend's
 * credential leg ends in Factuarea's own interface and sends this app no
 * notification, and no signed endpoint exists for asking it — closing that needs
 * a change to the backend, which this package is prohibited from making. The
 * limitation is written out in `docs/LIMITATIONS.md`, section 1.
 *
 * `not_linked` is the right answer to be wrong with, and that is the whole reason
 * it is the wiring. It never claims that invoicing is running. The screen shows
 * the merchant the action that starts the link and says, in as many words, that
 * nothing is being invoiced yet — which is true before the link and merely
 * incomplete after it. The opposite default would tell a merchant their orders
 * are being invoiced while nothing is happening, and that is discovered at the
 * end of a quarter.
 */
async function resolveLinkState(): Promise<LinkState> {
	return 'not_linked';
}

/** Run the retention purge now, and once a day from now on. */
function schedulePurge(sessionStore: SessionStore): void {
	const timer = setInterval(() => {
		void runPurge(sessionStore);
	}, PURGE_INTERVAL_MS);

	// See PURGE_INTERVAL_MS: the socket keeps the process alive, not this timer.
	timer.unref();

	// One sweep at startup, so a deployment that is restarted more often than it
	// is left running still enforces the period. Without it, a process that never
	// stays up for a full day would never purge anything and the retention answer
	// would be true only of a deployment nobody has.
	void runPurge(sessionStore);
}

/** One sweep. A failure is reported and never brings the process down. */
async function runPurge(sessionStore: SessionStore): Promise<void> {
	try {
		const removed = await purgeExpiredSessions(sessionStore);
		console.log(
			JSON.stringify({ event: 'retention.purge', at: new Date().toISOString(), removed }),
		);
	} catch (error) {
		// A purge that could not run is an operational problem, not a reason to
		// stop serving: refusing to answer a compliance notice because a sweep
		// failed would trade a small problem for the one that suspends the app.
		console.error(
			JSON.stringify({
				event: 'retention.purge.failed',
				at: new Date().toISOString(),
				reason: describe(error),
			}),
		);
	}
}

/** Open the socket and arrange to close it cleanly. */
function listen(server: Server, config: AppConfig): void {
	server.listen(config.port, () => {
		console.log(
			JSON.stringify({
				event: 'server.listening',
				at: new Date().toISOString(),
				port: config.port,
				environment: config.environment,
			}),
		);
	});

	for (const signal of SHUTDOWN_SIGNALS) {
		process.on(signal, () => {
			// Stop accepting, let what is in flight finish, and let the process end
			// on its own once nothing is holding it. A container runtime sends
			// SIGTERM and then waits; a webhook cut off mid-write would be retried by
			// Shopify, but a redaction interrupted halfway is worth the few
			// milliseconds this costs.
			console.log(JSON.stringify({ event: 'server.stopping', at: new Date().toISOString(), signal }));
			server.close();
		});
	}
}

/**
 * Log the freshness warning, without stopping anything.
 *
 * The reasoning is point 3 in this file's header. The message `assertFresh`
 * raises already names the version, the date, the file to edit and the repair
 * that would be wrong, so it is passed through whole rather than summarised.
 */
function warnIfApiVersionIsExpiring(apiVersion: string): void {
	try {
		assertFresh(apiVersion, new Date());
	} catch (error) {
		if (error instanceof ApiVersionExpiringSoon) {
			console.warn(
				JSON.stringify({
					event: 'admin.api.version.expiring',
					at: new Date().toISOString(),
					version: error.version,
					sunset: error.sunset,
					daysLeft: error.daysLeft,
					message: error.message,
				}),
			);
			return;
		}

		throw error;
	}
}

/** A short description of a failure, with no secret and no path in it. */
function describe(error: unknown): string {
	if (error instanceof ShopifyAppError) {
		return `${error.code}: ${error.message}`;
	}

	return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

try {
	start();
} catch (error) {
	// Nothing is listening yet, so this is the whole of the failure. It is written
	// to standard error as prose rather than as a JSON line: the reader is a person
	// looking at why a container will not come up, and the messages this app raises
	// for a bad environment are written for exactly that person — they name the key
	// that is wrong and what to do about it, and never the value, because half of
	// them are secrets.
	process.stderr.write(`${describe(error)}\n`);
	process.exitCode = 1;
}
