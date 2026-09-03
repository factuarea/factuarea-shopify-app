import { randomBytes } from 'node:crypto';

import { InstallStateRejected } from '../contract/errors.js';

/**
 * The single-use value that ties an authorisation return to the authorisation
 * this app actually started, and to the store it started it for.
 *
 * The install leg is two HTTP requests with the merchant's browser and Shopify's
 * permission screen in between, and the second request arrives at a public URL
 * that anyone can call with any query string they like. Without this, a return
 * assembled by a third party — a `code` and a `shop` typed into an address bar —
 * would be indistinguishable from a real one, and completing it would store a
 * credential for a store that never authorised anything. The state is what makes
 * the second request provably the continuation of the first.
 *
 * Three properties, and each answers a different attack:
 *
 *   - UNPREDICTABLE. 32 bytes from the platform CSPRNG, so the value cannot be
 *     guessed, enumerated or derived from a previous one.
 *   - SINGLE USE. Consuming deletes. A return replayed a second time — from a
 *     browser's back button, from a proxy log, from someone who watched the
 *     first — finds nothing and is rejected.
 *   - BOUND TO ONE STORE. A state minted for store A does not complete an
 *     authorisation for store B, so a merchant cannot be walked into attaching
 *     someone else's store by swapping the `shop` parameter on the way back.
 *
 *
 * ## Why the value is compared as a Map key, and not in constant time
 *
 * The signature modules in this package compare in constant time and this one
 * does not, which is a deliberate difference rather than an omission.
 *
 * A timing comparison protects a value an attacker is trying to FORGE against a
 * long-lived secret: an HMAC digest is derived from the application secret, an
 * attacker can submit unlimited guesses, and a byte-at-a-time comparison leaks
 * which prefix was right, so the search collapses from exponential to linear.
 * None of that applies here. This value is not derived from any secret — it is
 * 256 bits of raw entropy this app minted itself — so a leaked prefix reveals
 * nothing about how to produce the rest, and there is no key to recover. The
 * search space is 2^256, the entry is deleted the first time it is touched, and
 * it expires within minutes regardless. A hash-table lookup is the right tool,
 * and pretending otherwise would suggest the two situations are the same.
 *
 *
 * ## Where the states live, and the limit that follows
 *
 * A process-local `Map`. It is the right store for what this holds: a value that
 * lives for the length of one consent screen, is used once and is then garbage.
 * Persisting it would mean encrypting it, backing it up and deleting it, all for
 * data whose entire purpose is to stop existing.
 *
 * KNOWN LIMIT, written here rather than discovered in production: it is correct
 * for ONE running process, which is what this repository deploys (`design.md`
 * D12 — one container image; §21 wires one server). Behind a load balancer with
 * more than one replica, an authorisation started on replica A and returned to
 * replica B would find no state and be rejected. That fails CLOSED — a refused
 * install the merchant retries by reopening the app, never a credential stored
 * without a check — but it is a real failure, and the moment a second replica is
 * added this Map moves to shared storage. The session store has the same
 * property for the same reason, and the two move together.
 *
 * Expired entries are swept lazily on every issue rather than by a timer: the
 * map only grows when someone starts an authorisation, so the moment there is
 * something new to clean up is the moment something new was added. A background
 * timer would keep the process awake to tidy a map that is empty most of the
 * time.
 */

/**
 * How long a minted state stays usable.
 *
 * Ten minutes is the length of a consent screen: the merchant reads the
 * permissions, decides, and clicks. It is generous for that and short enough
 * that a value captured from a browser history or a proxy log is almost always
 * already dead. Raising it does not make any legitimate install work that does
 * not work now — it only widens the window in which a stolen return is still
 * good.
 */
export const INSTALL_STATE_TTL_MS = 10 * 60 * 1000;

/** Bytes of entropy per state. 256 bits, from the platform CSPRNG. */
const STATE_ENTROPY_BYTES = 32;

interface PendingInstall {
	/** Normalised shop domain this state was minted for. */
	readonly shop: string;
	/** Epoch milliseconds after which the state is no longer usable. */
	readonly expiresAt: number;
}

/**
 * Reads the current time.
 *
 * It is a parameter with a default rather than a direct `Date.now()` call so the
 * expiry can be tested without sleeping for ten minutes. Both exported functions
 * take it in the same position — last, optional — and every production caller
 * omits it, which keeps the frozen two-argument signatures in
 * `src/contract/constants.ts` exactly as written.
 */
export type Clock = () => number;

const pendingInstalls = new Map<string, PendingInstall>();

/**
 * Drop every state whose lifetime has run out.
 *
 * Called on each issue. Cheap, because the map holds one entry per install in
 * flight and installs are rare, and it is what keeps an abandoned consent screen
 * from leaving a live entry behind for the rest of the process's life.
 */
function purgeExpired(now: number): void {
	for (const [value, pending] of pendingInstalls) {
		if (pending.expiresAt <= now) {
			pendingInstalls.delete(value);
		}
	}
}

/**
 * Mint a single-use state for an authorisation of `shop`.
 *
 * `shop` must already be the normalised permanent domain — the value
 * `normalizeShopDomain()` returns. The comparison on the way back is exact string
 * equality, so an un-normalised value here would produce a mismatch on a return
 * that is otherwise legitimate. This module does not normalise it itself on
 * purpose: `src/security/shopDomain.ts` owns that rule and owning it in one place
 * is what keeps the two sides of the rule from drifting. A mistake here fails
 * closed, which is the acceptable direction.
 *
 * @returns The state value to put in the authorisation URL.
 */
export function issueInstallState(shop: string, now: Clock = Date.now): string {
	const issuedAt = now();

	purgeExpired(issuedAt);

	const value = randomBytes(STATE_ENTROPY_BYTES).toString('base64url');

	pendingInstalls.set(value, {
		shop,
		expiresAt: issuedAt + INSTALL_STATE_TTL_MS,
	});

	return value;
}

/**
 * Spend the state carried by an authorisation return, or refuse it.
 *
 * Returns nothing on success: the only thing the caller learns is that the return
 * is the continuation of an authorisation this app started for this store, which
 * is all it needs before exchanging the code.
 *
 * THE ENTRY IS DELETED BEFORE THE STORE IS CHECKED, and the order matters. A
 * return whose shop does not match is a return that reached this app with a state
 * it should not have had, so the state is burnt on the spot: leaving it alive
 * would let the same value be retried until the right shop was found, turning one
 * mismatched attempt into unlimited attempts. One presentation of a state, one
 * outcome, whatever that outcome is.
 *
 * @throws {InstallStateRejected} `unknownOrAlreadyUsed()` when the value is not
 *   held — never minted, already spent, or expired — and `shopMismatch()` when it
 *   was minted for a different store.
 */
export function consumeInstallState(value: string, shop: string, now: Clock = Date.now): void {
	const pending = pendingInstalls.get(value);

	pendingInstalls.delete(value);

	if (pending === undefined || pending.expiresAt <= now()) {
		throw InstallStateRejected.unknownOrAlreadyUsed(shop);
	}

	if (pending.shop !== shop) {
		throw InstallStateRejected.shopMismatch(shop);
	}
}
