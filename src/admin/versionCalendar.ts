import { UnknownApiVersion } from '../contract/errors.js';

/**
 * ENUMERATED, APPEND-ONLY catalogue of Shopify Admin API versions and the date
 * each one stops being supported.
 *
 *
 * ## The failure this file exists to prevent
 *
 * Shopify publishes a quarterly version and supports each one for twelve months.
 * When a version expires it does NOT answer with an error: Shopify falls forward
 * to the oldest supported version and answers HTTP 200 with another version's
 * fields. Parsing simply stops finding what it looks for — no exception, no odd
 * status code, not one line in a log — and the only thing visible from outside is
 * that the app quietly stops working. There is no deployment involved: the app
 * breaks on its own, on an ordinary day, a quarter after somebody wrote it.
 *
 * A written end-of-support date is the only thing that turns that silence into
 * something a person can see, and the only thing `src/admin/apiVersion.ts` can
 * warn against ninety days ahead of time.
 *
 *
 * ## PROHIBITED: deriving the end-of-support date by date arithmetic
 *
 * Computing `sunset` as `published + 12 months` is forbidden here, and
 * `test/apiVersion.test.ts` sweeps THIS FILE — with its comments stripped, so the
 * prose you are reading now cannot make the sweep red — for the shapes that would
 * do it.
 *
 * It is not purism. The twelve months are a POLICY of Shopify's, not a law of
 * nature: deriving the date turns the provider's promise into our own assumption,
 * and the day Shopify changes it — or extends one particular version, which it has
 * already done — our calculation keeps returning the old number with total
 * confidence. What breaks then is not a warning: it is that we emit against an
 * expired version, Shopify falls forward, and the HTTP 200 above is the result.
 *
 * A WRITTEN date can be checked against the provider's own page. A CALCULATED date
 * can only be checked against itself.
 *
 *
 * ## APPEND-ONLY, and every entry names its source
 *
 * Extending the catalogue means writing where the date comes from, inside the
 * entry. An entry without that reference cannot be verified later, and a catalogue
 * nobody can verify stops being a catalogue and becomes the assumption this file
 * exists in order not to be.
 *
 * Removing an entry is NOT append-only and breaks something live: a version that
 * resolved its date yesterday would start throwing "not in the calendar" today,
 * and a deployment pinned to it would refuse to start.
 *
 *
 * ## Measured parity with the Factuarea backend
 *
 * The backend connector keeps the same catalogue for the same reason, and the two
 * deployments call the same API, so a divergence between them would mean one of
 * the two is emitting against a version the other believes is dead. Every entry
 * from `2024-10` to `2026-07` below is COPIED, date for date, from
 * `backend/app/Integration/Domain/ValueObject/ShopifyApiVersionCalendar.php`,
 * measured on 2026-09-03 and checked again on 2026-12-02. The reason text is rewritten
 * in English (this repository publishes in English, see `src/contract/errors.ts`),
 * the dates are not rewritten at all.
 *
 * ONE entry — `2026-10` — is listed here and NOT in the backend. That is written
 * down rather than left to be discovered: pinning this app to `2026-10` while the
 * backend pins `2026-07` is legal on both sides, but pinning the BACKEND to
 * `2026-10` would make it refuse to start until its own calendar is extended too.
 * Both catalogues are append-only, so extending the backend's is an addition, never
 * an edit.
 *
 *
 * ## What this catalogue does NOT decide
 *
 * It does not decide which version is used — that is `SHOPIFY_ADMIN_API_VERSION`
 * and `DEFAULT_ADMIN_API_VERSION`, read by `src/admin/apiVersion.ts` — and it does
 * not decide whether a string has the shape of a version — that is
 * `ADMIN_API_VERSION_PATTERN` in `src/contract/constants.ts`. Only one question is
 * answered here: "until when did Shopify promise to support this version?".
 */

/** Path of this file, as it is written in error messages. */
export const VERSION_CALENDAR_FILE = 'src/admin/versionCalendar.ts';

/** One version's dates and the note that makes them checkable. */
export interface AdminApiVersionEntry {
	/** ISO `YYYY-MM-DD` the version was released. */
	readonly published: string;
	/** ISO `YYYY-MM-DD` the version stops being supported. First day WITHOUT support. */
	readonly sunset: string;
	/** Where the two dates come from, so a later reader can check them. */
	readonly reason: string;
}

