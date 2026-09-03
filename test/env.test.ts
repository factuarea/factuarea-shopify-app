import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadConfig, type EnvironmentSource } from '../src/config/env.js';
import { ConfigurationIncomplete } from '../src/contract/errors.js';
import { REQUESTED_SCOPES } from '../src/contract/constants.js';

const KEY = 'a'.repeat(64);

function testEnv(overrides: Record<string, string | undefined> = {}): EnvironmentSource {
	return {
		APP_ENV: 'test',
		SHOPIFY_CREDENTIALS_ENVIRONMENT: 'test',
		SHOPIFY_CLIENT_ID: 'client-id-value',
		SHOPIFY_CLIENT_SECRET: 'client-secret-value',
		SHOPIFY_SCOPES: 'read_orders,read_customers',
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
	assert.equal(refusal(testEnv({ SHOPIFY_SCOPES: 'read_orders' })).key, 'SHOPIFY_SCOPES');
	assert.equal(refusal(testEnv({ SHOPIFY_SCOPES: 'read_orders,read_customers,write_orders' })).key, 'SHOPIFY_SCOPES');
});

test('the frozen scope list is accepted in any order', () => {
	const config = loadConfig(testEnv({ SHOPIFY_SCOPES: ' read_customers , read_orders ' }));

	assert.deepEqual([...config.requestedScopes], [...REQUESTED_SCOPES]);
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
