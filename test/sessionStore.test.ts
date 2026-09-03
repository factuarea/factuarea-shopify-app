import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { STORE_SESSION_FIELDS, type StoreSession } from '../src/contract/types.js';
import { decryptToken, encryptToken } from '../src/sessions/encryption.js';
import {
	cutoffFor,
	isExpired,
	purgeExpiredSessions,
	SESSION_RETENTION_DAYS,
} from '../src/sessions/retention.js';
import {
	createSessionStore,
	FileSessionStore,
	SESSION_DIRECTORY_MODE,
	SESSION_FILE_MODE,
	SESSION_FILE_SUFFIX,
	UnsafeSessionKey,
} from '../src/sessions/sessionStore.js';

/**
 * Phase 6: the session store and the retention period that empties it.
 *
 * Every test here works against a real directory under the system temporary
 * directory, created per test and removed at the end. Nothing is mocked: the
 * whole point of the store is what it does to FILES — the bytes on disk, their
 * permissions, and the fact that a rename is atomic — and a fake filesystem
 * would assert on the double rather than on the guarantee.
 *
 * No test reaches the network, and none can: this module imports nothing that
 * could.
 */

/** A key of the declared shape, invented for this file. */
const KEY = '3f8b1c9d2e4a6075b8d3f1e0a9c7b5d4e2f0a8c6b4d2e0f8a6c4b2d0e8f6a4c2';

/** Shaped like a real Shopify offline access token. */
const TOKEN = 'shpat_invented_for_tests_not_a_real_token';

const SHOP_A = 'store-alpha.myshopify.com';
const SHOP_B = 'store-beta.myshopify.com';

/** Milliseconds in a day, restated here so the expectations are readable. */
const DAY = 24 * 60 * 60 * 1000;

/** A fixed reference instant, so nothing here depends on when it runs. */
const NOW = new Date('2026-09-03T10:00:00.000Z');

interface Fixture {
	readonly directory: string;
	readonly store: FileSessionStore;
	readonly cleanup: () => void;
}

/** A store over a fresh directory that does not exist yet, so the first `put` creates it. */
function fixture(): Fixture {
	const base = mkdtempSync(join(tmpdir(), 'factuarea-shopify-sessions-'));
	const directory = join(base, 'sessions');

	return {
		directory,
		store: new FileSessionStore(directory),
		cleanup: () => rmSync(base, { recursive: true, force: true }),
	};
}

/** A session for a store, last used `daysAgo` days before `NOW`. */
function sessionFor(shopDomain: string, daysAgo = 0): StoreSession {
	return {
		shopDomain,
		encryptedAccessToken: encryptToken(TOKEN, KEY),
		installedAt: new Date(NOW.getTime() - 400 * DAY).toISOString(),
		lastAccessedAt: new Date(NOW.getTime() - daysAgo * DAY).toISOString(),
	};
}

test('a session survives a round trip through the store field for field', async () => {
	const { store, cleanup } = fixture();

	try {
		const session = sessionFor(SHOP_A);

		await store.put(session);

		const read = await store.get(SHOP_A);

		assert.notEqual(read, null);
		assert.deepEqual(read, session);
		assert.equal(decryptToken((read as StoreSession).encryptedAccessToken, KEY), TOKEN);
	} finally {
		cleanup();
	}
});

test('an unknown store has no session', async () => {
	const { store, cleanup } = fixture();

	try {
		assert.equal(await store.get(SHOP_A), null);
	} finally {
		cleanup();
	}
});

test('a session stored for one store is never returned when another asks', async () => {
	const { store, directory, cleanup } = fixture();

	try {
		await store.put(sessionFor(SHOP_A));

		assert.equal(await store.get(SHOP_B), null);

		await store.put(sessionFor(SHOP_B));

		const a = await store.get(SHOP_A);
		const b = await store.get(SHOP_B);

		assert.equal(a?.shopDomain, SHOP_A);
		assert.equal(b?.shopDomain, SHOP_B);
		assert.notEqual(a?.encryptedAccessToken, b?.encryptedAccessToken);

		// And the isolation does not depend only on the file name: a record whose
		// contents name another store is refused even when it sits in the right
		// file, which is the half a rename or a restore from a backup could break.
		writeFileSync(
			join(directory, `${SHOP_B}${SESSION_FILE_SUFFIX}`),
			JSON.stringify({ ...sessionFor(SHOP_A) }),
			'utf8',
		);

		assert.equal(await store.get(SHOP_B), null);
	} finally {
		cleanup();
	}
});

