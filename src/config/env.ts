import { isAbsolute, normalize } from 'node:path';
import { tmpdir } from 'node:os';

import {
	ADMIN_API_VERSION_PATTERN,
	DEFAULT_ADMIN_API_VERSION,
	REQUESTED_SCOPES,
} from '../contract/constants.js';
import { ConfigurationIncomplete } from '../contract/errors.js';

/**
 * The environment of this app, read once and validated before anything runs.
 *
 * Two rules govern this module, and both come from failures that are expensive
 * precisely because they are quiet:
 *
 *  1. STARTING HALF-CONFIGURED IS WORSE THAN NOT STARTING. An app that boots
 *     without a session encryption key stores tokens it cannot protect; one that
 *     boots without a client secret rejects every webhook Shopify sends and, after
 *     eight consecutive failures in four hours, Shopify deletes the store's
 *     subscriptions. Every key is therefore validated here, at startup, and a
 *     problem raises `ConfigurationIncomplete` naming the KEY — never the value,
 *     because half of them are secrets and the rest are useless to see echoed.
 *
 *  2. A TEST DEPLOYMENT MUST NOT BE ABLE TO REACH PRODUCTION. Separating test
 *     from production environments is one of the seven points the Shopify
 *     Protected Customer Data (Level 2) review asks this app to demonstrate, and
 *     the dossier answer is only as good as the check behind it. `assertEnvironmentSeparation`
 *     below is that check; its reasoning is written where it is implemented.
 *
 * Nothing in this module touches the network or the filesystem: it reads a plain
 * string map and returns a value. That is what lets the whole of it be tested
 * without a container, and it is why `loadConfig` takes its source as a parameter
 * instead of reaching for `process.env` itself.
 */

/** Closed set of environments this app knows. */
export const APP_ENVIRONMENTS = ['test', 'production'] as const;

/** One of the two environments above. */
export type AppEnvironment = (typeof APP_ENVIRONMENTS)[number];

/**
 * Prefix every placeholder in `.env.example` starts with.
 *
 * It exists so "the operator copied the example and forgot a value" is a
 * mechanical check rather than a guess. Any value still beginning with it stops
 * startup naming its key, which is a far better outcome than an app that runs
 * with `replace-me-with-...` as its encryption key.
 */
export const PLACEHOLDER_PREFIX = 'replace-me';

/**
 * Hosts that are production Factuarea.
 *
 * Enumerated, never matched by suffix. A suffix rule (`endsWith('factuarea.com')`)
 * would bless every future subdomain — including a staging one somebody points at
 * the production database — which is the pattern-instead-of-a-list mistake this
 * project treats as a defect wherever it appears.
 */
export const PRODUCTION_FACTUAREA_HOSTS = [
	'factuarea.com',
	'www.factuarea.com',
	'app.factuarea.com',
	'api.factuarea.com',
] as const;

/** Default TCP port when `PORT` says nothing. */
export const DEFAULT_PORT = 8080;

/** Session encryption key shape: 32 bytes, lowercase hexadecimal. */
const SESSION_KEY_PATTERN = /^[0-9a-f]{64}$/;

/**
 * Host names that only ever mean "this machine" or "a development machine".
 *
 * Enumerated for the same reason as the production hosts above, and used only to
 * refuse them in `production`: the App Store review checks a live public URL with
 * a valid certificate, so a production deployment pointing at a tunnel or at
 * localhost is a configuration that cannot pass and should not start.
 */
const NON_PUBLIC_HOSTS = ['localhost', '127.0.0.1', '::1', '0.0.0.0'] as const;

/** Suffixes that mean the same thing as the hosts above. */
const NON_PUBLIC_HOST_SUFFIXES = ['.local', '.localhost', '.test', '.internal'] as const;

