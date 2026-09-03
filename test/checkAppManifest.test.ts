import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkManifest, formatFinding, parseToml } from '../scripts/check-app-manifest.mjs';
import {
	COMPLIANCE_WEBHOOK_ROUTES,
	DEFAULT_ADMIN_API_VERSION,
	REQUESTED_SCOPES,
	ROUTES,
} from '../src/contract/constants.js';

/**
 * The self-check of the app manifest coherence gate.
 *
 * The gate compares `shopify.app.toml` with the frozen constants on three points
 * Shopify acts on: the permissions the install screen asks for, the Admin API
 * version a webhook body is serialised with, and the addresses the three
 * mandatory compliance notices are delivered to. Nothing in the platform makes
 * those two agree, so the gate is the only thing that does — which means a gate
 * that never goes red is indistinguishable from no gate at all.
 *
 * So every case here is a REFERENCE MANIFEST built on purpose: one coherent, and
 * one per point with exactly one thing moved. The manifests are written as text
 * into a temporary directory rather than kept as fixtures, because a fixture
 * under `test/` would be a second manifest in the repository and the day someone
 * pointed the gate at the wrong one it would still be green.
 *
 * Both halves are exercised. `checkManifest()` is used for the findings, so the
 * point and both sides are asserted instead of a substring of stdout; the
 * command line is spawned, because what CI consumes is an exit code, and an exit
 * code is not implied by a returned array.
 */

type Finding = ReturnType<typeof checkManifest>[number];

/**
 * The repository root, found by walking up from this module until `package.json`
 * appears — the same technique the sibling gate's suite uses, and for the same
 * reason: this file runs from `dist/test/` after a build and from `test/` in an
 * editor, and the gate it spawns lives in the source tree either way.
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

const ROOT = repositoryRoot();
const GATE = path.join(ROOT, 'scripts', 'check-app-manifest.mjs');

const WORKSPACE = mkdtempSync(path.join(tmpdir(), 'factuarea-shopify-manifest-'));
after(() => {
	rmSync(WORKSPACE, { recursive: true, force: true });
});

/**
 * The three frozen values, spelled out here BY HAND rather than derived from the
 * gate's own loader.
 *
 * The duplication is the test. If the gate learned to read the compliance map
 * from somewhere else — or stopped reading it at all — a suite that reused its
 * derivation would keep passing while the gate compared nothing. The one thing
 * that is imported is the constants module itself, so that a scope added to the
 * code without a manifest entry breaks this suite too.
 */
const CONSTANTS = {
	requestedScopes: [...REQUESTED_SCOPES],
	adminApiVersion: DEFAULT_ADMIN_API_VERSION,
	compliancePaths: {
		'customers/data_request': ROUTES.customersDataRequest,
		'customers/redact': ROUTES.customersRedact,
		'shop/redact': ROUTES.shopRedact,
	},
} as const;

test('the compliance map this suite hand-writes is the set the contract freezes', () => {
	// Guards the duplication above: if a fourth compliance topic ever appears,
	// this fails here instead of leaving the new one silently unchecked.
	assert.deepEqual(
		Object.values(CONSTANTS.compliancePaths).slice().sort(),
		[...COMPLIANCE_WEBHOOK_ROUTES].sort(),
	);
});

interface ManifestOverrides {
	readonly scopes?: string;
	readonly apiVersion?: string;
	readonly dataRequestUri?: string;
	readonly redactUri?: string;
	readonly shopRedactUri?: string;
	readonly omitShopRedact?: boolean;
}

/**
 * Builds a Shopify CLI 3.x manifest, coherent by default.
 *
 * Everything the gate reads is derived from the frozen constants, so "coherent"
 * cannot rot into "coherent with what this file happened to say in 2026".
 */
