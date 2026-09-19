import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
	ADMIN_API_VERSION_PATTERN,
	API_VERSION_FRESHNESS_WARNING_DAYS,
	DEFAULT_ADMIN_API_VERSION,
	REQUESTED_SCOPES,
} from '../src/contract/constants.js';
import type { AppConfig } from '../src/config/env.js';
import { UnknownApiVersion } from '../src/contract/errors.js';
import { ApiVersionExpiringSoon, assertFresh, daysUntilSunset, resolveApiVersion } from '../src/admin/apiVersion.js';
import {
	ADMIN_API_VERSION_CALENDAR,
	VERSION_CALENDAR_FILE,
	knowsApiVersion,
	publishedOn,
	sunsetOf,
} from '../src/admin/versionCalendar.js';

/**
 * A whole valid environment with one field varied.
 *
 * Built as a literal rather than read from `process.env`, so this file never
 * depends on a machine having eleven variables set, and so a test can pin a
 * version the calendar does not know without editing anything real.
 *
 * The permission set is the ONE field taken from the frozen constant instead of
 * written out. Nothing here goes through the environment loader, so a hand-copied
 * set produces no red at all when the declared set changes — it just quietly goes
 * on describing an app that no longer exists, which is how this file was still
 * asserting a two-permission configuration after the set grew to seven.
 */
function configWithVersion(adminApiVersion: string): AppConfig {
	return {
		environment: 'test',
		appUrl: 'https://shopify.example.test',
		port: 8080,
		shopifyClientId: 'client-id-for-tests',
		shopifyClientSecret: 'client-secret-for-tests',
		requestedScopes: [...REQUESTED_SCOPES],
		adminApiVersion,
		sessionEncryptionKey: 'a'.repeat(64),
		sessionStoreDir: '/var/lib/factuarea-shopify-app/sessions',
		factuareaBaseUrl: 'https://staging.example.test',
	};
}

/** UTC midnight of an ISO `YYYY-MM-DD`, for a deterministic `now`. */
function at(isoDate: string): Date {
	return new Date(`${isoDate}T00:00:00.000Z`);
}

test('the pinned version resolves when the calendar knows it', () => {
	assert.equal(resolveApiVersion(configWithVersion('2026-01')), '2026-01');
	assert.equal(resolveApiVersion(configWithVersion('2025-10')), '2025-10');
});

test('a version the calendar does not list prevents startup', () => {
	// This is the whole point of the calendar (design.md D8). A version with no
	// written end-of-support date is a version whose expiry nobody can see coming,
	// and Shopify answers an expired one with HTTP 200 and another version's
	// fields, so "carry on and find out" is not an available outcome.
	assert.throws(() => resolveApiVersion(configWithVersion('2031-07')), UnknownApiVersion);
	assert.throws(() => resolveApiVersion(configWithVersion('2026-02')), UnknownApiVersion);

	const error = captureError(() => resolveApiVersion(configWithVersion('2031-07')));

	assert.ok(error instanceof UnknownApiVersion);
	assert.equal(error.code, 'unknown_api_version');
	assert.match(error.message, /2031-07/);
	assert.match(error.message, /versionCalendar\.ts/);
});

test('a version with more than the warning margin of support left passes the freshness check', () => {
	// 2026-01 is supported until 2027-01-01, so a whole quarter before the warning
	// window opens the check has nothing to say.
	assert.equal(daysUntilSunset('2026-01', at('2026-06-01')), 214);
	assert.doesNotThrow(() => assertFresh('2026-01', at('2026-06-01')));
});

