import assert from 'node:assert/strict';
import { test } from 'node:test';

import { InstallStateRejected } from '../src/contract/errors.js';
import {
	INSTALL_STATE_MAX_PENDING,
	INSTALL_STATE_TTL_MS,
	consumeInstallState,
	issueInstallState,
} from '../src/security/installState.js';

const SHOP = 'mystore.myshopify.com';
const OTHER_SHOP = 'other-merchant.myshopify.com';

/** A clock the test drives, so expiry is exercised without sleeping for it. */
function frozenClockAt(instant: number): { now: () => number; advance: (ms: number) => void } {
	let current = instant;

	return {
		now: () => current,
		advance: (ms: number) => {
			current += ms;
		},
	};
}

/**
 * An instant later than any lifetime this file mints inside, used only to sweep.
 *
 * See {@link emptyPendingStates}.
 */
const FAR_FUTURE_MS = 2_000_000_000_000;

/**
 * Leave the module holding no pending state at all.
 *
 * The map is a module-level singleton shared by every test in this file, so a
 * ceiling test that started on whatever the previous test happened to leave
 * behind would be measuring this file's order rather than the policy. There is
 * no reset hatch in the module and this file does not ask for one: minting with
 * a clock past every live entry's lifetime makes the module's own lazy purge
 * drop all of them, and spending the sweeper's own state leaves nothing behind.
 * It uses the exported API and the production path, which is the point — a
 * back door opened for a test is a back door.
 */
function emptyPendingStates(): void {
	const distantFuture = (): number => FAR_FUTURE_MS;
	const sweeper = issueInstallState(SHOP, distantFuture);

	consumeInstallState(sweeper, SHOP, distantFuture);
}

/** Run a presentation that must be refused, and hand back the refusal. */
function captureRejection(present: () => void): InstallStateRejected {
	try {
		present();
	} catch (thrown) {
		assert.ok(thrown instanceof InstallStateRejected, 'this module refuses with its own typed error');

		return thrown;
	}

	return assert.fail('expected the presentation to be refused');
}

test('a state issued for a store is spent exactly once', () => {
	const clock = frozenClockAt(1_800_000_000_000);
	const state = issueInstallState(SHOP, clock.now);

	// First presentation: accepted, and it returns nothing — the only thing the
	// caller learns is that the return is the continuation of this app's own
	// authorisation for this store.
	assert.equal(consumeInstallState(state, SHOP, clock.now), undefined);

	// Second presentation of the same value: a replay, and it finds nothing.
	assert.throws(
		() => consumeInstallState(state, SHOP, clock.now),
		(error: unknown) => {
			assert.ok(error instanceof InstallStateRejected);
			assert.equal(error.code, 'install_state_rejected');
			assert.match(error.message, /already spent/);

			return true;
		},
	);
});

test('a state this app never issued is rejected', () => {
	const clock = frozenClockAt(1_800_000_000_000);

	assert.throws(
		() => consumeInstallState('a-value-nobody-minted', SHOP, clock.now),
		InstallStateRejected,
	);
});

test('a state issued for another store does not complete this one', () => {
	const clock = frozenClockAt(1_800_000_000_000);
	const state = issueInstallState(OTHER_SHOP, clock.now);

	assert.throws(
		() => consumeInstallState(state, SHOP, clock.now),
		(error: unknown) => {
			assert.ok(error instanceof InstallStateRejected);
			assert.equal(error.code, 'install_state_rejected');
			assert.match(error.message, /issued for a different store/);
			assert.ok(error.message.includes(SHOP), 'the operator cannot tell which store this was about');

			return true;
		},
	);
});

test('a mismatched presentation BURNS the state, so it cannot be retried against another store', () => {
	// This is what deleting before checking the store buys. If the entry survived
	// a mismatch, the same captured value could be replayed store by store until
	// one matched, turning a single wrong attempt into unlimited attempts.
	const clock = frozenClockAt(1_800_000_000_000);
	const state = issueInstallState(SHOP, clock.now);

	assert.throws(() => consumeInstallState(state, OTHER_SHOP, clock.now), InstallStateRejected);

	assert.throws(
		() => consumeInstallState(state, SHOP, clock.now),
		(error: unknown) => {
			assert.ok(error instanceof InstallStateRejected);
			assert.match(error.message, /already spent/, 'the state survived a mismatched presentation');

			return true;
		},
	);
});

