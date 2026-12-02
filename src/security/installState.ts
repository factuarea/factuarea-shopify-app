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
 * Expired entries are swept lazily on every mint rather than by a timer: the
 * moment there is something new to clean up is the moment something new was
 * added. A background timer would keep the process awake to tidy a map that is
 * empty most of the time.
 *
 *
 * ## THE NUMBER OF LIVE STATES IS CAPPED, and this is what the cap costs
 *
 * Until recently, minting a state required a valid browser-request signature from
 * Shopify: the map could only be grown by traffic Shopify itself had launched.
 * `design.md` D11, correction D-E127.7, changed that. The re-authorisation link
 * is clicked by the MERCHANT, so it carries no signature, and the install entry
 * point answers an unsigned arrival by normalising the domain and redirecting to
 * the permission screen with a freshly minted state
 * (`src/oauth/installEntry.ts`). `GET /auth?shop=<store>` now mints, and anyone
 * can send it.
 *
 * That opens nothing else. The return leg still demands a valid signature and
 * still spends the state (`src/oauth/callback.ts`), and the unsigned path answers
 * an installed store and a store nobody has heard of identically, so it is not an
 * oracle either. What it opens is a MEMORY cost: a flood of unsigned arrivals
 * would grow this map for ten minutes, and a sweep that removes only what has
 * EXPIRED removes nothing at all while the flood is still inside that window.
 *
 * So the map is bounded, by {@link INSTALL_STATE_MAX_PENDING}. On every mint:
 * sweep what has expired and, if the map is still full, drop the OLDEST entries
 * until there is room.
 *
 * THE COST IS REAL AND IS WRITTEN HERE RATHER THAN DISCOVERED. Under a flood, a
 * LEGITIMATE state can be dropped before its ten minutes are up. That merchant's
 * return is then refused and they have to open the app again — which is the same
 * failure this module already produces for a state that expired or for a process
 * that restarted mid-install. It fails CLOSED: a refused install, never a
 * credential stored without a check. And the refusal is deliberately the SAME one
 * an unknown value gets, because a distinguishable message would confirm to
 * whoever caused the flood that it had worked.
 *
 * REFUSING TO MINT once the cap is reached was the alternative, and it is still
 * the worse one — but the margin is smaller than an earlier version of this
 * paragraph claimed, and the measurement is worth writing down rather than
 * rediscovering under load.
 *
 * WHAT IS NOT TRUE is that evicting "degrades the service for one install at a
 * time". At the cap, every single mint evicts exactly one entry — the oldest — so
 * a legitimate state survives for {@link INSTALL_STATE_MAX_PENDING} divided by the
 * sustained mint rate. Ten thousand entries at ~167 arrivals per second, which is
 * 10 000 inside one minute, leaves a legitimate state alive for about SIXTY
 * SECONDS: far less than the ten minutes a merchant is given to read a permission
 * screen and decide. So a SUSTAINED flood at that rate does not cost one install,
 * it costs EVERY install and every re-authorisation for as long as it lasts,
 * because no state survives long enough to be returned with. The merchant sees a
 * refused install and has to open the app again, which is the same failure an
 * expired state produces, and it is a CLOSED one: no credential is stored without
 * a check.
 *
 * WHAT IS TRUE, and what still decides it, is the THRESHOLD. Refusing to mint
 * denies everybody the moment the map is full, whatever the rate and however
 * briefly. Evicting denies nobody until the sustained rate exceeds
 * {@link INSTALL_STATE_MAX_PENDING} divided by the length of a consent screen —
 * about seventeen mints per second here — and below that line it is free. The
 * difference is where the cliff is, not whether there is one.
 *
 * THE REAL MITIGATION IS NOT IN THIS FILE, and pretending otherwise is how a
 * memory bound gets mistaken for a defence. A cap bounds what one process HOLDS;
 * it does not slow anybody down, and the request that causes the flood is still
 * served. What stops a flood is a rate limit at the edge in front of this
 * deployment, and that is not in this repository.
 *
 * The OLDEST is also, IN PRACTICE, the entry closest to expiring: every state
 * carries the same lifetime, so states minted in order expire in order. That is a
 * property of the normal case and NOT a guarantee, because the clock is a
 * parameter ({@link Clock}) and because `Date.now()` can move backwards across a
 * step adjustment — so a later insertion can carry an earlier expiry. Nothing here
 * relies on it: {@link purgeExpired} walks the WHOLE map and compares each entry's
 * own expiry, and the eviction only needs "some live entry" rather than "the one
 * that would have expired first". Cutting that walk short at the first entry that
 * has not expired would be an optimisation bought against a guarantee this module
 * does not have, and the entries it would then leak are the ones nothing else ever
 * looks at again.
 *
 * What this is NOT is a rate limit. It bounds what one process HOLDS; it does not
 * slow anybody down, and the request that causes the flood is still served. A
 * limit on the requests themselves belongs at the edge in front of this
 * deployment, and it is not in this repository.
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