/** Validated environment of this app. */
export interface AppConfig {
	/** `test` or `production`. Selects which half of the separation checks apply. */
	readonly environment: AppEnvironment;
	/** Public base URL of this app, without a trailing slash. */
	readonly appUrl: string;
	/** TCP port to listen on. */
	readonly port: number;
	/** Client id of the one Shopify application. */
	readonly shopifyClientId: string;
	/** Client secret of the same application. Signs webhooks, browser requests and session tokens. */
	readonly shopifyClientSecret: string;
	/**
	 * Permissions requested at authorisation. Always exactly `REQUESTED_SCOPES`:
	 * two to read the material an invoice is made of and five to write what the
	 * platform publishes back into the store. `SHOPIFY_SCOPES` declares the same
	 * set so a deployment can be read without opening the source; it is validated
	 * against the frozen list and never trusted over it, so this field carries the
	 * frozen list itself rather than whatever the environment happened to say.
	 */
	readonly requestedScopes: readonly string[];
	/** Pinned Admin API version, `YYYY-MM`. */
	readonly adminApiVersion: string;
	/** 64 lowercase hexadecimal characters. Decoded by the encryption module, not here. */
	readonly sessionEncryptionKey: string;
	/** Absolute path of the directory holding encrypted store sessions. */
	readonly sessionStoreDir: string;
	/** Base URL of the Factuarea instance accounts are linked against, without a trailing slash. */
	readonly factuareaBaseUrl: string;
}

/** A plain string map, which is all `process.env` is to this module. */
export type EnvironmentSource = Readonly<Record<string, string | undefined>>;

/**
 * Read and validate the whole environment, or refuse to start.
 *
 * @param source Defaults to `process.env`; injected in tests so no test needs a real environment.
 * @throws ConfigurationIncomplete naming the first key that is missing, malformed, still a placeholder, or inconsistent with the declared environment.
 */
export function loadConfig(source: EnvironmentSource = process.env): AppConfig {
	const environment = readEnvironment(source, 'APP_ENV');
	const credentialsEnvironment = readEnvironment(source, 'SHOPIFY_CREDENTIALS_ENVIRONMENT');

	const shopifyClientId = readRequired(source, 'SHOPIFY_CLIENT_ID');
	const shopifyClientSecret = readRequired(source, 'SHOPIFY_CLIENT_SECRET');
	const requestedScopes = readScopes(source, 'SHOPIFY_SCOPES');
	const adminApiVersion = readApiVersion(source, 'SHOPIFY_ADMIN_API_VERSION');

	const appUrl = readBaseUrl(source, 'APP_URL');
	const port = readPort(source, 'PORT');

	const sessionEncryptionKey = readSessionKey(source, 'SESSION_ENCRYPTION_KEY');
	const sessionStoreDir = readDirectory(source, 'SESSION_STORE_DIR');

	const factuareaBaseUrl = readBaseUrl(source, 'FACTUAREA_BASE_URL');

	assertEnvironmentSeparation({
		environment,
		credentialsEnvironment,
		appUrl,
		factuareaBaseUrl,
		sessionStoreDir,
	});

	return {
		environment,
		appUrl,
		port,
		shopifyClientId,
		shopifyClientSecret,
		requestedScopes,
		adminApiVersion,
		sessionEncryptionKey,
		sessionStoreDir,
		factuareaBaseUrl,
	};
}

/**
 * Refuse a configuration that mixes a test environment with production
 * credentials, or a production environment with test surroundings.
 *
 * WHY THIS EXISTS AT ALL, and why it is not documentation. "Test and production
 * environments are separated" is one of the seven points the Shopify Protected
 * Customer Data (Level 2) review asks the app to demonstrate, and the dossier
 * (`docs/PROTECTED-CUSTOMER-DATA.md`) answers it by pointing here. An assurance
 * that is only a sentence in a document is an assurance nobody can fail.
 *
 * WHY THE CREDENTIALS CARRY THEIR OWN DECLARATION. The mistake that actually
 * happens is not exotic: somebody copies a production `.env` onto a test machine
 * and flips `APP_ENV` to `test`. The credentials do not change when `APP_ENV`
 * does, and nothing in a client id or a client secret says which application it
 * belongs to — they are opaque strings. So the operator declares it, in
 * `SHOPIFY_CREDENTIALS_ENVIRONMENT`, right next to the credentials it describes,
 * and the two declarations have to agree. It costs one line in the environment
 * and it turns an invisible mix-up into a startup that stops and names the key.
 *
 * WHY THE URL CHECKS RUN IN BOTH DIRECTIONS. The credential declaration catches
 * a copied `.env`; it does not catch a hand-assembled one. So the surroundings
 * are checked too, and the two directions are not the same risk:
 *
 *   - in `test`, neither this app's public URL nor the Factuarea base URL may be
 *     a production Factuarea host. This is the direction that protects real
 *     merchant data: a test deployment must not be able to reach production.
 *   - in `production`, both URLs must be `https:` on a publicly resolvable host,
 *     the Factuarea base URL must be a production host, and the session store
 *     must not sit in a temporary directory. A production deployment pointing at
 *     a tunnel, at `http:` or at `/tmp` cannot pass the App Store review anyway,
 *     and a store that loses its session on reboot is a merchant who silently
 *     stops being able to open the app.
 *
 * @throws ConfigurationIncomplete naming the key that is wrong.
 */