test('a state is usable up to the last millisecond of its lifetime and not after', () => {
	const usable = frozenClockAt(1_800_000_000_000);
	const stillGood = issueInstallState(SHOP, usable.now);

	usable.advance(INSTALL_STATE_TTL_MS - 1);
	assert.equal(consumeInstallState(stillGood, SHOP, usable.now), undefined);

	const expired = frozenClockAt(1_800_000_000_000);
	const tooLate = issueInstallState(SHOP, expired.now);

	expired.advance(INSTALL_STATE_TTL_MS);
	assert.throws(
		() => consumeInstallState(tooLate, SHOP, expired.now),
		(error: unknown) => {
			assert.ok(error instanceof InstallStateRejected);
			assert.match(error.message, /does not recognise or has already spent/);

			return true;
		},
	);
});

test('an expired state is swept, not merely refused', () => {
	// Lazy purge on issue: an abandoned consent screen must not leave a live entry
	// behind for the rest of the process's life.
	const clock = frozenClockAt(1_800_000_000_000);
	const abandoned = issueInstallState(SHOP, clock.now);

	clock.advance(INSTALL_STATE_TTL_MS + 1);
	issueInstallState(SHOP, clock.now);

	// Rewinding the clock proves the entry is gone rather than just out of date:
	// were it still held, this presentation would now be inside its lifetime.
	const rewound = frozenClockAt(1_800_000_000_000);
	assert.throws(() => consumeInstallState(abandoned, SHOP, rewound.now), InstallStateRejected);
});

test('the declared lifetime is short — the length of a consent screen, not of a session', () => {
	assert.equal(INSTALL_STATE_TTL_MS, 10 * 60 * 1000);
});

test('every state is unpredictable, url-safe and distinct', () => {
	const clock = frozenClockAt(1_800_000_000_000);
	const values = new Set<string>();

	for (let index = 0; index < 200; index += 1) {
		const state = issueInstallState(SHOP, clock.now);

		// base64url of 32 bytes: 43 characters, no padding, safe in a query string
		// without escaping — which matters because the value travels in the
		// authorisation URL and comes back in one.
		assert.equal(state.length, 43);
		assert.match(state, /^[A-Za-z0-9_-]{43}$/);

		values.add(state);
	}

	assert.equal(values.size, 200, 'two states collided, so they are not unpredictable');

	for (const state of values) {
		consumeInstallState(state, SHOP, clock.now);
	}
});

test('the default clock is the real one, so production callers pass two arguments and nothing else', () => {
	// The frozen signatures in src/contract/constants.ts are issueInstallState(shop)
	// and consumeInstallState(value, shop). The clock is an optional extra that only
	// this file supplies; if the default ever stopped being the real clock, every
	// production call would silently use a frozen time.
	const state = issueInstallState(SHOP);

	assert.equal(consumeInstallState(state, SHOP), undefined);
});

test('the number of live states is capped, and the module names the cap', () => {
	// The ceiling exists because the install entry point now accepts an UNSIGNED
	// arrival (design.md D11, correction D-E127.7): minting no longer costs a valid
	// signature, so the pending map can be grown by traffic nobody authenticated.
	// A cap nobody can read is a cap nobody can reason about, so it is exported and
	// asserted here rather than hidden in the mint.
	assert.equal(INSTALL_STATE_MAX_PENDING, 10_000);
	assert.ok(Number.isInteger(INSTALL_STATE_MAX_PENDING) && INSTALL_STATE_MAX_PENDING > 0);
});

test('below the cap nothing changes: the oldest state of an almost-full map is still redeemable', () => {
	emptyPendingStates();

	const clock = frozenClockAt(1_800_000_000_000);
	const first = issueInstallState(SHOP, clock.now);

	// One entry short of the cap, so the policy has nothing to do and the normal
	// case is proven to be untouched by it.
	for (let index = 0; index < INSTALL_STATE_MAX_PENDING - 2; index += 1) {
		issueInstallState(OTHER_SHOP, clock.now);
	}

	assert.equal(consumeInstallState(first, SHOP, clock.now), undefined);
});