/**
 * Version → dates and source.
 *
 * Both dates are ISO `YYYY-MM-DD` so they compare as plain strings without
 * constructing anything: a lexicographic comparison of ISO dates is exact and
 * passes through no time zone, which is the correct treatment for a provider's
 * calendar date — the end-of-support date is the same date wherever you read it
 * from.
 */
export const ADMIN_API_VERSION_CALENDAR: Readonly<Record<string, AdminApiVersionEntry>> = {
	'2024-10': {
		published: '2024-10-01',
		sunset: '2025-10-01',
		reason:
			"October 2024 quarterly version. End-of-support date published on Shopify's API versioning page (stable " +
			'version table). WRITTEN from that table, never calculated. Same entry as the backend calendar.',
	},
	'2025-01': {
		published: '2025-01-01',
		sunset: '2026-01-01',
		reason:
			"January 2025 quarterly version. Date WRITTEN from Shopify's version calendar. Same entry as the backend " +
			'calendar.',
	},
	'2025-04': {
		published: '2025-04-01',
		sunset: '2026-04-01',
		reason:
			"April 2025 quarterly version. Date WRITTEN from Shopify's version calendar. Same entry as the backend " +
			'calendar.',
	},
	'2025-07': {
		published: '2025-07-01',
		sunset: '2026-07-01',
		reason:
			"July 2025 quarterly version. Date WRITTEN from Shopify's version calendar. Same entry as the backend " +
			'calendar.',
	},
	'2025-10': {
		published: '2025-10-01',
		sunset: '2026-10-01',
		reason:
			"October 2025 quarterly version. Date WRITTEN from Shopify's version calendar. It is the version the " +
			'backend connector pinned when it was written, before both pins moved to 2026-01.',
	},
	'2026-01': {
		published: '2026-01-01',
		sunset: '2027-01-01',
		reason:
			"January 2026 quarterly version. Date WRITTEN from Shopify's version calendar. It was the version both " +
			'this app and the backend pinned until the backend moved to 2026-07 on 2026-10-04 and this app followed.',
	},
	'2026-04': {
		published: '2026-04-01',
		sunset: '2027-04-01',
		reason:
			"April 2026 quarterly version. Date WRITTEN from Shopify's version calendar. Listed ahead of time so that " +
			'raising the pin when the freshness warning fires does not also require editing this file in the same change.',
	},
	'2026-07': {
		published: '2026-07-01',
		sunset: '2027-07-01',
		reason:
			"July 2026 quarterly version. Date WRITTEN from Shopify's version calendar. Same entry as the backend " +
			'calendar. This is the version both this app and the backend pin today (DEFAULT_ADMIN_API_VERSION, ' +
			'integrations.shopify.admin_api_version).',
	},
	'2026-10': {
		published: '2026-10-01',
		sunset: '2027-10-01',
		reason:
			"October 2026 quarterly version. Date WRITTEN from Shopify's version calendar. NOT present in the backend " +
			'calendar as measured on 2026-12-02: pinning this app here is fine, pinning the backend here would make it ' +
			'refuse to start until its own append-only catalogue is extended.',
	},
};

/**
 * Does the catalogue know this version?
 *
 * STRICT comparison of the whole string. There are no equivalences: `2025-10` and
 * `2025-1` are not the same version, and treating them as one would invent a
 * correspondence Shopify does not declare.
 */
export function knowsApiVersion(version: string): boolean {
	return Object.prototype.hasOwnProperty.call(ADMIN_API_VERSION_CALENDAR, version);
}

/**
 * ISO date the version stops being supported.
 *
 * THROWS on a version the catalogue does not list, rather than returning
 * `undefined` or assuming a year: an `undefined` would force every caller to
 * decide what "I do not know" means, and the caller that decided "carry on
 * anyway" would be exactly the one emitting against an expired version.
 *
 * @throws {UnknownApiVersion} when the version is not listed here.
 */
export function sunsetOf(version: string): string {
	return entryOf(version).sunset;
}

/**
 * ISO date the version was published.
 *
 * @throws {UnknownApiVersion} when the version is not listed here.
 */
export function publishedOn(version: string): string {
	return entryOf(version).published;
}

/** Every listed version, in the order they are written. */
export function knownApiVersions(): readonly string[] {
	return Object.keys(ADMIN_API_VERSION_CALENDAR);
}

/**
 * The whole entry, or refuse.
 *
 * @throws {UnknownApiVersion} when the version is not listed here.
 */
function entryOf(version: string): AdminApiVersionEntry {
	const entry = ADMIN_API_VERSION_CALENDAR[version];

	if (entry === undefined) {
		throw new UnknownApiVersion(version);
	}

	return entry;
}