test('the freshness check fails inside the warning window, naming version, date and file', () => {
	const error = captureError(() => assertFresh('2026-01', at('2026-11-01')));

	assert.ok(error instanceof ApiVersionExpiringSoon, 'the freshness failure has to be a typed one the gate can assert on');
	assert.equal(error.version, '2026-01');
	assert.equal(error.sunset, '2027-01-01');
	assert.equal(error.daysLeft, 61);

	// The three things the criterion demands the message carry. Without the FILE,
	// whoever reads the red knows what is wrong and not where to fix it.
	assert.match(error.message, /2026-01/);
	assert.match(error.message, /2027-01-01/);
	assert.ok(error.message.includes(VERSION_CALENDAR_FILE), 'the message must name the file to edit');
	assert.equal(VERSION_CALENDAR_FILE, 'src/admin/versionCalendar.ts');

	// And it must say what the repair is, because the tempting repair is the wrong
	// one: moving the date silences the warning and leaves the app calling a dead
	// version.
	assert.match(error.message, /SHOPIFY_ADMIN_API_VERSION/);
	assert.match(error.message, /Do NOT move the date/);
});

test('the warning window opens exactly at the declared number of days', () => {
	// 2026-10-03 is ninety days before 2027-01-01. One day either side decides
	// whether the gate is red, so the boundary is asserted rather than assumed.
	assert.equal(API_VERSION_FRESHNESS_WARNING_DAYS, 90);
	assert.equal(daysUntilSunset('2026-01', at('2026-10-03')), 90);
	assert.doesNotThrow(() => assertFresh('2026-01', at('2026-10-03')));

	assert.equal(daysUntilSunset('2026-01', at('2026-10-04')), 89);
	assert.throws(() => assertFresh('2026-01', at('2026-10-04')), ApiVersionExpiringSoon);
});

test('an already expired version fails the freshness check, it does not go quiet', () => {
	// A warning that stopped sounding exactly when the problem materialised would
	// be the worst possible failure of this module, so the expired case is the same
	// comparison with a negative number and not a special rule.
	assert.equal(daysUntilSunset('2024-10', at('2026-09-03')), -337);

	const error = captureError(() => assertFresh('2024-10', at('2026-09-03')));

	assert.ok(error instanceof ApiVersionExpiringSoon);
	assert.equal(error.daysLeft, -337);
	assert.match(error.message, /expired 337 days ago/);
});

test('the freshness check refuses to have an opinion about a version nobody wrote down', () => {
	assert.throws(() => assertFresh('2031-07', at('2026-09-03')), UnknownApiVersion);
	assert.throws(() => daysUntilSunset('2031-07', at('2026-09-03')), UnknownApiVersion);
});

test('the day count is a count of calendar dates, not of elapsed hours', () => {
	// The end-of-support date is a date of the provider's, the same wherever it is
	// read from. An app running late in the day in one time zone must not get a
	// different answer from one running early in another.
	assert.equal(daysUntilSunset('2026-01', new Date('2026-12-01T00:00:00.000Z')), 31);
	assert.equal(daysUntilSunset('2026-01', new Date('2026-12-01T23:59:59.999Z')), 31);
	assert.equal(daysUntilSunset('2026-01', new Date('2026-12-01T13:00:00.000+13:00')), 31);
});

test('THE PINNED DEFAULT IS STILL FRESH TODAY — a red here is the warning, not a stale test', () => {
	// ⚠ THIS TEST GOES RED BY THE PASSAGE OF TIME, ON PURPOSE (design.md D8).
	//
	// It is the gate the spec asks for: it fires ninety days before the pinned
	// version stops being supported, while the app still works and there is time to
	// raise the pin calmly.
	//
	// ITS REPAIR IS RAISING DEFAULT_ADMIN_API_VERSION in src/contract/constants.ts
	// to a version the calendar lists with a later date — and updating the manifest
	// with it, because the manifest gate compares the two. It is NEVER moving a date
	// in src/admin/versionCalendar.ts, and it is never deleting this test: both
	// silence the warning and leave the app calling a version Shopify no longer
	// serves, which answers HTTP 200 with another version's fields and fails nowhere.
	assert.match(DEFAULT_ADMIN_API_VERSION, ADMIN_API_VERSION_PATTERN);
	assert.ok(
		knowsApiVersion(DEFAULT_ADMIN_API_VERSION),
		`${VERSION_CALENDAR_FILE} does not list the default pin ${DEFAULT_ADMIN_API_VERSION}, so the app would refuse to start`,
	);

	assertFresh(DEFAULT_ADMIN_API_VERSION, new Date());
});

