import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { loadConfig, type EnvironmentSource } from '../src/config/env.js';
import { ConfigurationIncomplete } from '../src/contract/errors.js';
import { REQUESTED_SCOPES } from '../src/contract/constants.js';

const KEY = 'a'.repeat(64);

/**
 * A permission this app deliberately does NOT request.
 *
 * Used to build a declared set with one permission too many. `REQUESTED_SCOPES`
 * names it as deliberately excluded — it is the permission of apps that ARE the
 * fulfilment service assigned to a fulfilment order, which Factuarea is not — so
 * it stays outside the frozen set however that set grows, and the "one too many"
 * case keeps meaning what it says.
 */
const UNREQUESTED_SCOPE = 'write_assigned_fulfillment_orders';

function testEnv(overrides: Record<string, string | undefined> = {}): EnvironmentSource {
	return {
		APP_ENV: 'test',
		SHOPIFY_CREDENTIALS_ENVIRONMENT: 'test',
		SHOPIFY_CLIENT_ID: 'client-id-value',
		SHOPIFY_CLIENT_SECRET: 'client-secret-value',
		SHOPIFY_SCOPES: REQUESTED_SCOPES.join(','),
		SHOPIFY_ADMIN_API_VERSION: '2026-01',
		APP_URL: 'https://shopify-test.example.com',
		PORT: '8080',
		SESSION_ENCRYPTION_KEY: KEY,
		SESSION_STORE_DIR: '/var/lib/factuarea-shopify-app/sessions',
		FACTUAREA_BASE_URL: 'https://staging.factuarea.example',
		...overrides,
	};
}

function productionEnv(overrides: Record<string, string | undefined> = {}): EnvironmentSource {
	return testEnv({
		APP_ENV: 'production',
		SHOPIFY_CREDENTIALS_ENVIRONMENT: 'production',
		APP_URL: 'https://shopify.factuarea.com',
		FACTUAREA_BASE_URL: 'https://app.factuarea.com',
		...overrides,
	});
}

function refusal(source: EnvironmentSource): ConfigurationIncomplete {
	try {
		loadConfig(source);
	} catch (error) {
		assert.ok(error instanceof ConfigurationIncomplete, 'expected ConfigurationIncomplete');
		return error;
	}

	throw new assert.AssertionError({ message: 'expected loadConfig to refuse this configuration' });
}

test('a complete test configuration starts', () => {
	const config = loadConfig(testEnv());

	assert.equal(config.environment, 'test');
	assert.equal(config.port, 8080);
	assert.equal(config.adminApiVersion, '2026-01');
	assert.deepEqual([...config.requestedScopes], [...REQUESTED_SCOPES]);
	assert.equal(config.appUrl, 'https://shopify-test.example.com');
	assert.equal(config.sessionEncryptionKey, KEY);
});

test('a complete production configuration starts', () => {
	const config = loadConfig(productionEnv());

	assert.equal(config.environment, 'production');
	assert.equal(config.factuareaBaseUrl, 'https://app.factuarea.com');
});

test('a trailing slash is removed from every base URL', () => {
	const config = loadConfig(testEnv({ APP_URL: 'https://shopify-test.example.com/' }));

	assert.equal(config.appUrl, 'https://shopify-test.example.com');
});

test('PORT may be omitted and falls back to the declared default', () => {
	assert.equal(loadConfig(testEnv({ PORT: undefined })).port, 8080);
});

test('SHOPIFY_ADMIN_API_VERSION may be omitted and falls back to the frozen pin', () => {
	assert.equal(loadConfig(testEnv({ SHOPIFY_ADMIN_API_VERSION: undefined })).adminApiVersion, '2026-01');
});

for (const key of [
	'APP_ENV',
	'SHOPIFY_CREDENTIALS_ENVIRONMENT',
	'SHOPIFY_CLIENT_ID',
	'SHOPIFY_CLIENT_SECRET',
	'SHOPIFY_SCOPES',
	'APP_URL',
	'SESSION_ENCRYPTION_KEY',
	'SESSION_STORE_DIR',
	'FACTUAREA_BASE_URL',
]) {
	test(`a missing ${key} refuses startup and names the key`, () => {
		const error = refusal(testEnv({ [key]: undefined }));

		assert.equal(error.key, key);
		assert.match(error.message, new RegExp(key));
	});

	test(`a blank ${key} refuses startup and names the key`, () => {
		assert.equal(refusal(testEnv({ [key]: '   ' })).key, key);
	});
}

test('a value still holding the .env.example placeholder refuses startup and names the key', () => {
	const error = refusal(testEnv({ SHOPIFY_CLIENT_SECRET: 'replace-me-with-the-shopify-application-client-secret' }));

	assert.equal(error.key, 'SHOPIFY_CLIENT_SECRET');
	assert.match(error.message, /placeholder/);
});

