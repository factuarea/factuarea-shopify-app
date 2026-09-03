import type { StoreSession } from '../contract/types.js';
import type { SessionStore } from './sessionStore.js';

/**
 * How long this app keeps a store session, written down.
 *
 * "Declare a retention period and delete what exceeds it" is one of the seven
 * points the Shopify Protected Customer Data (Level 2) review asks the app to
 * demonstrate, and it is the one that is worthless as prose: a document that says
 * "we keep sessions as long as necessary" answers nothing, cannot be checked by
 * anyone, and cannot be shown to have been honoured. So the period is a constant
 * here, the deletion runs against that constant, and `docs/DATA-RETENTION.md`
 * cites this file rather than restating a number that would then drift.
 *
 * There is exactly one thing to retain. The session record has four fields
 * (`STORE_SESSION_FIELDS`), no buyer data of any kind, and the only field with
 * any value to an attacker is the encrypted access token — which is precisely
 * what expiring the record destroys.
 */

/**
 * Days a session survives without being used, after which it is deleted.
 *
 * WHY 180 AND NOT A ROUND YEAR. The clock is `lastAccessedAt`, and that instant
 * moves when the merchant opens the embedded settings screen — not when an
 * invoice is issued. Invoicing runs on the BACKEND's own credential, obtained
 * through its own authorisation leg (`design.md` D1), so a store can be trading
 * happily for months without this app's session being touched once. The period
 * therefore has to comfortably exceed the gap between two visits to a settings
 * screen nobody needs to visit, and six months does.
 *
 * WHY EXPIRING EARLY IS CHEAP, WHICH IS WHY THE PERIOD CAN BE SHORT. Deleting a
 * session that a still-installed store would have used costs exactly one extra
 * redirect: the install entry point finds no session and authorises again
 * (`design.md` D10, first path), and because the app is still installed with the
 * same scopes, Shopify does not show the merchant a consent screen. No invoice
 * is affected, nothing the merchant has to act on happens, and the record is
 * rewritten. That asymmetry — an access token kept too long is a real risk, an
 * access token deleted too soon is a redirect — is the whole argument for
 * choosing the shorter of two defensible periods.
 *
 * WHY IT IS NOT CONFIGURABLE. A retention period an operator can raise from the
 * environment is a retention period the dossier cannot promise. If it ever has to
 * change, it changes here, in the same commit as `docs/DATA-RETENTION.md`.
 */
export const SESSION_RETENTION_DAYS = 180;

/** Milliseconds in a day. Named so the arithmetic below reads as what it is. */
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * The instant before which a session counts as expired.
 *
 * A session whose `lastAccessedAt` is at or before this instant has gone
 * `SESSION_RETENTION_DAYS` without use and must not survive the next purge.
 *
 * @param now The reference instant, injected rather than read from the clock so the behaviour is testable without waiting six months.
 */
export function cutoffFor(now: Date): Date {
	return new Date(now.getTime() - SESSION_RETENTION_DAYS * MILLISECONDS_PER_DAY);
}

/**
 * Whether a session has gone unused for longer than the declared period.
 *
 * A `lastAccessedAt` THAT CANNOT BE READ COUNTS AS EXPIRED, and that is a
 * decision rather than an accident. Retention is a promise to delete, so any
 * record whose age cannot be established must not be able to outlive the promise
 * by being unreadable — otherwise "corrupt the timestamp" is a way to keep an
 * encrypted access token forever, and nothing would ever report it. The cost of
 * being wrong in this direction is the one redirect described above; the cost of
 * being wrong in the other direction is a credential that is never deleted.
 *
 * @param session Any record carrying the last-access instant; the whole session is not needed and is not asked for.
 * @param now     The reference instant.
 */
export function isExpired(session: Pick<StoreSession, 'lastAccessedAt'>, now: Date): boolean {
	const lastAccessed = Date.parse(session.lastAccessedAt);

	if (Number.isNaN(lastAccessed)) {
		return true;
	}

	return lastAccessed <= cutoffFor(now).getTime();
}

/**
 * Deletes every session that has exceeded the declared retention period.
 *
 * This is the named operation the scheduler in `src/index.ts` points at, and it
 * is the one an operator runs by hand to demonstrate the retention answer of the
 * dossier. The deletion ITSELF lives on the store — `SessionStore.purgeExpired`,
 * whose signature phase 1 froze in `../contract/constants.ts` — because only the
 * store knows how the records are laid out; what lives here is the PERIOD, the
 * predicate and the name, so that "how long" and "when it is enforced" are read
 * in the same file.
 *
 * @param store The session store to sweep.
 * @param now   The reference instant. Defaults to the current one; injected in tests.
 *
 * @returns How many sessions were deleted.
 */
export async function purgeExpiredSessions(store: SessionStore, now: Date = new Date()): Promise<number> {
	return store.purgeExpired(now);
}