test('the token on disk is encrypted, and the file holds exactly the four fields', async () => {
	const { store, directory, cleanup } = fixture();

	try {
		await store.put(sessionFor(SHOP_A));

		const raw = readFileSync(join(directory, `${SHOP_A}${SESSION_FILE_SUFFIX}`), 'utf8');

		assert.ok(!raw.includes(TOKEN), 'the access token is on disk in the clear');
		assert.ok(!raw.includes('shpat_'), 'a recognisable fragment of the access token is on disk');
		assert.ok(!raw.includes(KEY), 'the encryption key is stored beside what it encrypts');

		const parsed: unknown = JSON.parse(raw);

		assert.ok(typeof parsed === 'object' && parsed !== null);
		assert.deepEqual(Object.keys(parsed as Record<string, unknown>).sort(), [...STORE_SESSION_FIELDS].sort());
	} finally {
		cleanup();
	}
});

test('a fifth field never reaches the file, even when the caller supplies one', async () => {
	const { store, directory, cleanup } = fixture();

	try {
		// A value that was cast at a boundary, which is how a fifth field would
		// actually arrive: the compiler never saw it.
		const contaminated = {
			...sessionFor(SHOP_A),
			buyerEmail: 'buyer@example.com',
			buyerTaxId: 'B12345678',
		} as unknown as StoreSession;

		await store.put(contaminated);

		const raw = readFileSync(join(directory, `${SHOP_A}${SESSION_FILE_SUFFIX}`), 'utf8');

		assert.ok(!raw.includes('buyer@example.com'), 'buyer personal data reached the session file');
		assert.ok(!raw.includes('B12345678'), 'buyer personal data reached the session file');
		assert.deepEqual(
			Object.keys(JSON.parse(raw) as Record<string, unknown>).sort(),
			[...STORE_SESSION_FIELDS].sort(),
		);
	} finally {
		cleanup();
	}
});

test('a record that grew a fifth field on disk is not read back', async () => {
	const { store, directory, cleanup } = fixture();

	try {
		await store.put(sessionFor(SHOP_A));

		writeFileSync(
			join(directory, `${SHOP_A}${SESSION_FILE_SUFFIX}`),
			JSON.stringify({ ...sessionFor(SHOP_A), buyerEmail: 'buyer@example.com' }),
			'utf8',
		);

		assert.equal(await store.get(SHOP_A), null);
	} finally {
		cleanup();
	}
});

test('the directory and the files are readable only by the account that runs the app', async () => {
	const { store, directory, cleanup } = fixture();

	try {
		await store.put(sessionFor(SHOP_A));

		assert.equal(statSync(directory).mode & 0o777, SESSION_DIRECTORY_MODE);
		assert.equal(statSync(join(directory, `${SHOP_A}${SESSION_FILE_SUFFIX}`)).mode & 0o777, SESSION_FILE_MODE);
	} finally {
		cleanup();
	}
});

test('a second put replaces the record and leaves no temporary file behind', async () => {
	const { store, directory, cleanup } = fixture();

	try {
		await store.put(sessionFor(SHOP_A, 10));
		await store.put(sessionFor(SHOP_A, 0));

		const read = await store.get(SHOP_A);

		assert.equal(read?.lastAccessedAt, sessionFor(SHOP_A, 0).lastAccessedAt);
		assert.deepEqual(readdirSync(directory), [`${SHOP_A}${SESSION_FILE_SUFFIX}`]);
	} finally {
		cleanup();
	}
});

test('reading a session does not renew its last access instant', async () => {
	const { store, directory, cleanup } = fixture();

	try {
		const session = sessionFor(SHOP_A, 30);

		await store.put(session);

		const path = join(directory, `${SHOP_A}${SESSION_FILE_SUFFIX}`);
		const before = readFileSync(path, 'utf8');

		assert.equal((await store.get(SHOP_A))?.lastAccessedAt, session.lastAccessedAt);
		assert.equal((await store.get(SHOP_A))?.lastAccessedAt, session.lastAccessedAt);

		assert.equal(readFileSync(path, 'utf8'), before, 'get wrote to the record it was only asked to read');
	} finally {
		cleanup();
	}
});

test('a deleted session stops being found, and deleting twice is not an error', async () => {
	const { store, directory, cleanup } = fixture();

	try {
		await store.put(sessionFor(SHOP_A));
		await store.delete(SHOP_A);

		assert.equal(await store.get(SHOP_A), null);
		assert.deepEqual(readdirSync(directory), []);

		await store.delete(SHOP_A);
		await store.delete(SHOP_B);
	} finally {
		cleanup();
	}
});

test('purging removes exactly what is past the retention period and nothing else', async () => {
	const { store, cleanup } = fixture();

	try {
		const expired = ['expired-one.myshopify.com', 'expired-two.myshopify.com'];
		const kept = ['fresh.myshopify.com', 'edge.myshopify.com'];

		await store.put(sessionFor(expired[0] as string, SESSION_RETENTION_DAYS + 1));
		await store.put(sessionFor(expired[1] as string, SESSION_RETENTION_DAYS * 3));
		await store.put(sessionFor(kept[0] as string, 0));

		// One day inside the period. The boundary is where an off-by-one lives, and
		// erring here deletes a live store's session.
		await store.put(sessionFor(kept[1] as string, SESSION_RETENTION_DAYS - 1));

		assert.equal(await store.purgeExpired(NOW), 2);

		for (const shop of expired) {
			assert.equal(await store.get(shop), null, `${shop} survived the purge`);
		}

		for (const shop of kept) {
			assert.notEqual(await store.get(shop), null, `${shop} was deleted by the purge`);
		}

		// Idempotent: a second sweep has nothing left to do.
		assert.equal(await store.purgeExpired(NOW), 0);
	} finally {
		cleanup();
	}
});

