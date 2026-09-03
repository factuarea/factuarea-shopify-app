import type { SessionStore } from '../sessions/sessionStore.js';
import type { WebhookHandler } from './complianceGuard.js';
import { WEBHOOK_ACCEPTED_RESPONSE } from './complianceGuard.js';

/**
 * `shop/redact` — erase everything this app holds about a STORE.
 *
 * Shopify sends this notice forty-eight hours after a merchant uninstalls the
 * app, and it is the third of the receivers the App Store review probes with a
 * wrong signature expecting exactly 401. That half is in
 * `./complianceGuard.ts`, which runs before this file does; by the time this
 * function is called the notice is authentic and the store domain has been
 * normalised.
 *
 *
 * ## What "everything" is, exhaustively
 *
 * One record: the store's session, which holds the store domain, the encrypted
 * access token and the two timestamps (`STORE_SESSION_FIELDS` in
 * `../contract/types.js`). Deleting it deletes the credential with it, because
 * the credential is a field of that record and is not copied anywhere else —
 * `../sessions/encryption.js` encrypts it on the way in and decrypts it at the
 * moment of use, never into a second store, a cache or a log.
 *
 * That is the entire inventory, and the list being short is what makes this
 * receiver truthful instead of hopeful. There is no buyer data to erase (this
 * app stores none, see `./customersRedact.ts`), no order, no invoice and no
 * queue entry: invoices are Factuarea's, and they are business records the
 * merchant is legally required to keep, so they are neither this app's to hold
 * nor this app's to delete.
 *
 *
 * ## Why this is a different receiver from `app/uninstalled`
 *
 * They delete the same record and they are not the same event.
 * `app/uninstalled` arrives at uninstall time and is what makes a reinstall
 * authorise again (`design.md` D10); `shop/redact` arrives two days later and
 * is a data-protection obligation Shopify audits. Either may arrive without the
 * other — a notice can be lost, and a merchant may have uninstalled while this
 * app was down — so each deletes on its own rather than assuming its sibling
 * ran. `SessionStore.delete` is idempotent precisely so that both can.
 */

/**
 * Builds the `shop/redact` receiver over the session store it deletes from.
 *
 * A factory rather than a bare function because this is the one compliance
 * receiver with a dependency; the other two hold no state and are exported as
 * plain handlers. The store arrives injected so that the tests drive a real
 * directory and the router (`src/server.ts`) passes the one store the process
 * runs on.
 *
 * @param sessions The session store this app persists to.
 */
export function createShopRedactReceiver(sessions: SessionStore): WebhookHandler {
	return async ({ shopDomain }) => {
		// Idempotent by contract: `SessionStore.delete` succeeds whether or not a
		// record was there (`../sessions/sessionStore.js`). Shopify retries a notice
		// whenever it is unsure the first delivery landed, and a receiver that threw
		// on "already gone" would answer 500 to its own successful work and be
		// retried until Shopify gave up — while the deletion the notice asked for
		// had in fact happened on the first attempt.
		await sessions.delete(shopDomain);

		return WEBHOOK_ACCEPTED_RESPONSE;
	};
}
