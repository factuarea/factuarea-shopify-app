import type { IncomingMessage } from 'node:http';

import { SHOPIFY_HEADERS, STATUS } from '../contract/constants.js';
import { ShopDomainRejected } from '../contract/errors.js';
import type { WebhookReceiverResponse } from '../contract/types.js';
import { normalizeShopDomain } from '../security/shopDomain.js';
import { verifyWebhookSignature } from '../security/webhookSignature.js';
import { readRawBody } from './rawBody.js';

/**
 * The ONE gate every signed notice passes through before a receiver runs.
 *
 * Five routes use it — the three mandatory compliance topics and the two
 * application lifecycle notices, the uninstall and the scope change
 * (`WEBHOOK_ROUTES` in `../contract/constants.js`) — and no receiver may be
 * reachable without it. The receivers themselves therefore never see the
 * request: by the time one is called, the bytes have been read, the signature
 * has verified against the application secret, and the store domain has been
 * normalised.
 *
 *
 * ## Why the rejection is EXACTLY 401, and why this file owns it
 *
 * The App Store review hits the three compliance endpoints with a deliberately
 * wrong signature and requires exactly `401 Unauthorized` from each. Not 403,
 * not 422, not 404, not 302, not 500. Any other code fails the review, and the
 * app looks perfectly healthy while it does.
 *
 * The three plausible wrong answers, and why each is wrong here:
 *
 *   - **403 Forbidden** says "I know who you are and you may not do this". That
 *     is a statement about an IDENTIFIED caller's permissions. A notice whose
 *     signature does not verify has no identity at all: nothing was
 *     authenticated, so there is nothing whose permissions could be denied.
 *   - **422 Unprocessable Content** says "I understood the request and the
 *     content is wrong". It is a statement about the BODY, and it implies the
 *     body was read and judged on its merits — which is exactly what must not
 *     happen: the body of an unauthenticated notice is never interpreted here,
 *     only hashed.
 *   - **400 Bad Request** says the request was malformed. It is what this app
 *     answers to an app launch whose signature does not hold
 *     (`STATUS.installEntryRejected`), because there a signature failure really
 *     is a malformed link and there are no credentials to present. A webhook is
 *     the opposite case: the sender HAS a credential — the application secret —
 *     and the correct answer to "you presented no valid credential" is 401.
 *
 * And the code has to be produced HERE, by this app's own code, rather than by
 * a generic authentication layer of a framework or a reverse proxy
 * (`design.md` D5). A rejection code that belongs to somebody else's component
 * is a rejection code that changes when that component is upgraded: a
 * middleware that starts redirecting to a sign-in page, an authentication layer
 * whose default is 403, a proxy that answers 400 to an unauthenticated POST.
 * None of those changes would look like a regression in this repository, none
 * would fail a test written about this app's own routes, and the first sign of
 * any of them would be a suspended App Store review. So the status lives in
 * `STATUS.complianceWebhookRejected`, the guard is the only thing that emits
 * it, and `test/complianceWebhooks.test.ts` asserts the number rather than "an
 * error".
 *
 *
 * ## Why the rejection body is empty, and carries nothing else
 *
 * A rejected notice is an unauthenticated caller. It is told the status and
 * nothing more: no reason, no store domain, no topic, no hint whether the store
 * exists, no header that varies with any of those. Distinguishing "bad
 * signature" from "no signature" from "unknown store" in the response is a map
 * of the checks, drawn for whoever is probing them.
 *
 *
 * ## Order of operations, which is the whole of the guarantee
 *
 * 1. Read the RAW bytes, through `readRawBody` and through nothing else. Any
 *    rejection from it — too large, already decoded, socket error, connection
 *    cut short — becomes `unreadable`, which is a 401. It is NEVER a 500: an
 *    exception escaping to a server error is precisely what the reviewer's
 *    probe would report as "does not answer 401".
 * 2. Verify the signature over those bytes. Anything other than `valid` is a
 *    401, and nothing has been parsed, read, written or deleted at that point.
 * 3. Only now interpret the body, and only far enough to learn WHICH STORE the
 *    notice is about.
 * 4. Only now call the receiver.
 *
 * Nothing in steps 3 and 4 can be reordered before step 2 without turning an
 * unauthenticated POST into an action.
 */

/**
 * What a receiver is handed, and deliberately all of it.
 *
 * Note what is NOT here: the parsed body. Every receiver of this app needs the
 * store and nothing else, and the body of a `customers/data_request` notice
 * contains the buyer's name, email address and order identifiers — the exact
 * material `design.md` D6 says this app never touches. Handing it to a receiver
 * would put it one careless `console.log` away from a durable record, which is
 * both the thing `check:no-buyer-pii` exists to catch and the thing the Level 2
 * dossier promises does not happen. The raw bytes travel instead, unparsed, so
 * a receiver that one day genuinely needs a field has to reach for it on
 * purpose.
 */
export interface WebhookNotice {
	/** Permanent `<store>.myshopify.com` domain, already normalised. */
	readonly shopDomain: string;
	/** Topic as Shopify spelled it, e.g. `shop/redact`. Empty when the header is absent. */
	readonly topic: string;
	/** The bytes the signature was verified over, unparsed. */
	readonly rawBody: Buffer;
}

/** A receiver: it acts on an ALREADY AUTHENTICATED notice and returns its answer. */
export type WebhookHandler = (notice: WebhookNotice) => Promise<WebhookReceiverResponse>;

