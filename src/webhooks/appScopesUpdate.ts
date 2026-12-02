import type { WebhookReceiverResponse } from '../contract/types.js';
import { coverageOf } from '../security/grantCoverage.js';
import type { SessionStore } from '../sessions/sessionStore.js';
import { WEBHOOK_ACCEPTED_RESPONSE, type WebhookHandler } from './complianceGuard.js';

/**
 * The `app/scopes_update` receiver: a store whose grant stopped covering what
 * this app declares stops having a session here.
 *
 *
 * ## IT IS HERE BECAUSE IT HAS AN EFFECT, not to keep a record of notices
 *
 * The app subscribes to exactly one lifecycle topic beyond the uninstall notice,
 * and the bar it had to clear was an EFFECT nothing else covers (`design.md` D6).
 * This is it: a merchant who REMOVES a permission from their Shopify admin — from
 * the app's page in their settings, without uninstalling anything — keeps a live
 * session in this app until the next time they open it. Until then the connector
 * goes on holding a token whose grant no longer covers what it publishes, and the
 * merchant sees nothing.
 *
 * Deleting the session on the notice closes exactly that window: the next launch
 * finds nothing stored, and the install entry point does what it does for any
 * store with no session — authorise, which is where the merchant sees the
 * permission screen and can grant the set again.
 *
 * A receiver that merely LOGGED the notice was the alternative and was rejected
 * by name: a fully built, fully tested, entirely inert receiver is the defect the
 * WooCommerce plugin shipped as `InvoiceCorrelationEndpoint` and that this epic
 * spent a change correcting (D-E69). If this topic had no effect to produce, it
 * would not be subscribed to at all.
 *
 *
 * ## A WIDENING MUST COST NOBODY THEIR SESSION, and that is the half to get wrong
 *
 * Shopify emits this topic "whenever the access scopes of any installation are
 * modified", which includes the good direction. A store that has just
 * re-consented to the seven permissions produces a notice here, and so does a
 * store that granted an eighth this app never asked for. Both keep their session:
 * the decision is made by `coverageOf` (`../security/grantCoverage.js`), which
 * asks whether every DECLARED permission is present and treats a wider grant as
 * covering (`design.md` D4).
 *
 * Getting that backwards would log out every merchant on the very delivery that
 * says they granted more — while answering 200 and looking perfectly healthy.
 *
 *
 * ## THE GRANT ARRIVES AS A JSON ARRAY UNDER `current`, NEVER AS A COMMA STRING
 *
 * Measured against Shopify's published payload for the pinned Admin API version
 * on 2026-09-19: the body is an object carrying `id`, `shop_id`, `previous`,
 * `current` and `updated_at`, and both grants are JSON ARRAYS of permission
 * identifiers.
 *
 * The other shape exists a few files away and must not be reached for here.
 * `parseGrantedScopes` splits the COMMA-SEPARATED `scope` string that the token
 * EXCHANGE answers with, and its own docblock says it is not for this route. Run
 * through it, a JSON array would come back as a single element — the whole list
 * as one unmatched name — every notice would read as a short grant, and this
 * receiver would delete the session of every store that WIDENED its permissions:
 * the exact opposite of what it is for. So the array is read as a list and handed
 * to `coverageOf` directly, and a `current` that is a string is not "the other
 * form we also accept": it is a body in a shape this topic does not send, and it
 * is not interpreted at all.
 *
 *
 * ## An unreadable body deletes nothing and answers SUCCESS
 *
 * A body that is not JSON, that is not an object, that carries no `current`, or
 * whose `current` is not a list of names, produces no effect and a 200.
 *
 * Both halves are deliberate. Nothing is deleted because a session is a
 * merchant's access to the app and this receiver has, in that case, learned
 * nothing about their grant — and "I could not read the notice" is not evidence
 * that anything was revoked. Success is answered because anything else makes
 * Shopify redeliver the same bytes for days, and a redelivery cannot repair a
 * body that was already complete when it arrived; the endpoint would simply be
 * marked as failing. The backup for this case is not a retry: it is the install
 * probe, which asks the Admin API what the grant actually is on the next launch
 * (`src/oauth/installEntry.ts`) and acts on a real answer rather than on a guess
 * made here.
 *
 *
 * ## Everything that guards this receiver has already happened
 *
 * Like the other four, this module is a pure handler behind
 * `guardComplianceWebhook` (`./complianceGuard.js`), which is the single gate all
 * five signed routes pass through. It VERIFIES NOTHING ITSELF, and that is a
 * property rather than an omission: a second implementation of the signature rule
 * is a second thing to get wrong, and it would be the one nobody probes. By the
 * time this function runs, the raw bytes have been read, verified against the
 * application secret, and the store domain has been resolved and normalised — so
 * an absent, invalid or unreadable signature answers exactly 401 and never
 * reaches this file, and "a rejected notice deletes nothing" is structural.
 *
 * `notice.shopDomain` comes from the guard, and for THIS topic it comes through
 * the guard's header fallback: a scope-change payload carries `shop_id`, a
 * number, and no `shop_domain` field, so there is nothing signed in the body to
 * prefer. `shop_id` is not a domain and is never treated as one. That is the same
 * path the uninstall notice takes, and a change to that fallback would break both
 * while leaving the three compliance receivers working.
 *
 *
 * ## THE STORE THIS RECEIVER ACTS ON IS NOT COVERED BY THE SIGNATURE
 *
 * Said plainly, because the paragraph above describes it as a mechanism and it is
 * also a limit. The HMAC is computed over the BODY
 * (`../security/webhookSignature.js`); `X-Shopify-Shop-Domain` is a header and is
 * signed by nothing. For the three compliance topics that does not matter — their
 * payloads carry `shop_domain` inside the signed bytes and the guard prefers it —
 * but a scope-change body has no such field, so the one value that decides WHOSE
 * session is deleted arrives outside everything the signature attests to.
 *
 * What that would buy, and what it would cost to reach:
 *
 *   - ANYONE ABLE TO PRESENT A (body, hmac) PAIR THAT VERIFIES CHOOSES THE
 *     AFFECTED STORE by editing one header. Not the store the body describes: any
 *     store.
 *   - Getting there is the hard part. Forging the pair requires the application
 *     secret, which is the same credential that lets the holder impersonate
 *     Shopify on every route in this app; REPLAYING a genuine delivery requires
 *     intercepting the TLS connection between Shopify and this deployment, and
 *     then it is still limited to bodies Shopify actually sent.
 *   - THE MAXIMUM EFFECT IS A DELETED SESSION. There is no read here, nothing is
 *     returned, no buyer data is touched and no credential is disclosed. The store
 *     whose session went is sent back to the permission screen on its next launch
 *     and re-authorises. It fails CLOSED, and costs one consent screen.
 *
 * IT IS PREEXISTING AND IT IS SHARED. `app/uninstalled` resolves its store the
 * same way and has done since the package was written; this topic inherits the
 * property rather than introducing it, and a change to the guard's fallback would
 * move both at once.
 *
 * AND IT HAS NO CLEAN FIX HERE. The value that IS inside the signed bytes is
 * `shop_id`, a number this app has never stored — matching on it would mean
 * persisting it as a fifth field of the per-store record, which is exactly what
 * `design.md` D12 refuses: the record is a closed list of four fields, the
 * compiler holds it at four (`STORE_SESSION_FIELD_COUNT`), `check:no-buyer-pii`
 * reads that list, and growing it changes what a data request has to answer, what
 * the Level 2 dossier has to defend and what a redaction notice has to erase. A
 * fifth field to narrow an attack that already requires the application secret is
 * the wrong trade, and it is declined on purpose rather than overlooked.
 *
 *
 * ## Idempotence, and what is NOT written here
 *
 * Shopify retries a notice it did not get a 2xx for, so this receiver runs more
 * than once for the same change, and it runs for stores whose session is already
 * gone. `SessionStore.delete` is idempotent, so there is nothing to check first
 * and no `get` to add: the state the notice asks for is the state that exists.
 * A failure of the delete itself is NOT swallowed — it propagates, the router
 * answers 500, Shopify redelivers, and the session is still on disk, which is
 * precisely when it should come back.
 *
 * The deletion is the ONLY durable thing this module does. The grant is read,
 * compared and discarded: it is not persisted, because the stored record is a
 * closed list of four fields and the reason it stays closed is written in
 * `../contract/types.ts` (`design.md` D12). And nothing here is logged — not the
 * body, not the grant, not the missing permissions, not any part of the
 * credential. A notice's body is material this app was handed, not material it
 * keeps, and the activity log is durable.
 */