function assertEnvironmentSeparation(input: {
	environment: AppEnvironment;
	credentialsEnvironment: AppEnvironment;
	appUrl: string;
	factuareaBaseUrl: string;
	sessionStoreDir: string;
}): void {
	if (input.credentialsEnvironment !== input.environment) {
		throw new ConfigurationIncomplete(
			'SHOPIFY_CREDENTIALS_ENVIRONMENT',
			`declares "${input.credentialsEnvironment}" while APP_ENV declares "${input.environment}", so this ` +
				'deployment would run against the Shopify application of the other environment. The two must match: ' +
				'either point SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET at the application of this environment and ' +
				'set this key to match, or correct APP_ENV.',
		);
	}

	const appHost = hostOf(input.appUrl);
	const factuareaHost = hostOf(input.factuareaBaseUrl);

	if (input.environment === 'test') {
		if (isProductionFactuareaHost(factuareaHost)) {
			throw new ConfigurationIncomplete(
				'FACTUAREA_BASE_URL',
				`points at the production Factuarea host "${factuareaHost}" while APP_ENV declares "test", so this ` +
					'test deployment would link merchant accounts against production data. Point it at the test or ' +
					'staging Factuarea instance, or set APP_ENV to production if this really is the production ' +
					'deployment.',
			);
		}

		if (isProductionFactuareaHost(appHost)) {
			throw new ConfigurationIncomplete(
				'APP_URL',
				`is served from the production Factuarea host "${appHost}" while APP_ENV declares "test". Give the ` +
					'test deployment its own public address, or set APP_ENV to production.',
			);
		}

		return;
	}

	assertPublicHttps('APP_URL', input.appUrl);
	assertPublicHttps('FACTUAREA_BASE_URL', input.factuareaBaseUrl);

	if (!isProductionFactuareaHost(factuareaHost)) {
		throw new ConfigurationIncomplete(
			'FACTUAREA_BASE_URL',
			`points at "${factuareaHost}", which is not a production Factuarea host, while APP_ENV declares ` +
				'"production". A production deployment that links accounts against a staging instance issues nothing ' +
				'and reports no error. Point it at the production Factuarea address, or set APP_ENV to test.',
		);
	}

	const storeDir = normalize(input.sessionStoreDir);
	const temporaryRoots = [normalize(tmpdir()), '/tmp', '/var/tmp', '/private/tmp'];

	if (temporaryRoots.some((root) => storeDir === root || storeDir.startsWith(`${root}/`))) {
		throw new ConfigurationIncomplete(
			'SESSION_STORE_DIR',
			'points inside a temporary directory while APP_ENV declares "production". Store sessions there are ' +
				'erased on reboot, and a store whose session disappears stops being able to open the app without ' +
				'anything reporting a failure. Point it at a durable directory that survives restarts and is backed ' +
				'up with the rest of production.',
		);
	}
}

/** `https:` on a host that resolves on the public internet, or refuse. */
function assertPublicHttps(key: string, value: string): void {
	const url = new URL(value);

	if (url.protocol !== 'https:') {
		throw new ConfigurationIncomplete(
			key,
			`uses the "${url.protocol}" scheme while APP_ENV declares "production". Shopify requires a live HTTPS ` +
				'address with a valid certificate, and store access tokens must never travel in the clear. Use an ' +
				'https:// address.',
		);
	}

	if (isNonPublicHost(url.hostname)) {
		throw new ConfigurationIncomplete(
			key,
			`points at "${url.hostname}", which is a local or development host, while APP_ENV declares "production". ` +
				'Shopify has to be able to reach this address from the internet to deliver webhooks and to review the ' +
				'app. Use the public address of this deployment.',
		);
	}
}

