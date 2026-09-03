import { API_VERSION_FRESHNESS_WARNING_DAYS } from '../contract/constants.js';
import { loadConfig, type AppConfig } from '../config/env.js';
import { UnknownApiVersion } from '../contract/errors.js';
import { VERSION_CALENDAR_FILE, knownApiVersions, sunsetOf } from './versionCalendar.js';

/**
 * The pinned Admin API version, and the watch kept on its expiry.
 *
 *
 * ## Two functions, two different jobs, and they are NOT the same check
 *
 * `resolveApiVersion()` runs on the execution path. Its only two possible outcomes
 * are "this version can be used" and "this app refuses to start", so the only
 * thing it asks is the one question that has no safe default: does the calendar
 * KNOW this version? A version with no known end-of-support date is a version
 * whose expiry nobody can see coming, and emitting against it produces the silent
 * HTTP 200 described in `src/admin/versionCalendar.ts`.
 *
 * `assertFresh()` is the opposite. It does not run in production: it is consumed
 * by the freshness gate, and its red BY THE PASSAGE OF TIME is DELIBERATE. That
 * red IS the warning — it arrives ninety days before anything breaks, and its
 * message names the version, the date and the file where the pin is raised.
 * Written here so nobody files it as a stale test.
 *
 *
 * ## THE REPAIR IS RAISING THE PIN, NEVER MOVING THE DATE
 *
 * `src/admin/versionCalendar.ts` writes dates Shopify PUBLISHES; it does not
 * compute them. Editing one to silence the warning fixes nothing: it leaves the
 * app emitting against a version Shopify no longer serves, with the only
 * instrument capable of noticing switched off. What changes is
 * `SHOPIFY_ADMIN_API_VERSION` in the deployment, or `DEFAULT_ADMIN_API_VERSION` in
 * `src/contract/constants.ts` when the default itself moves.
 *
 *
 * ## One deliberate difference from the backend connector, declared not discovered
 *
 * `ShopifyApiVersionResolver::resolve()` in the Factuarea backend does TWO things:
 * it requires calendar membership AND it refuses an already-expired pin at call
 * time. `resolveApiVersion()` here does only the first, because that is what this
 * package's design decided (`design.md` D8: "a version the calendar does not know
 * PREVENTS STARTUP"), and widening a startup refusal is a decision about when a
 * production deployment stops answering — not a detail to slip in here.
 *
 * The expired case is not unguarded, it is guarded EARLIER: `daysUntilSunset()`
 * returns a negative number for an expired version and `assertFresh()` therefore
 * fails on it with no special rule, ninety days before it happens. A deployment
 * that wants the startup refusal too calls `assertFresh()` from `src/index.ts`;
 * that wiring belongs to the phase that writes `src/index.ts`, not to this module.
 */

/**
 * The freshness gate refused the pinned version.
 *
 * A named class rather than a bare `Error` so the gate can assert on the type and
 * read `version`, `sunset` and `daysLeft` without parsing a message.
 *
 * It deliberately does NOT extend `ShopifyAppError`. That base carries one of the
 * seven codes frozen in `src/contract/errors.ts`, all of which describe a runtime
 * rejection this app answers with a status code — and this is not one: nothing
 * rejects a request because the pin is close to expiry, and inventing an eighth
 * code would suggest a runtime behaviour that does not exist.
 */
export class ApiVersionExpiringSoon extends Error {
	/** The pinned version, `YYYY-MM`. */
	public readonly version: string;
	/** ISO `YYYY-MM-DD` it stops being supported. */
	public readonly sunset: string;
	/** Days left, negative once the date has passed. */
	public readonly daysLeft: number;

	public constructor(version: string, sunset: string, daysLeft: number, message: string) {
		super(message);
		this.name = new.target.name;
		this.version = version;
		this.sunset = sunset;
		this.daysLeft = daysLeft;
	}
}

/**
 * The pinned Admin API version, checked against the calendar.
 *
 * The configuration has already checked the SHAPE (`ADMIN_API_VERSION_PATTERN` in
 * `src/config/env.ts`) and applied the default; what is checked here is
 * MEMBERSHIP, which is a different question and the one with teeth.
 *
 * @param config Defaults to the whole validated environment. Injected by tests and
 *   by any caller that already loaded it, so resolving the version does not
 *   re-read and re-validate eleven environment variables on every call.
 * @throws {UnknownApiVersion} when the calendar does not list the pinned version,
 *   which is what prevents the app from starting.
 */