test('a record whose last access instant cannot be read counts as expired', async () => {
	const { store, directory, cleanup } = fixture();

	try {
		await store.put(sessionFor(SHOP_A));

		writeFileSync(
			join(directory, `${SHOP_A}${SESSION_FILE_SUFFIX}`),
			JSON.stringify({ ...sessionFor(SHOP_A), lastAccessedAt: 'not a date' }),
			'utf8',
		);

		assert.equal(await store.purgeExpired(NOW), 1);
		assert.equal(await store.get(SHOP_A), null);
	} finally {
		cleanup();
	}
});

test('the purge steps over what it cannot read instead of aborting on it', async () => {
	const { store, directory, cleanup } = fixture();

	try {
		await store.put(sessionFor(SHOP_A, SESSION_RETENTION_DAYS + 1));

		writeFileSync(join(directory, 'not-a-session.json'), 'this is not JSON at all', 'utf8');
		writeFileSync(join(directory, 'README'), 'left here by an operator', 'utf8');

		assert.equal(await store.purgeExpired(NOW), 1);
		assert.equal(await store.get(SHOP_A), null);

		const remaining = readdirSync(directory).sort();

		assert.deepEqual(remaining, ['README', 'not-a-session.json']);
	} finally {
		cleanup();
	}
});

test('purging a store that was never written answers zero rather than failing', async () => {
	const { store, cleanup } = fixture();

	try {
		assert.equal(await store.purgeExpired(NOW), 0);
	} finally {
		cleanup();
	}
});

test('a value that is not a normalised shop domain never becomes a path', async () => {
	const { store, cleanup } = fixture();

	try {
		for (const unsafe of [
			'',
			'../escape',
			'a/b.myshopify.com',
			'a\\b.myshopify.com',
			'..',
			'.hidden.myshopify.com',
			'UPPER.myshopify.com',
			'shop .myshopify.com',
		]) {
			await assert.rejects(() => store.get(unsafe), UnsafeSessionKey, `accepted "${unsafe}" as a session key`);
			await assert.rejects(() => store.delete(unsafe), UnsafeSessionKey, `accepted "${unsafe}" as a session key`);
			await assert.rejects(
				() => store.put({ ...sessionFor(SHOP_A), shopDomain: unsafe }),
				UnsafeSessionKey,
				`accepted "${unsafe}" as a session key`,
			);
		}
	} finally {
		cleanup();
	}
});

test('the store the app runs on is the one SESSION_STORE_DIR names', async () => {
	const { directory, cleanup } = fixture();

	try {
		const store = createSessionStore({ sessionStoreDir: directory });

		await store.put(sessionFor(SHOP_A));

		assert.notEqual(await store.get(SHOP_A), null);
		assert.deepEqual(readdirSync(directory), [`${SHOP_A}${SESSION_FILE_SUFFIX}`]);
	} finally {
		cleanup();
	}
});

test('the retention period is declared as a number of days and the cutoff follows it', () => {
	assert.equal(typeof SESSION_RETENTION_DAYS, 'number');
	assert.ok(Number.isInteger(SESSION_RETENTION_DAYS) && SESSION_RETENTION_DAYS > 0);
	assert.equal(cutoffFor(NOW).getTime(), NOW.getTime() - SESSION_RETENTION_DAYS * DAY);

	assert.equal(isExpired(sessionFor(SHOP_A, SESSION_RETENTION_DAYS - 1), NOW), false);
	assert.equal(isExpired(sessionFor(SHOP_A, SESSION_RETENTION_DAYS), NOW), true);
	assert.equal(isExpired(sessionFor(SHOP_A, SESSION_RETENTION_DAYS + 1), NOW), true);
	assert.equal(isExpired({ lastAccessedAt: 'not a date' }, NOW), true);
});

test('the scheduled purge is the store purge, and reports the same count', async () => {
	const { store, cleanup } = fixture();

	try {
		await store.put(sessionFor(SHOP_A, SESSION_RETENTION_DAYS + 1));
		await store.put(sessionFor(SHOP_B, 0));

		assert.equal(await purgeExpiredSessions(store, NOW), 1);
		assert.equal(await store.get(SHOP_A), null);
		assert.notEqual(await store.get(SHOP_B), null);
	} finally {
		cleanup();
	}
});