test('every calendar entry carries two ISO dates in order and a source note', () => {
	const entries = Object.entries(ADMIN_API_VERSION_CALENDAR);

	assert.ok(entries.length > 0, 'an empty calendar would make every pin unknown');

	for (const [version, entry] of entries) {
		assert.match(version, ADMIN_API_VERSION_PATTERN, `${version} is not a YYYY-MM version`);
		assert.match(entry.published, /^\d{4}-\d{2}-\d{2}$/, `${version} has a published date that is not ISO`);
		assert.match(entry.sunset, /^\d{4}-\d{2}-\d{2}$/, `${version} has a sunset date that is not ISO`);
		assert.ok(entry.published < entry.sunset, `${version} stops being supported before it was published`);

		// The note is what makes the two dates checkable against Shopify's own page
		// a year from now. An entry without one is an assumption wearing a
		// catalogue's clothes.
		assert.ok(entry.reason.length > 40, `${version} has no usable source note`);

		assert.equal(sunsetOf(version), entry.sunset);
		assert.equal(publishedOn(version), entry.published);
		assert.equal(knowsApiVersion(version), true);
	}
});

test('the calendar dates are WRITTEN, never derived by date arithmetic', () => {
	// The prohibition of design.md D8 and of the backend's own calendar, checked
	// mechanically rather than trusted.
	//
	// Comments are STRIPPED before the sweep, and that is not a detail: the whole
	// top of that file explains the prohibition in prose, and a sweep over the raw
	// text would be permanently red on the very file that guarantees the property.
	// Same reason the edge-config gate reads the installer's body without its
	// comments.
	const source = readFileSync(repositoryFile(VERSION_CALENDAR_FILE), 'utf8');
	const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

	const forbidden = [
		'setMonth(',
		'setUTCMonth(',
		'setFullYear(',
		'setUTCFullYear(',
		'Date.UTC(',
		'Date.parse(',
		'new Date(',
		'.getTime(',
		'toISOString(',
		'86400',
		'* 12',
		'+ 12',
	];

	for (const shape of forbidden) {
		assert.ok(
			!code.includes(shape),
			`${VERSION_CALENDAR_FILE} contains "${shape}", which derives a date instead of writing it. The twelve ` +
				"months are a policy of Shopify's, not a law of nature: a derived date can only be checked against " +
				'itself, and it keeps returning the old answer the day the policy changes.',
		);
	}

	// The sweep has to be looking at the real thing, not at an empty string it
	// failed to read. A gate that is green because it found nothing to read is the
	// phantom this repository is built to avoid.
	assert.ok(code.includes('sunset:'), 'the sweep did not read the calendar it is supposed to be sweeping');
});

/** Run something that must throw, and hand back what it threw. */
function captureError(run: () => unknown): Error {
	try {
		run();
	} catch (thrown) {
		assert.ok(thrown instanceof Error, 'everything this module throws is an Error');

		return thrown;
	}

	assert.fail('expected the call to throw');
}

/**
 * Absolute path of a file inside the repository, from a test running out of
 * `dist/test/`.
 *
 * It walks up looking for `package.json` instead of counting `../` segments, so
 * moving the compiled tests one directory does not turn this gate green by
 * pointing it at nothing. A file that cannot be found FAILS here; it is never
 * skipped.
 */
function repositoryFile(relativePath: string): string {
	let directory = dirname(fileURLToPath(import.meta.url));

	for (let depth = 0; depth < 8; depth += 1) {
		const candidate = join(directory, relativePath);

		if (existsSync(join(directory, 'package.json')) && existsSync(candidate)) {
			return candidate;
		}

		directory = dirname(directory);
	}

	return assert.fail(`could not locate ${relativePath} from ${import.meta.url}`);
}