export function resolveApiVersion(config: AppConfig = loadConfig()): string {
	const version = config.adminApiVersion;

	if (!knownVersion(version)) {
		throw new UnknownApiVersion(version);
	}

	return version;
}

/**
 * Whole days from `now` to the version's end of support. Negative once it passed.
 *
 * Both instants are reduced to their UTC calendar day before subtracting, so the
 * answer is a count of dates and not of elapsed hours: the end-of-support date is
 * a calendar date of the provider's, and an app running in Madrid must not get a
 * different answer from one running in Sydney.
 *
 * @throws {UnknownApiVersion} when the calendar does not list the version. The
 *   watch cannot have an opinion about a date nobody has written.
 */
export function daysUntilSunset(version: string, now: Date): number {
	const sunset = sunsetOf(version);

	return utcDaysBetween(startOfUtcDay(now), parseIsoDate(sunset));
}

/**
 * Require the pinned version to keep at least the declared warning margin.
 *
 * `now` is a REQUIRED parameter, not one defaulting to the wall clock. A check
 * that can quietly read the clock cannot demonstrate both of its directions — that
 * it passes with a distant expiry and that it fails with a near one — and a gate
 * that can only be observed in one direction is indistinguishable from a gate that
 * looks at nothing.
 *
 * It fails on an ALREADY EXPIRED version too, with no special rule: the days left
 * are negative, which is "fewer than the threshold". A warning that went quiet
 * exactly when the problem materialised would be the worst possible failure of
 * this module.
 *
 * @throws {ApiVersionExpiringSoon} naming the version, the date and the file.
 * @throws {UnknownApiVersion} when the calendar does not list the version.
 */
export function assertFresh(version: string, now: Date): void {
	const sunset = sunsetOf(version);
	const daysLeft = daysUntilSunset(version, now);

	if (daysLeft >= API_VERSION_FRESHNESS_WARNING_DAYS) {
		return;
	}

	const state =
		daysLeft < 0 ? `expired ${Math.abs(daysLeft)} days ago` : `only ${daysLeft} days of support are left`;

	throw new ApiVersionExpiringSoon(
		version,
		sunset,
		daysLeft,
		`The pinned Shopify Admin API version ${version} stops being supported on ${sunset} and ${state}, below the ` +
			`${API_VERSION_FRESHNESS_WARNING_DAYS} days of notice this app requires. Raise the pin: set ` +
			'SHOPIFY_ADMIN_API_VERSION in this deployment, or move DEFAULT_ADMIN_API_VERSION in ' +
			`src/contract/constants.ts, to a version ${VERSION_CALENDAR_FILE} lists with a later date — the versions ` +
			`it lists today are ${knownApiVersions().join(', ')}. Do NOT move the date in ${VERSION_CALENDAR_FILE}: ` +
			'that silences the warning without fixing anything and leaves the app calling a version Shopify no longer ' +
			"serves, which answers HTTP 200 with another version's fields and fails nowhere.",
	);
}

/** Membership in the calendar, without letting its throw escape as the answer. */
function knownVersion(version: string): boolean {
	return knownApiVersions().includes(version);
}

/**
 * Milliseconds at UTC midnight of the day an instant falls on.
 *
 * `Number.NaN` for an invalid `Date`, which propagates into a `NaN` day count
 * rather than into a plausible-looking number.
 */
function startOfUtcDay(instant: Date): number {
	const time = instant.getTime();

	if (Number.isNaN(time)) {
		return Number.NaN;
	}

	return Date.UTC(instant.getUTCFullYear(), instant.getUTCMonth(), instant.getUTCDate());
}

/** Milliseconds at UTC midnight of an ISO `YYYY-MM-DD` written in the calendar. */
function parseIsoDate(value: string): number {
	return Date.parse(`${value}T00:00:00.000Z`);
}

/** Whole days between two UTC midnights. */
function utcDaysBetween(from: number, to: number): number {
	const millisecondsPerDay = 24 * 60 * 60 * 1000;

	return Math.round((to - from) / millisecondsPerDay);
}