function manifestText(overrides: ManifestOverrides = {}): string {
	const scopes = overrides.scopes ?? CONSTANTS.requestedScopes.join(',');
	const apiVersion = overrides.apiVersion ?? CONSTANTS.adminApiVersion;
	const subscription = (topic: string, uri: string): string =>
		[
			'',
			'  [[webhooks.subscriptions]]',
			`  compliance_topics = [ "${topic}" ]`,
			`  uri = "${uri}"`,
		].join('\n');

	const lines = [
		'# Reference manifest. Written by test/checkAppManifest.test.ts.',
		'name = "Factuarea"',
		'handle = "factuarea"',
		'client_id = "0000000000000000000000000000000000"',
		'application_url = "https://shopify-app.factuarea.com"',
		'embedded = true',
		'',
		'[access_scopes]',
		`scopes = "${scopes}"`,
		'',
		'[auth]',
		'redirect_urls = [ "https://shopify-app.factuarea.com/auth/callback" ]',
		'',
		'[webhooks]',
		`api_version = "${apiVersion}"`,
		subscription('customers/data_request', overrides.dataRequestUri ?? ROUTES.customersDataRequest),
		subscription('customers/redact', overrides.redactUri ?? ROUTES.customersRedact),
	];
	if (overrides.omitShopRedact !== true) {
		lines.push(subscription('shop/redact', overrides.shopRedactUri ?? ROUTES.shopRedact));
	}
	lines.push('');

	return lines.join('\n');
}

let manifestCounter = 0;

function writeManifest(text: string): string {
	manifestCounter += 1;
	const file = path.join(WORKSPACE, `manifest-${manifestCounter}.toml`);
	writeFileSync(file, text, 'utf8');
	return file;
}

function at(findings: readonly Finding[], index: number): Finding {
	const finding = findings[index];
	if (finding === undefined) {
		assert.fail(`expected a finding at index ${index}, but the gate reported ${findings.length}`);
	}
	return finding;
}

type Divergence = Extract<Finding, { kind: 'divergence' }>;

function divergenceAt(findings: readonly Finding[], index: number): Divergence {
	const finding = at(findings, index);
	if (finding.kind !== 'divergence') {
		assert.fail(`expected a divergence at index ${index}, got ${finding.kind}`);
	}
	return finding;
}

