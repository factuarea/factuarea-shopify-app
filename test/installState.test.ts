import assert from 'node:assert/strict';
import { test } from 'node:test';

import { InstallStateRejected } from '../src/contract/errors.js';
import { INSTALL_STATE_TTL_MS, consumeInstallState, issueInstallState } from '../src/security/installState.js';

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