test('a test environment carrying production credentials refuses startup and names the key', () => {
	const error = refusal(testEnv({ SHOPIFY_CREDENTIALS_ENVIRONMENT: 'production' }));

	assert.equal(error.key, 'SHOPIFY_CREDENTIALS_ENVIRONMENT');
	assert.match(error.message, /SHOPIFY_CREDENTIALS_ENVIRONMENT/);
	assert.match(error.message, /APP_ENV/);
});

test('a production environment carrying test credentials refuses startup and names the key', () => {
	assert.equal(refusal(productionEnv({ SHOPIFY_CREDENTIALS_ENVIRONMENT: 'test' })).key, 'SHOPIFY_CREDENTIALS_ENVIRONMENT');
});

test('a test deployment pointed at production Factuarea refuses startup and names the key', () => {
	const error = refusal(testEnv({ FACTUAREA_BASE_URL: 'https://app.factuarea.com' }));

	assert.equal(error.key, 'FACTUAREA_BASE_URL');
});

test('a test deployment served from a production Factuarea host refuses startup and names the key', () => {
	assert.equal(refusal(testEnv({ APP_URL: 'https://api.factuarea.com' })).key, 'APP_URL');
});

test('a production deployment pointed at a non-production Factuarea refuses startup', () => {
	assert.equal(refusal(productionEnv({ FACTUAREA_BASE_URL: 'https://staging.factuarea.example' })).key, 'FACTUAREA_BASE_URL');
});

test('a production deployment on http refuses startup and names the key', () => {
	assert.equal(refusal(productionEnv({ APP_URL: 'http://shopify.factuarea.com' })).key, 'APP_URL');
});

test('a production deployment on a local host refuses startup and names the key', () => {
	assert.equal(refusal(productionEnv({ APP_URL: 'https://localhost:8080' })).key, 'APP_URL');
	assert.equal(refusal(productionEnv({ APP_URL: 'https://192.168.1.10' })).key, 'APP_URL');
	assert.equal(refusal(productionEnv({ APP_URL: 'https://app.internal' })).key, 'APP_URL');
});

test('a production session store inside a temporary directory refuses startup', () => {
	assert.equal(refusal(productionEnv({ SESSION_STORE_DIR: '/tmp/sessions' })).key, 'SESSION_STORE_DIR');
});

test('a test session store inside a temporary directory is allowed', () => {
	assert.equal(loadConfig(testEnv({ SESSION_STORE_DIR: '/tmp/sessions' })).sessionStoreDir, '/tmp/sessions');
});

test('an unknown environment name refuses startup', () => {
	assert.equal(refusal(testEnv({ APP_ENV: 'staging' })).key, 'APP_ENV');
});

test('a scope set that differs from the frozen list refuses startup and names the key', () => {
	// Both cases are derived from the frozen set so that widening the set does not
	// quietly turn either of them into the set itself. The key declares what the
	// app REQUESTS, not what a store happens to have granted, so one permission
	// short and one permission too many are equally a broken deployment.
	const tooFew = REQUESTED_SCOPES.slice(0, -1).join(',');
	const tooMany = [...REQUESTED_SCOPES, UNREQUESTED_SCOPE].join(',');

	assert.equal(refusal(testEnv({ SHOPIFY_SCOPES: tooFew })).key, 'SHOPIFY_SCOPES');
	assert.equal(refusal(testEnv({ SHOPIFY_SCOPES: tooMany })).key, 'SHOPIFY_SCOPES');
});

test('the frozen scope list is accepted in any order and with surrounding spaces', () => {
	// Reversed rather than hand-shuffled: whatever the frozen set becomes, the
	// declaration is guaranteed to arrive in an order that is not the declared one.
	const outOfOrder = [...REQUESTED_SCOPES].reverse().join(' , ');

	const config = loadConfig(testEnv({ SHOPIFY_SCOPES: ` ${outOfOrder} ` }));

	assert.deepEqual([...config.requestedScopes], [...REQUESTED_SCOPES]);
});

/* -------------------------------------------------------------------------- */
/* The example file, which is the one a human actually copies                   */
/* -------------------------------------------------------------------------- */

/**
 * The repository root, found by walking up until `package.json` appears.
 *
 * The same technique the gate suites use, and for the same reason: this file runs
 * from `dist/test/` after a build and from `test/` in an editor, and
 * `.env.example` sits at the root either way.
 */
function repositoryRoot(): string {
	let directory = path.dirname(fileURLToPath(import.meta.url));

	for (let depth = 0; depth < 8; depth += 1) {
		if (existsSync(path.join(directory, 'package.json'))) {
			return directory;
		}

		const parent = path.dirname(directory);

		if (parent === directory) {
			break;
		}

		directory = parent;
	}

	assert.fail('cannot locate the repository root: no package.json above this test file');
}

