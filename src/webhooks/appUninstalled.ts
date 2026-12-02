import type { WebhookReceiverResponse } from '../contract/types.js';
import type { SessionStore } from '../sessions/sessionStore.js';
import { WEBHOOK_ACCEPTED_RESPONSE, type WebhookHandler } from './complianceGuard.js';

/**
 * The `app/uninstalled` receiver: a store that removed the app stops having a
 * session here.
 *
 *
 * ## THIS IS NOT A COMPLIANCE WEBHOOK, and it is not optional either
 *
 * Shopify makes three topics mandatory for every public app —
 * `customers/data_request`, `customers/redact` and `shop/redact` — and this is
 * not one of them (`COMPLIANCE_WEBHOOK_ROUTES` in `../contract/constants.js`
 * names the three; `WEBHOOK_ROUTES` names those three plus this one and the
 * scope-change notice). Nobody fails a review for omitting it.
 *
 * What is failed for is the reinstall test, and this notice is what makes that
 * test mean anything. The review opens an app that a merchant has already
 * installed and uninstalled, and requires the FIRST response to be Shopify's
 * permission screen. An app that kept a session from the previous installation
 * could look at it, decide the store is already known, and serve its own screen
 * instead — which is the rejection. Deleting the session on uninstall is what
 * makes the next launch find nothing and authorise.
 *
 *
 * ## AND IT IS NOT SUFFICIENT ON ITS OWN. That is why there are two mechanisms
 *
 * This notice can simply never arrive. It is delivered over the network to a
 * deployment that may be restarting, mid-release or unreachable; Shopify retries
 * it for a while and then gives up. Nothing tells the app that a notice was
 * abandoned, so an app that trusted this receiver alone would hold a session it
 * believes is live for a store that uninstalled weeks ago — and the reinstall
 * test would fail exactly on the run where the notice went missing, which is the
 * kind of failure that gets retried rather than fixed.
 *
 * So the install entry point (`src/oauth/installEntry.ts`) does NOT trust a
 * stored session either: it revalidates the stored credential before serving
 * anything, and authorises again when Shopify refuses it (`design.md` D10
 * spells the pair out). The two together are cheap in the normal case and
 * correct in the rare one: this receiver removes the session the moment the
 * notice arrives, so the common path costs no Admin API call, and the
 * revalidation closes the window when it does not arrive.
 *
 * Neither half is redundant, and neither may be removed as "the other one covers
 * it". Removing this one puts an Admin API call on every single launch and
 * leaves dead credentials on disk until the retention sweep; removing the
 * revalidation reintroduces the window in which a dead session looks alive.
 *
 *
 * ## Everything that guards this receiver has already happened
 *
 * This module is a pure handler behind `guardComplianceWebhook`
 * (`./complianceGuard.js`), which is the single gate all five webhook routes
 * pass through and the only thing that emits
 * `STATUS.complianceWebhookRejected`. By the time this function is called the
 * guard has read the raw bytes through `readRawBody`, verified them against the
 * application secret, and resolved and normalised the store domain. So:
 *
 *   - an absent, invalid or unreadable signature answers exactly 401 with an
 *     empty body and NEVER reaches this file, which is what makes "a rejected
 *     notice deletes nothing" a structural property rather than a promise;
 *   - a signed notice whose store domain is not a permanent Shopify domain is
 *     answered 200 by the guard, with no effect. A 4xx there would be the
 *     intuitive answer and the wrong one — the notice is authentic, so refusing
 *     it does not stop anybody, it just makes Shopify redeliver the same
 *     malformed value until the subscription is disabled;
 *   - `notice.shopDomain` is therefore always a normalised
 *     `<store>.myshopify.com`, which is exactly what the session store takes as
 *     a key.
 *
 * The uninstall notice goes through the SAME guard as the three compliance
 * topics on purpose: it is signed the same way, and a second verification path
 * for one route is a second thing to get wrong.
 *
 * One consequence of the guard's resolution order is worth writing down here,
 * because it is invisible from this file and it is what makes attribution work
 * for THIS topic. The guard prefers the signed `shop_domain` field of the body
 * and falls back to the `X-Shopify-Shop-Domain` header. The uninstall payload is
 * a shop object: it carries `myshopify_domain`, not `shop_domain`. So this
 * route is attributed through the header fallback on every delivery — which
 * Shopify sends on every notice — and a change to that fallback would break this
 * receiver while leaving the three compliance ones working.
 *
 *
 * ## Idempotence, and why success is the only answer to a store with no session
 *
 * Shopify retries a notice whenever it does not get a 2xx, so this receiver will
 * be called more than once for the same uninstall, and it will be called for
 * stores whose session is already gone — an earlier delivery removed it, or
 * `shop/redact` did, or the retention sweep did. Every one of those is a
 * success: the state the notice asks for is the state that exists. Answering
 * anything else would make Shopify retry an operation that already succeeded,
 * and would eventually mark the endpoint as failing.
 *
 * `SessionStore.delete` is idempotent for the same reason, so there is nothing
 * to check first: this module deletes and answers success, and never asks
 * whether there was something there. A `get` before the `delete` would add a
 * read, two more failure modes and no information — the answer is the same
 * either way.
 *
 * A failure of the delete itself is NOT swallowed. It propagates, the router
 * answers 500, and Shopify redelivers — which is what should happen when the
 * session is still on disk. Answering 200 over a failed deletion would tell
 * Shopify the store is done while leaving a live credential behind, and nothing
 * would ever come back to it.
 */

/**
 * Builds the `app/uninstalled` receiver over a session store.
 *
 * The store is injected rather than constructed here so that the router owns the
 * single instance the process runs on (`createSessionStore`) and the tests can
 * aim a receiver at a temporary directory.
 *
 * @param sessions The session store to delete from.
 *
 * @returns A handler for `guardComplianceWebhook`: it deletes the notifying
 *          store's session and answers 200 with an empty body. It verifies
 *          nothing itself — see the guard section above — and it does not branch
 *          on `notice.topic`: it is mounted on exactly one path, and a signed
 *          notice arriving there is either the uninstall notice or a misrouted
 *          one whose correct handling is the same deletion.
 */
export function createAppUninstalledReceiver(sessions: SessionStore): WebhookHandler {
	return async (notice): Promise<WebhookReceiverResponse> => {
		await sessions.delete(notice.shopDomain);

		return WEBHOOK_ACCEPTED_RESPONSE;
	};
}
