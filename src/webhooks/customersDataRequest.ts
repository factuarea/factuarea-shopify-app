import { STATUS } from '../contract/constants.js';
import type { WebhookReceiverResponse } from '../contract/types.js';
import type { WebhookHandler } from './complianceGuard.js';

/**
 * `customers/data_request` — what personal data this app holds about a buyer.
 *
 * Shopify sends this notice when a buyer exercises a right of access against a
 * merchant, and it is one of the three receivers the App Store review probes
 * with a wrong signature expecting exactly 401. That half is not here: it is in
 * `./complianceGuard.ts`, which runs before this file does. By the time this
 * function is called the notice is authentic.
 *
 *
 * ## The answer, and why it is a short one
 *
 * This app stores four fields per STORE — the domain, an encrypted access
 * token and two timestamps (`STORE_SESSION_FIELDS` in `../contract/types.js`) —
 * and not one field about any buyer. No name, no email address, no postal
 * address, no phone number, no tax identifier, no order history. So the honest
 * answer to "what do you hold about this buyer" is "nothing", and this receiver
 * SAYS it rather than answering 200 with an empty body and letting the merchant
 * guess (`spec.md`: the answer declares what data of that buyer it has).
 *
 * That claim is not a promise made in prose. It is held up by three things that
 * fail loudly if it stops being true:
 *
 *   - the session record is a closed list of four fields, asserted by the
 *     compiler in `../contract/types.js`;
 *   - `scripts/check-no-buyer-pii.mjs` fails the build if a buyer field appears
 *     in anything this app persists or logs, and if the list ever holds a fifth
 *     field;
 *   - `docs/PROTECTED-CUSTOMER-DATA.md` §1 is the Level 2 submission built on
 *     the same fact, so the three move together or not at all.
 *
 *
 * ## Why the buyer's data in the incoming notice is never read
 *
 * The notice itself carries the buyer's name, email address and the identifiers
 * of the orders in question. This receiver reads NONE of it — the guard hands
 * over the raw bytes and the store domain, and this function looks at neither.
 * Copying any of it into the response, into a log line or into a record would
 * make this app start holding exactly the data it is answering that it does not
 * hold, in the one request whose purpose is to ask about that data. So the
 * response below is a constant: there is no field of the notice it could echo.
 *
 *
 * ## Where the merchant's buyer data actually is
 *
 * With Factuarea, which issues the invoices, holds the billing data the law
 * requires an invoice to carry and answers data requests about it under its own
 * policy. That is why the response names a controller instead of stopping at
 * "nothing here": a buyer told only "this application has nothing" learns
 * nothing about where their invoice data lives, and the merchant is the one who
 * has to answer them.
 */

/**
 * The whole answer, computed once because none of it depends on the notice.
 *
 * Not derived from the request in any way: see the paragraph above. `data_stored`
 * is an empty list rather than an absent key, because an absent key reads as "we
 * did not answer this" and an empty list reads as "we answered, and it is none".
 *
 * The only address here is `info@factuarea.com`, which is the mailbox this
 * repository already declares in `package.json` and the one measured to exist.
 * The privacy contact of record — and the full policy a buyer is entitled to —
 * lives in `docs/PRIVACY-POLICY.md`, which the App Store listing links; it is
 * deliberately not restated here, because a contact address copied into code
 * outlives the day somebody changes it in the policy.
 */
export const CUSTOMER_DATA_REQUEST_ANSWER = Object.freeze({
	data_stored: [] as readonly string[],
	controller: 'Factuarea',
	message:
		'This application stores no personal data about buyers. It keeps four fields per store — the store ' +
		'domain, an encrypted Shopify access token and the install and last-access timestamps — and no buyer ' +
		'name, email address, postal address, phone number or tax identifier, in no database, file or log. ' +
		'Billing data derived from this store’s orders is held by Factuarea, the invoicing service this app ' +
		'connects the store to; address a request about it to the merchant, who is its controller, or write to ' +
		'info@factuarea.com.',
});

/** The response, serialised once. */
const BODY = JSON.stringify(CUSTOMER_DATA_REQUEST_ANSWER);

const RESPONSE: WebhookReceiverResponse = Object.freeze({
	status: STATUS.webhookAccepted,
	headers: Object.freeze({
		'Content-Type': 'application/json; charset=utf-8',
		'Content-Length': String(Buffer.byteLength(BODY, 'utf8')),
	}),
	body: BODY,
});

/**
 * Answers an authenticated `customers/data_request` notice.
 *
 * Idempotent by construction: it holds no state, reads no state and writes no
 * state, so the same notice delivered twice — which Shopify does whenever it is
 * unsure the first delivery landed — produces the same 200 and the same body
 * both times.
 */
export const handleCustomersDataRequest: WebhookHandler = () => Promise.resolve(RESPONSE);
