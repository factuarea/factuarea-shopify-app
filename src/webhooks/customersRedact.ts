import type { WebhookHandler } from './complianceGuard.js';
import { WEBHOOK_ACCEPTED_RESPONSE } from './complianceGuard.js';

/**
 * `customers/redact` — erase what this app holds about a buyer.
 *
 * Shopify sends this notice when a buyer asks a merchant to delete their data,
 * and it is one of the three receivers the App Store review probes with a wrong
 * signature expecting exactly 401. That half is in `./complianceGuard.ts`, which
 * runs before this file does; by the time this function is called the notice is
 * authentic.
 *
 *
 * ## THERE IS NOTHING TO DELETE, AND THAT IS THE POINT
 *
 * This app persists four fields per STORE — the domain, an encrypted access
 * token and two timestamps (`STORE_SESSION_FIELDS` in `../contract/types.js`) —
 * and nothing whatsoever about any buyer: no name, no email address, no postal
 * address, no phone number, no tax identifier, no order, in no database, no
 * file and no log. So this receiver deletes what it holds about the buyer, and
 * what it holds about the buyer is the empty set. It is not a stub, and it is
 * not an unimplemented case: it is the complete implementation of a deletion
 * over a set that has no members, which is why it takes no store, opens no file
 * and touches no state.
 *
 * The claim is held up by things that fail loudly rather than by this comment:
 * `../contract/types.js` closes the record at four fields in the compiler,
 * `scripts/check-no-buyer-pii.mjs` fails the build if a buyer field appears in
 * anything this app persists or logs, and `docs/PROTECTED-CUSTOMER-DATA.md` §1
 * is the Level 2 submission built on the same fact.
 *
 *
 * ## THE DAY THERE IS SOMETHING TO DELETE, IT IS DELETED HERE
 *
 * This paragraph is the whole reason this file exists as its own module instead
 * of being folded into a shared "acknowledge" handler. If a future change ever
 * makes this app store a single field about a buyer, three things move
 * together and none of them is optional:
 *
 *   1. the closed list in `../contract/types.js` grows, which is a deliberate
 *      edit and not an accident, because the compiler and `check:no-buyer-pii`
 *      both refuse it otherwise;
 *   2. `./customersDataRequest.ts` stops answering "nothing" and starts
 *      reporting what is held — the answer there and the deletion here are the
 *      two halves of one promise;
 *   3. THIS FUNCTION deletes it, keyed by whatever identifies that buyer, and
 *      the guard starts handing this receiver the field of the notice it needs
 *      to find them.
 *
 * Written here, next to the code, rather than in a document: whoever adds that
 * field will be reading this file, because it is the file that has to change.
 *
 *
 * ## Why the notice is not read
 *
 * The notice carries the buyer's name, email address and order identifiers.
 * This receiver reads none of it, and the guard does not even hand it over
 * parsed (`./complianceGuard.ts`, `WebhookNotice`). Logging "redacting buyer
 * X" would write the very data this app answers that it does not hold, in the
 * request whose purpose is to erase it.
 */

/**
 * Answers an authenticated `customers/redact` notice.
 *
 * Idempotent, and trivially so: it holds no state, reads none and writes none,
 * so the same notice delivered twice — which Shopify does whenever it is unsure
 * the first delivery landed — answers 200 both times and cannot fail for not
 * finding anything to delete.
 */
export const handleCustomersRedact: WebhookHandler = () => Promise.resolve(WEBHOOK_ACCEPTED_RESPONSE);