/**
 * Every declaration of `key` in `.env.example`, as raw values, in file order.
 *
 * Returned as a LIST rather than as the one value, because a key declared twice
 * is itself the finding: an operator sourcing the file gets the last one, and a
 * stale first declaration would sit above it looking authoritative.
 */
function exampleDeclarations(key: string): string[] {
	const text = readFileSync(path.join(repositoryRoot(), '.env.example'), 'utf8');
	const values: string[] = [];

	for (const line of text.split(/\r?\n/)) {
		const trimmed = line.trim();

		if (trimmed.startsWith('#') || !trimmed.startsWith(`${key}=`)) {
			continue;
		}

		values.push(trimmed.slice(key.length + 1).trim());
	}

	return values;
}

/**
 * `.env.example` is the third place the permission set is written down in this
 * package, and until now it was compared with nothing.
 *
 * Every other test in this file builds its environment FROM `REQUESTED_SCOPES`,
 * so the file on disk could have said anything at all and this suite would have
 * stayed green — and `src/config/env.ts` accepts the set in any order, so even a
 * deployment built from a shuffled example would start. The example is not a
 * deployment, though: it is a document an operator copies, and what they copy is
 * a sequence. A shuffled one teaches them an order that contradicts
 * `shopify.app.toml`, `src/contract/constants.ts` and the connector's
 * `REQUIRED_SCOPES`, all three of which are compared by name AND by order.
 *
 * So the set is asserted twice over: as a set, which is what startup enforces,
 * and as a sequence, which is what a human transcribes.
 */
test('the SHOPIFY_SCOPES of .env.example is declared exactly once', () => {
	assert.deepEqual(
		exampleDeclarations('SHOPIFY_SCOPES').length,
		1,
		'.env.example must declare SHOPIFY_SCOPES once: a second declaration silently wins over the first',
	);
});

test('the SHOPIFY_SCOPES of .env.example is the frozen set, in the frozen order', () => {
	const [declared] = exampleDeclarations('SHOPIFY_SCOPES');

	assert.ok(declared !== undefined, '.env.example declares no SHOPIFY_SCOPES');

	const listed = declared
		.split(',')
		.map((scope) => scope.trim())
		.filter((scope) => scope !== '');

	assert.deepEqual(
		listed,
		[...REQUESTED_SCOPES],
		'.env.example and src/contract/constants.ts declare different permissions, or the same ones in a ' +
			'different order. The example is what an operator copies into a real .env, and the order is what ' +
			'shopify.app.toml and ShopifyOAuthAdapter::REQUIRED_SCOPES are both written against.',
	);
});

test('the example value is one a real deployment would actually start with', () => {
	// The other half of "it is the file a human copies": the value has to survive
	// `loadConfig`, not merely look right. A trailing comma, a stray space or a
	// permission spelled with a hyphen would pass the comparison above as text and
	// refuse startup naming this key.
	const [declared] = exampleDeclarations('SHOPIFY_SCOPES');

	assert.ok(declared !== undefined);
	assert.deepEqual([...loadConfig(testEnv({ SHOPIFY_SCOPES: declared })).requestedScopes], [...REQUESTED_SCOPES]);
});

test('a malformed API version refuses startup and names the key', () => {
	assert.equal(refusal(testEnv({ SHOPIFY_ADMIN_API_VERSION: '2026-1' })).key, 'SHOPIFY_ADMIN_API_VERSION');
	assert.equal(refusal(testEnv({ SHOPIFY_ADMIN_API_VERSION: 'unstable' })).key, 'SHOPIFY_ADMIN_API_VERSION');
});

test('a session key that is not 32 bytes of hexadecimal refuses startup', () => {
	assert.equal(refusal(testEnv({ SESSION_ENCRYPTION_KEY: 'A'.repeat(64) })).key, 'SESSION_ENCRYPTION_KEY');
	assert.equal(refusal(testEnv({ SESSION_ENCRYPTION_KEY: 'a'.repeat(63) })).key, 'SESSION_ENCRYPTION_KEY');
});

test('a relative session store directory refuses startup', () => {
	assert.equal(refusal(testEnv({ SESSION_STORE_DIR: 'sessions' })).key, 'SESSION_STORE_DIR');
});

test('a base URL that is not absolute refuses startup', () => {
	assert.equal(refusal(testEnv({ APP_URL: 'shopify-test.example.com' })).key, 'APP_URL');
});

test('a base URL carrying a query string refuses startup', () => {
	assert.equal(refusal(testEnv({ APP_URL: 'https://shopify-test.example.com/?a=1' })).key, 'APP_URL');
});

test('a non-numeric port refuses startup', () => {
	assert.equal(refusal(testEnv({ PORT: 'eighty' })).key, 'PORT');
	assert.equal(refusal(testEnv({ PORT: '70000' })).key, 'PORT');
});