/** Whether a host is one of the enumerated production Factuarea hosts. */
function isProductionFactuareaHost(host: string): boolean {
	return (PRODUCTION_FACTUAREA_HOSTS as readonly string[]).includes(host);
}

/** Whether a host only ever means "this machine" or "a development machine". */
function isNonPublicHost(host: string): boolean {
	if ((NON_PUBLIC_HOSTS as readonly string[]).includes(host)) {
		return true;
	}

	if (NON_PUBLIC_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
		return true;
	}

	// Private IPv4 ranges, checked by shape rather than resolved: this runs at
	// startup and must not depend on DNS being reachable.
	return /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
}

/** Host of an already validated base URL. */
function hostOf(value: string): string {
	return new URL(value).hostname;
}

/** A present, non-blank, non-placeholder value, or refuse. */
function readRequired(source: EnvironmentSource, key: string): string {
	const raw = source[key];

	if (raw === undefined || raw.trim() === '') {
		throw new ConfigurationIncomplete(key, 'is not set, and this app cannot run without it.');
	}

	const value = raw.trim();

	if (value.startsWith(PLACEHOLDER_PREFIX)) {
		throw new ConfigurationIncomplete(
			key,
			`still holds the placeholder from .env.example ("${PLACEHOLDER_PREFIX}…"), so it was copied and never ` +
				'filled in.',
		);
	}

	return value;
}

/** One of the two declared environments, or refuse. */
function readEnvironment(source: EnvironmentSource, key: string): AppEnvironment {
	const value = readRequired(source, key);

	if (!(APP_ENVIRONMENTS as readonly string[]).includes(value)) {
		throw new ConfigurationIncomplete(
			key,
			`is "${value}", which is not one of the two environments this app knows (${APP_ENVIRONMENTS.join(', ')}).`,
		);
	}

	return value as AppEnvironment;
}

/**
 * The requested permissions, which must be exactly the frozen list.
 *
 * The key exists so a deployment can be READ without opening the source, not so
 * it can be changed: both authorisation legs run against the same Shopify
 * application, and a set that differs from `REQUESTED_SCOPES` makes the second
 * leg ask the merchant for consent again. Order is irrelevant — Shopify treats
 * the list as a set — so it is compared as one, after removing duplicates.
 *
 * EQUALITY, NOT CONTAINMENT, and the distinction earns its place now that the set
 * is no longer read-only. What a store GRANTED is compared by containment, because
 * a store may have authorised more than the app asks for and refusing a perfectly
 * usable token would be absurd. This key is not a grant: it declares what the app
 * REQUESTS, and requesting anything other than the frozen set is a broken
 * deployment rather than a wider or narrower one. A superset accepted here would
 * let an operator quietly ask a merchant for permissions no mutation justifies; a
 * subset would let one ask for less than the outbound lane writes with, and that
 * failure surfaces as a shipment that never appears in the merchant's order
 * instead of as anything anybody sees at startup.
 *
 * The refusal names the DIFFERENCE before it prints the two sets. With seven
 * permissions, the longest of them thirty-eight characters, two comma-separated
 * runs buried in a sentence are something an operator has to diff by eye, and the
 * one thing they need — which permission is missing, which one is not ours — is
 * exactly what gets lost in the reading.
 */