test('at the cap the OLDEST state is evicted, and the one just minted is redeemable', () => {
	emptyPendingStates();

	const clock = frozenClockAt(1_800_000_000_000);
	const minted: string[] = [];

	for (let index = 0; index < INSTALL_STATE_MAX_PENDING; index += 1) {
		minted.push(issueInstallState(SHOP, clock.now));
	}

	// The map is exactly full and nothing in it has expired, so this mint can only
	// fit by evicting — and insertion order is the order it evicts in.
	const newest = issueInstallState(OTHER_SHOP, clock.now);

	assert.throws(
		() => consumeInstallState(minted[0] as string, SHOP, clock.now),
		InstallStateRejected,
		'the oldest state kept its place, so the cap is not bounding anything',
	);

	// Exactly one went. The second oldest is untouched, and the newcomer — the
	// whole point of making room — is usable for the store it was minted for.
	assert.equal(consumeInstallState(minted[1] as string, SHOP, clock.now), undefined);
	assert.equal(consumeInstallState(newest, OTHER_SHOP, clock.now), undefined);
});

test('expired states are swept in full before the cap evicts anything live', () => {
	emptyPendingStates();

	const clock = frozenClockAt(1_800_000_000_000);
	const abandoned: string[] = [];

	// A cap-full map of consent screens nobody finished.
	for (let index = 0; index < INSTALL_STATE_MAX_PENDING; index += 1) {
		abandoned.push(issueInstallState(SHOP, clock.now));
	}

	clock.advance(INSTALL_STATE_TTL_MS + 1);

	// ONE mint after all of them died. It sweeps the whole dead batch rather than
	// evicting just enough of it to fit itself in.
	const live = issueInstallState(OTHER_SHOP, clock.now);

	// Rewinding the clock is what tells the two apart. An implementation that
	// evicted only as much as it needed would still be HOLDING the rest of the
	// batch, and with the clock rewound those entries would be inside their
	// lifetime again and would be accepted.
	const rewound = frozenClockAt(1_800_000_000_000);

	for (const position of [0, Math.floor(INSTALL_STATE_MAX_PENDING / 2), INSTALL_STATE_MAX_PENDING - 1]) {
		assert.throws(
			() => consumeInstallState(abandoned[position] as string, SHOP, rewound.now),
			InstallStateRejected,
			`the abandoned state at position ${position} is still held, so the sweep did not run in full`,
		);
	}

	// And the one live state kept its place: dead entries cost nobody theirs.
	assert.equal(consumeInstallState(live, OTHER_SHOP, clock.now), undefined);
});

test('an evicted state is refused EXACTLY as one this app never minted', () => {
	// The merchant whose state was evicted under a flood must be indistinguishable,
	// from the outside, from someone presenting a value out of thin air: a
	// different code or a different sentence would tell whoever caused the flood
	// that it worked.
	emptyPendingStates();

	const clock = frozenClockAt(1_800_000_000_000);
	const evicted = issueInstallState(SHOP, clock.now);

	for (let index = 0; index < INSTALL_STATE_MAX_PENDING; index += 1) {
		issueInstallState(OTHER_SHOP, clock.now);
	}

	const forEvicted = captureRejection(() => consumeInstallState(evicted, SHOP, clock.now));
	const forNeverMinted = captureRejection(() => consumeInstallState('a-value-nobody-minted', SHOP, clock.now));

	assert.equal(forEvicted.code, forNeverMinted.code);
	assert.equal(forEvicted.message, forNeverMinted.message);
	assert.match(forEvicted.message, /does not recognise or has already spent/);
});

test('single use and the store binding survive the eviction policy', () => {
	emptyPendingStates();

	const clock = frozenClockAt(1_800_000_000_000);

	for (let index = 0; index < INSTALL_STATE_MAX_PENDING - 1; index += 1) {
		issueInstallState(OTHER_SHOP, clock.now);
	}

	// Minted into an exactly full map, so this one only exists because something
	// older was evicted for it.
	const state = issueInstallState(SHOP, clock.now);

	// And one more mint, so the policy has run again since.
	issueInstallState(OTHER_SHOP, clock.now);

	// Still bound to its store...
	assert.throws(() => consumeInstallState(state, OTHER_SHOP, clock.now), InstallStateRejected);

	// ...and that mismatched presentation still BURNS it, exactly as it does
	// without any cap in play.
	assert.throws(
		() => consumeInstallState(state, SHOP, clock.now),
		(error: unknown) => {
			assert.ok(error instanceof InstallStateRejected);
			assert.match(error.message, /already spent/, 'the state survived a mismatched presentation');

			return true;
		},
	);
});