/** The field the notice carries the CURRENTLY granted permissions in. A JSON array, never a string. */
const CURRENT_GRANT_FIELD = 'current';

/**
 * Builds the `app/scopes_update` receiver over a session store.
 *
 * The store is injected rather than constructed here so that the router owns the
 * single instance the process runs on (`createSessionStore`) and the tests can
 * aim a receiver at a temporary directory. It is also the ONLY collaborator: a
 * receiver that verified anything would need the application secret, and this one
 * does not take it.
 *
 * @param sessions The session store to delete from.
 *
 * @returns A handler for `guardComplianceWebhook`. It deletes the notifying
 *          store's session when the notice's current grant no longer covers the
 *          declared set, does nothing at all otherwise, and answers 200 with an
 *          empty body in every case. It does not branch on `notice.topic`: it is
 *          mounted on exactly one path.
 */
export function createAppScopesUpdateReceiver(sessions: SessionStore): WebhookHandler {
	return async (notice): Promise<WebhookReceiverResponse> => {
		const granted = currentGrant(notice.rawBody);

		if (granted !== null && !coverageOf(granted).covered) {
			await sessions.delete(notice.shopDomain);
		}

		return WEBHOOK_ACCEPTED_RESPONSE;
	};
}

/**
 * The permission names the notice declares as currently granted, or `null` when
 * the body is not one this topic sends.
 *
 * `null` is "nothing was learned", and it is the answer to every shape that is
 * not the documented one — unparseable bytes, a body that is not an object, a
 * missing `current`, a `current` that is not an array, and an array holding
 * anything that is not a string. None of them is repaired, widened or guessed at
 * here: a receiver that accepted a second shape would be deciding on its own what
 * Shopify meant, and the one shape it would most plausibly accept — the
 * comma-separated string — is the one that turns every widening into a deletion.
 *
 * The names themselves are NOT cleaned or filtered on the way out. Padding and
 * blank entries are `coverageOf`'s business, which already handles them for both
 * of its entry points, and doing it twice would put the rule in two places.
 */
function currentGrant(rawBody: Buffer): readonly string[] | null {
	let payload: unknown;

	try {
		payload = JSON.parse(rawBody.toString('utf8'));
	} catch {
		return null;
	}

	if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
		return null;
	}

	const current: unknown = (payload as Record<string, unknown>)[CURRENT_GRANT_FIELD];

	if (!Array.isArray(current)) {
		return null;
	}

	const names: string[] = [];

	for (const entry of current as readonly unknown[]) {
		if (typeof entry !== 'string') {
			return null;
		}

		names.push(entry);
	}

	return Object.freeze(names);
}