function readScopes(source: EnvironmentSource, key: string): readonly string[] {
	const declared = readRequired(source, key)
		.split(',')
		.map((scope) => scope.trim())
		.filter((scope) => scope !== '');

	const expected: readonly string[] = [...REQUESTED_SCOPES].sort();
	const actual = [...new Set(declared)].sort();

	if (actual.length !== expected.length || actual.some((scope, index) => scope !== expected[index])) {
		const missing = expected.filter((scope) => !actual.includes(scope));
		const unexpected = actual.filter((scope) => !expected.includes(scope));
		const difference: string[] = [];

		if (missing.length > 0) {
			difference.push(`it is missing "${missing.join(',')}"`);
		}

		if (unexpected.length > 0) {
			difference.push(`it declares "${unexpected.join(',')}", which this app does not request`);
		}

		throw new ConfigurationIncomplete(
			key,
			`does not declare the permission set this app is built to request: ${difference.join(', and ')}. It ` +
				`declares "${declared.join(',')}"; the set this app requests is "${REQUESTED_SCOPES.join(',')}", ` +
				'which is the same set the Factuarea backend requests. Both authorisation legs run against the same ' +
				'Shopify application, so a set that differs here either shows the merchant a second consent screen ' +
				'when the backend authorises or leaves the backend holding a credential that cannot publish what it ' +
				'was asked to publish. Set this key to the set above, and if the app really needs different ' +
				'permissions, change src/contract/constants.ts, the backend adapter and shopify.app.toml together.',
		);
	}

	return [...REQUESTED_SCOPES];
}

/** A `YYYY-MM` version, defaulting to the frozen pin. Calendar membership is checked elsewhere. */
function readApiVersion(source: EnvironmentSource, key: string): string {
	const raw = source[key];

	if (raw === undefined || raw.trim() === '') {
		return DEFAULT_ADMIN_API_VERSION;
	}

	const value = raw.trim();

	if (!ADMIN_API_VERSION_PATTERN.test(value)) {
		throw new ConfigurationIncomplete(
			key,
			`is "${value}", which is not a Shopify Admin API version. Versions are quarterly and written YYYY-MM, ` +
				`for example "${DEFAULT_ADMIN_API_VERSION}".`,
		);
	}

	return value;
}

/** An absolute `http:`/`https:` base URL, returned without a trailing slash. */
function readBaseUrl(source: EnvironmentSource, key: string): string {
	const value = readRequired(source, key);

	let url: URL;

	try {
		url = new URL(value);
	} catch {
		throw new ConfigurationIncomplete(
			key,
			`is "${value}", which is not an absolute URL. Write it with its scheme and host, for example ` +
				'https://shopify.factuarea.com, and without a trailing slash.',
		);
	}

	if (url.protocol !== 'https:' && url.protocol !== 'http:') {
		throw new ConfigurationIncomplete(
			key,
			`uses the "${url.protocol}" scheme. Only http:// (development only) and https:// are usable here.`,
		);
	}

	if (url.search !== '' || url.hash !== '') {
		throw new ConfigurationIncomplete(
			key,
			'carries a query string or a fragment. It is a base address that other URLs are built from, so it must ' +
				'be scheme, host, optional port and optional path only.',
		);
	}

	const path = url.pathname.replace(/\/+$/, '');

	return `${url.origin}${path}`;
}

/** A TCP port, defaulting to `DEFAULT_PORT`. */
function readPort(source: EnvironmentSource, key: string): number {
	const raw = source[key];

	if (raw === undefined || raw.trim() === '') {
		return DEFAULT_PORT;
	}

	const value = Number(raw.trim());

	if (!Number.isInteger(value) || value < 1 || value > 65535) {
		throw new ConfigurationIncomplete(
			key,
			`is "${raw.trim()}", which is not a TCP port. Use a whole number between 1 and 65535, or leave it unset ` +
				`to listen on ${DEFAULT_PORT}.`,
		);
	}

	return value;
}

/** 32 bytes of key material as lowercase hexadecimal, or refuse. */
function readSessionKey(source: EnvironmentSource, key: string): string {
	const value = readRequired(source, key);

	if (!SESSION_KEY_PATTERN.test(value)) {
		throw new ConfigurationIncomplete(
			key,
			'is not 64 lowercase hexadecimal characters (32 bytes of key material). Generate one per environment ' +
				'with: node -e "console.log(require(\'node:crypto\').randomBytes(32).toString(\'hex\'))". Test and ' +
				'production must not share a value.',
		);
	}

	return value;
}

/** An absolute directory path, or refuse. */
function readDirectory(source: EnvironmentSource, key: string): string {
	const value = readRequired(source, key);

	if (!isAbsolute(value)) {
		throw new ConfigurationIncomplete(
			key,
			`is "${value}", which is a relative path. It would resolve differently depending on the working ` +
				'directory the app happens to start in, so give it an absolute path.',
		);
	}

	return normalize(value.replace(/\/+$/, '')) || '/';
}