function runGate(manifestPath: string): { status: number | null; stdout: string; stderr: string } {
	const result = spawnSync(process.execPath, [GATE, manifestPath], { cwd: ROOT, encoding: 'utf8' });
	assert.equal(result.error, undefined, 'the gate could not be spawned');
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/* -------------------------------------------------------------------------- */
/* The coherent manifest                                                       */
/* -------------------------------------------------------------------------- */

test('a coherent manifest produces no findings', () => {
	assert.deepEqual(checkManifest(writeManifest(manifestText()), CONSTANTS), []);
});

test('the command line exits 0 on a coherent manifest and says what it checked', () => {
	// This is also the only case that exercises the gate's own derivation of the
	// three frozen values from the compiled build: the pure function is fed the
	// hand-written map above, the child process is not fed anything.
	const { status, stdout, stderr } = runGate(writeManifest(manifestText()));

	assert.equal(status, 0, `the gate exited ${String(status)} on a coherent manifest: ${stdout}${stderr}`);
	assert.match(stdout, /3 points checked, 0 divergences/);
});

test('an absolute uri is accepted when its path is the frozen one', () => {
	// The host is the deployment's public address and differs between the
	// development store and production. Comparing it would make a correct
	// manifest red everywhere but one environment.
	const findings = checkManifest(
		writeManifest(
			manifestText({ redactUri: `https://shopify-app.factuarea.com${ROUTES.customersRedact}` }),
		),
		CONSTANTS,
	);

	assert.deepEqual(findings, []);
});

test('scopes written as a TOML array are read like the comma-separated form', () => {
	const asArray = manifestText().replace(
		`scopes = "${CONSTANTS.requestedScopes.join(',')}"`,
		`scopes = [\n  "${CONSTANTS.requestedScopes.join('",\n  "')}",\n]`,
	);

	assert.deepEqual(checkManifest(writeManifest(asArray), CONSTANTS), []);
});

/* -------------------------------------------------------------------------- */
/* Point 1 — requested permissions                                             */
/* -------------------------------------------------------------------------- */

test('a permission present only in the manifest is reported, naming it and both sides', () => {
	const findings = checkManifest(
		writeManifest(manifestText({ scopes: `${CONSTANTS.requestedScopes.join(',')},write_products` })),
		CONSTANTS,
	);

	assert.equal(findings.length, 1);
	const finding = divergenceAt(findings, 0);
	assert.equal(finding.point, 'access_scopes.scopes["write_products"]');
	assert.equal(finding.manifest, 'write_products');
	assert.equal(finding.code, '(absent)');
	assert.equal(
		formatFinding(finding, 'shopify.app.toml'),
		'access_scopes.scopes["write_products"]: write_products ≠ (absent) (shopify.app.toml ↔ src/contract/constants.ts)',
	);
});

test('a permission present only in the code is reported in the other direction', () => {
	const [first] = CONSTANTS.requestedScopes;
	assert.ok(first !== undefined, 'the contract declares at least one scope');

	const findings = checkManifest(writeManifest(manifestText({ scopes: first })), CONSTANTS);
	const missing = CONSTANTS.requestedScopes.filter((scope) => scope !== first);

	assert.equal(findings.length, missing.length);
	for (const [index, scope] of missing.entries()) {
		const finding = divergenceAt(findings, index);
		assert.equal(finding.point, `access_scopes.scopes["${scope}"]`);
		assert.equal(finding.manifest, '(absent)');
		assert.equal(finding.code, scope);
	}
});

test('a manifest with no access_scopes table names the whole point once', () => {
	const withoutScopes = manifestText().replace(
		`[access_scopes]\nscopes = "${CONSTANTS.requestedScopes.join(',')}"\n`,
		'',
	);
	const findings = checkManifest(writeManifest(withoutScopes), CONSTANTS);

	assert.equal(findings.length, 1);
	const finding = divergenceAt(findings, 0);
	assert.equal(finding.point, 'access_scopes.scopes');
	assert.equal(finding.manifest, '(absent)');
	assert.equal(finding.code, CONSTANTS.requestedScopes.join(','));
});

/* -------------------------------------------------------------------------- */
/* Point 2 — the pinned Admin API version                                      */
/* -------------------------------------------------------------------------- */

test('another Admin API version is reported, naming both values', () => {
	const findings = checkManifest(writeManifest(manifestText({ apiVersion: '2025-04' })), CONSTANTS);

	assert.equal(findings.length, 1);
	const finding = divergenceAt(findings, 0);
	assert.equal(finding.point, 'webhooks.api_version');
	assert.equal(finding.manifest, '2025-04');
	assert.equal(finding.code, CONSTANTS.adminApiVersion);
});

test('the command line exits 1 and prints the version divergence', () => {
	const { status, stdout } = runGate(writeManifest(manifestText({ apiVersion: '2025-04' })));

	assert.equal(status, 1, `the gate exited ${String(status)} on a manifest pinned to another version`);
	assert.match(stdout, /webhooks\.api_version: 2025-04 ≠ /);
	assert.match(stdout, /src\/contract\/constants\.ts/);
	assert.match(stdout, /1 finding\(s\)/);
});

/* -------------------------------------------------------------------------- */
/* Point 3 — the three compliance addresses                                    */
/* -------------------------------------------------------------------------- */

test('a compliance address changed in the manifest is reported, naming the topic', () => {
	const findings = checkManifest(
		writeManifest(manifestText({ redactUri: '/webhooks/customers/redaction' })),
		CONSTANTS,
	);

	assert.equal(findings.length, 1);
	const finding = divergenceAt(findings, 0);
	assert.equal(finding.point, 'webhooks.subscriptions.uri["customers/redact"]');
	assert.equal(finding.manifest, '/webhooks/customers/redaction');
	assert.equal(finding.code, ROUTES.customersRedact);
});

test('a compliance topic the manifest never subscribes is reported as absent', () => {
	// This is the failure with the highest cost: Shopify simply never calls the
	// address, and the review reads "no 401" from a receiver that was never hit.
	const findings = checkManifest(writeManifest(manifestText({ omitShopRedact: true })), CONSTANTS);

	assert.equal(findings.length, 1);
	const finding = divergenceAt(findings, 0);
	assert.equal(finding.point, 'webhooks.subscriptions.uri["shop/redact"]');
	assert.equal(finding.manifest, '(absent)');
	assert.equal(finding.code, ROUTES.shopRedact);
});

test('a compliance subscription with no uri is reported rather than skipped', () => {
	const withoutUri = manifestText().replace(`  uri = "${ROUTES.shopRedact}"\n`, '');
	const findings = checkManifest(writeManifest(withoutUri), CONSTANTS);

	assert.equal(findings.length, 1);
	const finding = divergenceAt(findings, 0);
	assert.equal(finding.point, 'webhooks.subscriptions.uri["shop/redact"]');
	assert.equal(finding.manifest, '(no uri)');
});

test('a compliance topic this app does not serve is reported too', () => {
	const withExtra = `${manifestText()}\n  [[webhooks.subscriptions]]\n  compliance_topics = [ "customers/export" ]\n  uri = "/webhooks/customers/export"\n`;
	const findings = checkManifest(writeManifest(withExtra), CONSTANTS);

	assert.equal(findings.length, 1);
	const finding = divergenceAt(findings, 0);
	assert.equal(finding.point, 'webhooks.subscriptions.compliance_topics["customers/export"]');
	assert.equal(finding.manifest, 'customers/export');
	assert.equal(finding.code, '(absent)');
});

/* -------------------------------------------------------------------------- */
/* Task 17.2 — a manifest the gate cannot see is a failure, never a clean run   */
/* -------------------------------------------------------------------------- */

test('a manifest that does not exist is a finding and not an empty result', () => {
	const findings = checkManifest(path.join(WORKSPACE, 'there-is-no-such-manifest.toml'), CONSTANTS);

	assert.equal(findings.length, 1);
	const finding = at(findings, 0);
	assert.equal(finding.kind, 'unreadable');
	assert.match(formatFinding(finding, 'shopify.app.toml'), /cannot read shopify\.app\.toml/);
});

test('the command line exits 1 on a missing manifest and names the file', () => {
	// The whole point of 17.2: green has to mean "the manifest agrees with the
	// code". A gate that cannot see its subject and exits 0 is the phantom
	// guardrail this repository is built to avoid.
	const { status, stdout } = runGate(path.join(WORKSPACE, 'there-is-no-such-manifest.toml'));

	assert.equal(status, 1, `a missing manifest exited ${String(status)}`);
	assert.match(stdout, /cannot read .*there-is-no-such-manifest\.toml/);
	assert.match(stdout, /never reports a clean run/);
});

/* -------------------------------------------------------------------------- */
/* The TOML reader, on the two shapes that decide a finding                     */
/* -------------------------------------------------------------------------- */

test('the reader keeps a # inside a quoted value and drops a real comment', () => {
	const document = parseToml('[webhooks]\napi_version = "2026-01" # pinned\nnote = "a#b"\n');
	const table = document.tables.get('webhooks');

	assert.equal(table?.get('api_version'), '2026-01');
	assert.equal(table?.get('note'), 'a#b');
});

test('the reader collects every [[webhooks.subscriptions]] block in order', () => {
	const document = parseToml(manifestText());
	const subscriptions = document.arrayTables.get('webhooks.subscriptions') ?? [];

	assert.equal(subscriptions.length, 3);
	assert.deepEqual(subscriptions[0]?.get('compliance_topics'), ['customers/data_request']);
	assert.equal(subscriptions[2]?.get('uri'), ROUTES.shopRedact);
});