/**
 * How many pending states are held at once.
 *
 * Ten thousand, and the number is a MEMORY BOUND rather than a traffic estimate.
 * One entry is a 43-character key, a shop domain and a timestamp, which with the
 * map's own per-entry overhead is on the order of 300 bytes — so the map at its
 * cap is about 3 MB, a figure this process does not notice and that no volume of
 * unsigned traffic can push past. Before the cap the same traffic had no bound at
 * all.
 *
 * It is set high enough that nothing real ever reaches it: ten thousand consent
 * screens open at the same moment, inside one ten-minute window, is orders of
 * magnitude above this app's entire installed base. A legitimate state is
 * therefore only ever evicted by a flood of ten thousand unsigned arrivals landing
 * inside one merchant's consent window. Lowering it makes that flood cheaper;
 * raising it buys resilience against a flood that is already implausible, and
 * every mint pays for it by sweeping a larger map.
 *
 * Exported because a cap nobody can read is a cap nobody can reason about, and
 * because `test/installState.test.ts` asserts the policy against it rather than
 * against a number copied out of here.
 */
export const INSTALL_STATE_MAX_PENDING = 10_000;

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
 * Called on each mint, and it is what keeps an abandoned consent screen from
 * leaving a live entry behind for the rest of the process's life. Its cost is one
 * pass over the map, which {@link INSTALL_STATE_MAX_PENDING} is what bounds: the
 * sweep used to be cheap because installs are rare, and it is now cheap because
 * there is a ceiling on how much there can be to sweep.
 */
function purgeExpired(now: number): void {
	for (const [value, pending] of pendingInstalls) {
		if (pending.expiresAt <= now) {
			pendingInstalls.delete(value);
		}
	}
}

/**
 * Drop the OLDEST states until one more will fit.
 *
 * Runs after {@link purgeExpired}, so it only ever reaches entries that are still
 * alive — which is the whole reason the order of the two is fixed: sweeping first
 * means the normal case never evicts anything, and the eviction is what happens
 * only when a cap-full map of LIVE states is asked for one more.
 *
 * The map preserves insertion order, so its first key is its oldest entry and —
 * in the normal case, every state carrying the same lifetime — also the one
 * closest to expiring. That last part is a tendency and not a guarantee: the clock
 * is injected and can move backwards, so insertion order is not strictly expiry
 * order. It does not need to be. What this function needs is only that it drops
 * SOME live entry to make room, and the oldest is the one with the least remaining
 * value on any ordering worth having.
 *
 * Deleting through the key iterator is safe: a `Map` iterator tolerates deletion
 * of entries it has already yielded, and the loop stops the moment there is room.
 */
function evictOldestUntilThereIsRoom(): void {
	for (const oldest of pendingInstalls.keys()) {
		if (pendingInstalls.size < INSTALL_STATE_MAX_PENDING) {
			return;
		}

		pendingInstalls.delete(oldest);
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
 * Minting NEVER fails for want of room: what has expired is swept and, if the map
 * is still at {@link INSTALL_STATE_MAX_PENDING}, the oldest live entries are
 * dropped until this one fits. The reasoning, and what that costs the merchant
 * whose state is dropped, is in the header of this file.
 *
 * @returns The state value to put in the authorisation URL.
 */
export function issueInstallState(shop: string, now: Clock = Date.now): string {
	const issuedAt = now();

	purgeExpired(issuedAt);
	evictOldestUntilThereIsRoom();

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