/**
 * The rejection, frozen so that no caller can adjust it on the way out.
 *
 * `Content-Length: 0` is explicit rather than left to the server: it says the
 * empty body is the whole answer, so no client waits for content that is not
 * coming, and it is the one header a 401 from here carries.
 */
export const WEBHOOK_REJECTED_RESPONSE: WebhookReceiverResponse = Object.freeze({
	status: STATUS.complianceWebhookRejected,
	headers: Object.freeze({ 'Content-Length': '0' }),
	body: '',
});

/**
 * "Received, and there was nothing to say about it": 200 with an empty body.
 *
 * Used by the receivers whose whole job is to have nothing to do — a
 * `customers/redact` notice about an app that holds no buyer data — and by the
 * guard itself for an authentic notice it cannot attribute to a store. Shopify
 * checks the status code of a compliance notice and never its content, so
 * anything in the body would be written for a reader who does not exist.
 */
export const WEBHOOK_ACCEPTED_RESPONSE: WebhookReceiverResponse = Object.freeze({
	status: STATUS.webhookAccepted,
	headers: Object.freeze({ 'Content-Length': '0' }),
	body: '',
});

/**
 * Runs a receiver behind the signature guard.
 *
 * @param request The incoming request. Its body must not have been read by
 *                anything before this call — see `./rawBody.ts`.
 * @param secret  The Shopify application secret, `AppConfig.shopifyClientSecret`.
 *                It is the secret Shopify signs every notice of this app with.
 * @param handler The receiver to run, but only if the notice authenticates.
 *
 * @returns The receiver's answer, or a 401 with an empty body if the notice did
 *          not authenticate. This function never throws for an unauthenticated
 *          notice; it can only propagate what a receiver itself throws, which is
 *          a genuine failure of this app and is answered 500 by the router so
 *          that Shopify retries.
 */
export async function guardComplianceWebhook(
	request: IncomingMessage,
	secret: string,
	handler: WebhookHandler,
): Promise<WebhookReceiverResponse> {
	let rawBody: Buffer;

	try {
		rawBody = await readRawBody(request);
	} catch {
		// Every rejection means the same thing: the material that would have had
		// to be authorised could not be obtained as sent. Which of them it was is
		// not the caller's business, and it must not become a 500.
		return WEBHOOK_REJECTED_RESPONSE;
	}

	const signature = verifyWebhookSignature(rawBody, headerOf(request, SHOPIFY_HEADERS.webhookHmac), secret);

	if (signature.outcome !== 'valid') {
		return WEBHOOK_REJECTED_RESPONSE;
	}

	// Authenticated from here down, and only from here down.
	let shopDomain: string;

	try {
		shopDomain = normalizeShopDomain(claimedShopDomain(request, rawBody));
	} catch (error) {
		if (error instanceof ShopDomainRejected) {
			// 200, and NOT a 4xx, which is the decision worth writing down. Shopify
			// retries a notice that does not answer 2xx, for days, so a permanent
			// failure answered with a 4xx buys nothing and costs an endless retry
			// loop against an endpoint the review watches. And the case cannot arise
			// from outside: the signature has ALREADY verified against the
			// application secret, so the sender is Shopify, and a malformed store
			// domain from Shopify would be a defect on their side. "Received,
			// nothing done" is honest, and it does not invent a store to act on.
			return WEBHOOK_ACCEPTED_RESPONSE;
		}
		throw error;
	}

	return handler({
		shopDomain,
		topic: headerOf(request, SHOPIFY_HEADERS.topic) ?? '',
		rawBody,
	});
}

/** A single header value, or `undefined`. Repeated headers are not a shape Shopify sends. */
function headerOf(request: IncomingMessage, name: string): string | undefined {
	const value = request.headers[name];

	return typeof value === 'string' ? value : undefined;
}

/**
 * The store a notice claims to be about, before normalisation.
 *
 * The BODY wins over the header, and that order is deliberate: `shop_domain` is
 * the field Shopify puts in the compliance payloads themselves, so it is inside
 * the bytes the signature covers, while `X-Shopify-Shop-Domain` is a header and
 * is not signed. Preferring the signed value means the store this app acts on is
 * the store Shopify attested to. The header is the fallback for the notices that
 * carry no `shop_domain` in their body, and it is only ever reached AFTER the
 * signature verified, so it is a header on a request that is already known to
 * come from Shopify.
 *
 * A body that is not JSON, or whose `shop_domain` is not a string, falls back to
 * the header rather than failing: this app's job here is to identify a store,
 * not to validate Shopify's payload schema.
 */
function claimedShopDomain(request: IncomingMessage, rawBody: Buffer): string | undefined {
	const fromBody = shopDomainField(rawBody);

	return fromBody ?? headerOf(request, SHOPIFY_HEADERS.shopDomain);
}

/** `shop_domain` out of an authenticated JSON body, or `undefined` if it is not there. */
function shopDomainField(rawBody: Buffer): string | undefined {
	let payload: unknown;

	try {
		payload = JSON.parse(rawBody.toString('utf8'));
	} catch {
		return undefined;
	}

	if (typeof payload !== 'object' || payload === null) {
		return undefined;
	}

	const value = (payload as Record<string, unknown>)['shop_domain'];

	return typeof value === 'string' ? value : undefined;
}
