import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkManifest, formatFinding, parseToml } from '../scripts/check-app-manifest.mjs';
import {
	DEFAULT_ADMIN_API_VERSION,
	REQUESTED_SCOPES,
	ROUTES,
	WEBHOOK_TOPICS,
} from '../src/contract/constants.js';

/**
 * The self-check of the app manifest coherence gate.
 *
 * The gate compares `shopify.app.toml` with the frozen constants on three points
 * Shopify acts on: the permissions the install screen asks for, the Admin API
 * version a webhook body is serialised with, and the address EVERY notice it
 * sends is delivered to. Nothing in the platform makes those two agree, so the
 * gate is the only thing that does — which means a gate that never goes red is
 * indistinguishable from no gate at all.
 *
 * So every case here is a REFERENCE MANIFEST built on purpose: one coherent, and
 * one per point with exactly one thing moved. The manifests are written as text
 * into a temporary directory rather than kept as fixtures, because a fixture
 * under `test/` would be a second manifest in the repository and the day someone
 * pointed the gate at the wrong one it would still be green.
 *
 * The third point used to be "the three compliance addresses". The two
 * application-lifecycle notices — `app/uninstalled`, which has been declared on
 * both sides since the app was written, and `app/scopes_update`, which arrives
 * with the write permissions — were compared by nobody, so a path renamed on one
 * side only would have been delivered to a 404 with this suite still green. The
 * cases below therefore move each of the five addresses in turn, and both
 * directions of the comparison: an address the code serves that the manifest
 * does not declare, and a topic the manifest declares that the code does not
 * serve.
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

/**
 * The scratch directory, resolved through any symbolic link on the way.
 *
 * `realpathSync` is not decoration: on macOS `tmpdir()` is `/var/folders/…`,
 * which is a link to `/private/var/folders/…`. A script SPAWNED from the
 * unresolved path sees `import.meta.url` resolved and `process.argv[1]`
 * unresolved, decides it is not the entry point, and exits 0 having run nothing
 * — which would read here as "the gate passed" for a case that asserts it fails.
 */
const WORKSPACE = realpathSync(mkdtempSync(path.join(tmpdir(), 'factuarea-shopify-manifest-')));
after(() => {
	rmSync(WORKSPACE, { recursive: true, force: true });
});

/**
 * The three frozen values, with the address map spelled out BY HAND rather than
 * derived from the gate's own loader.
 *
 * The duplication is the test. If the gate learned to read the topic map from
 * somewhere else — or went back to reading only the compliance subset — a suite
 * that reused its derivation would keep passing while the gate compared less
 * than it claims. The one thing that is imported is the constants module itself,
 * so that a scope or a topic added to the code without a manifest entry breaks
 * this suite too.
 */
const CONSTANTS = {
	requestedScopes: [...REQUESTED_SCOPES],
	adminApiVersion: DEFAULT_ADMIN_API_VERSION,
	webhookPaths: {
		'customers/data_request': ROUTES.customersDataRequest,
		'customers/redact': ROUTES.customersRedact,
		'shop/redact': ROUTES.shopRedact,
		'app/uninstalled': ROUTES.appUninstalled,
		'app/scopes_update': ROUTES.appScopesUpdate,
	},
} as const;

/** What the green line has to be able to claim. Derived, never written down. */
const ADDRESS_COUNT = Object.keys(CONSTANTS.webhookPaths).length;
const POINT_COUNT = ADDRESS_COUNT + 2;

/**
 * A permission this app does NOT request, used by the "only in the manifest"
 * case so that it cannot rot into a permission the set later acquired — which is
 * exactly what happened when that case hard-coded `write_products` and the
 * contract then asked for it.
 *
 * `read_products` is the one `design.md` D1 discards by name: the catalogue push
 * writes, and writing products carries the read it needs, so asking for it would
 * be asking for more than the app uses.
 */
const UNREQUESTED_SCOPE: string = 'read_products';

test('the address map this suite hand-writes is the whole set the contract freezes', () => {
	// Guards the duplication above in BOTH directions: a sixth topic added to the
	// contract fails here instead of going silently unchecked, and a topic this
	// map invents fails here instead of being asserted against nothing.
	assert.deepEqual(CONSTANTS.webhookPaths, { ...WEBHOOK_TOPICS });
	assert.equal(ADDRESS_COUNT, 5, 'the app declares five signed webhook addresses');
});

test('the permission this suite treats as unrequested really is not in the set', () => {
	assert.ok(
		!CONSTANTS.requestedScopes.some((scope) => scope === UNREQUESTED_SCOPE),
		`${UNREQUESTED_SCOPE} is in REQUESTED_SCOPES now, so it can no longer stand for "the manifest ` +
			'asks for something the code does not". Pick another permission the app deliberately does not request.',
	);
});

interface ManifestOverrides {
	readonly scopes?: string;
	readonly apiVersion?: string;
	readonly dataRequestUri?: string;
	readonly redactUri?: string;
	readonly shopRedactUri?: string;
	readonly omitShopRedact?: boolean;
	readonly uninstalledUri?: string;
	readonly omitUninstalled?: boolean;
	readonly scopesUpdateUri?: string;
	readonly omitScopesUpdate?: boolean;
}

/**
 * Builds a Shopify CLI 3.x manifest, coherent by default.
 *
 * Everything the gate reads is derived from the frozen constants, so "coherent"
 * cannot rot into "coherent with what this file happened to say in 2026". The
 * two keys the format uses are both produced: `compliance_topics` for the three
 * mandatory notices and `topics` for the two lifecycle ones, which is the pair
 * the gate has to read to see all five.
 */
function manifestText(overrides: ManifestOverrides = {}): string {
	const scopes = overrides.scopes ?? CONSTANTS.requestedScopes.join(',');
	const apiVersion = overrides.apiVersion ?? CONSTANTS.adminApiVersion;
	const subscription = (key: string, topic: string, uri: string): string =>
		['', '  [[webhooks.subscriptions]]', `  ${key} = [ "${topic}" ]`, `  uri = "${uri}"`].join('\n');
	const compliance = (topic: string, uri: string): string =>
		subscription('compliance_topics', topic, uri);
	const lifecycle = (topic: string, uri: string): string => subscription('topics', topic, uri);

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
		compliance('customers/data_request', overrides.dataRequestUri ?? ROUTES.customersDataRequest),
		compliance('customers/redact', overrides.redactUri ?? ROUTES.customersRedact),
	];
	if (overrides.omitShopRedact !== true) {
		lines.push(compliance('shop/redact', overrides.shopRedactUri ?? ROUTES.shopRedact));
	}
	if (overrides.omitUninstalled !== true) {
		lines.push(lifecycle('app/uninstalled', overrides.uninstalledUri ?? ROUTES.appUninstalled));
	}
	if (overrides.omitScopesUpdate !== true) {
		lines.push(lifecycle('app/scopes_update', overrides.scopesUpdateUri ?? ROUTES.appScopesUpdate));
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

test('the command line exits 0 on a coherent manifest and counts what it checked', () => {
	// This is also the only case that exercises the gate's own derivation of the
	// frozen values from the compiled build: the pure function is fed the
	// hand-written map above, the child process is not fed anything.
	//
	// The count is asserted, and asserted as a DERIVED number, because it is the
	// only thing in the log that says how much the gate compared. Narrowing the
	// comparison back to the three compliance addresses would print "5 points
	// checked ... 3 webhook addresses" and fail here.
	const { status, stdout, stderr } = runGate(writeManifest(manifestText()));

	assert.equal(status, 0, `the gate exited ${String(status)} on a coherent manifest: ${stdout}${stderr}`);
	assert.match(
		stdout,
		new RegExp(
			`${POINT_COUNT} points checked \\(requested permissions, Admin API version, ` +
				`${ADDRESS_COUNT} webhook addresses\\), 0 divergences`,
		),
	);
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

test('an absolute uri is accepted on a lifecycle subscription too', () => {
	const findings = checkManifest(
		writeManifest(
			manifestText({ uninstalledUri: `https://shopify-app.factuarea.com${ROUTES.appUninstalled}` }),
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
		writeManifest(
			manifestText({ scopes: `${CONSTANTS.requestedScopes.join(',')},${UNREQUESTED_SCOPE}` }),
		),
		CONSTANTS,
	);

	assert.equal(findings.length, 1);
	const finding = divergenceAt(findings, 0);
	assert.equal(finding.point, `access_scopes.scopes["${UNREQUESTED_SCOPE}"]`);
	assert.equal(finding.manifest, UNREQUESTED_SCOPE);
	assert.equal(finding.code, '(absent)');
	assert.equal(
		formatFinding(finding, 'shopify.app.toml'),
		`access_scopes.scopes["${UNREQUESTED_SCOPE}"]: ${UNREQUESTED_SCOPE} ≠ (absent) ` +
			'(shopify.app.toml ↔ src/contract/constants.ts)',
	);
});

test('a permission present only in the code is reported in the other direction', () => {
	const [first] = CONSTANTS.requestedScopes;
	assert.ok(first !== undefined, 'the contract declares at least one scope');

	const findings = checkManifest(writeManifest(manifestText({ scopes: first })), CONSTANTS);
	const missing = CONSTANTS.requestedScopes.filter((scope) => scope !== first);

	// One line per permission, which is what keeps the message legible now that
	// the set is seven and not two: the reader gets the names that differ, never
	// two seven-item lists to diff by eye.
	assert.equal(findings.length, missing.length);
	for (const [index, scope] of missing.entries()) {
		const finding = divergenceAt(findings, index);
		assert.equal(finding.point, `access_scopes.scopes["${scope}"]`);
		assert.equal(finding.manifest, '(absent)');
		assert.equal(finding.code, scope);
	}
});

test('the same permissions in another order are reported, naming both sequences', () => {
	// Membership was the only thing compared, and `shopify.app.toml` promises more
	// than membership: it says the set is written "in the SAME ORDER as the
	// constant", and the third site — `ShopifyOAuthAdapter::REQUIRED_SCOPES` in the
	// Factuarea monorepo — is compared by its own unit test BY NAME AND BY ORDER. A
	// manifest that carried the same seven permissions shuffled satisfied every
	// membership check in this suite while breaking a promise two other files rely
	// on, and nothing anywhere said so.
	const shuffled = [...CONSTANTS.requestedScopes].reverse();
	const findings = checkManifest(writeManifest(manifestText({ scopes: shuffled.join(',') })), CONSTANTS);

	assert.equal(findings.length, 1, 'a pure reordering is ONE finding, not seven membership findings');
	const finding = divergenceAt(findings, 0);
	assert.equal(finding.point, 'access_scopes.scopes (order)');
	assert.equal(finding.manifest, shuffled.join(','));
	assert.equal(finding.code, CONSTANTS.requestedScopes.join(','));
	assert.equal(
		formatFinding(finding, 'shopify.app.toml'),
		`access_scopes.scopes (order): ${shuffled.join(',')} ≠ ${CONSTANTS.requestedScopes.join(',')} ` +
			'(shopify.app.toml ↔ src/contract/constants.ts)',
	);
});

test('an order finding is NOT added on top of a membership one', () => {
	// The order comparison only runs once the two sides hold the same permissions.
	// A manifest missing one is already reported by name, and a second line saying
	// "and the order differs" would be noise about a sequence that cannot match
	// while an element is absent — which is how a gate teaches its readers to skim
	// its output.
	const short = CONSTANTS.requestedScopes.slice(0, -1);
	const findings = checkManifest(writeManifest(manifestText({ scopes: short.join(',') })), CONSTANTS);

	assert.equal(findings.length, 1);
	assert.equal(divergenceAt(findings, 0).point, `access_scopes.scopes["${CONSTANTS.requestedScopes.at(-1)}"]`);
});

test('the command line exits 1 on a reordered set and prints both sequences', () => {
	const shuffled = [...CONSTANTS.requestedScopes].reverse();
	const { status, stdout } = runGate(writeManifest(manifestText({ scopes: shuffled.join(',') })));

	assert.equal(status, 1, `the gate exited ${String(status)} on a reordered permission set`);
	assert.match(stdout, /access_scopes\.scopes \(order\)/);
	assert.ok(stdout.includes(shuffled.join(',')), 'the manifest sequence must be named');
	assert.ok(stdout.includes(CONSTANTS.requestedScopes.join(',')), 'the frozen sequence must be named');
	assert.match(stdout, /1 finding\(s\)/);
});

test('the REAL shopify.app.toml is coherent with the frozen constants, order included', () => {
	// Every other case in this file is a reference manifest built to be wrong. This
	// one is the subject the gate exists for, and it is the only assertion here that
	// would catch the manifest of this repository drifting — the order comparison
	// above included, which is otherwise only ever exercised against text this file
	// wrote itself.
	const { status, stdout, stderr } = runGate(path.join(ROOT, 'shopify.app.toml'));

	assert.equal(status, 0, `the repository manifest is not coherent: ${stdout}${stderr}`);
	assert.match(
		stdout,
		new RegExp(
			`${POINT_COUNT} points checked \\(requested permissions, Admin API version, ` +
				`${ADDRESS_COUNT} webhook addresses\\), 0 divergences`,
		),
		'the green line must still claim the same points: the order is part of the permissions point, not a new one',
	);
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
/* Point 3, continued — the two lifecycle addresses nobody used to compare      */
/* -------------------------------------------------------------------------- */

test('the uninstall address changed in the manifest is reported — it used to pass', () => {
	// The measured hole. `app/uninstalled` was declared on both sides from the
	// first commit and compared by neither: the gate restricted itself to the
	// compliance subset, so this exact manifest was green. A store whose
	// uninstall is delivered to a 404 keeps a session for ever and reinstalls
	// into a half-live state.
	const findings = checkManifest(
		writeManifest(manifestText({ uninstalledUri: '/webhooks/app/uninstall' })),
		CONSTANTS,
	);

	assert.equal(findings.length, 1);
	const finding = divergenceAt(findings, 0);
	assert.equal(finding.point, 'webhooks.subscriptions.uri["app/uninstalled"]');
	assert.equal(finding.manifest, '/webhooks/app/uninstall');
	assert.equal(finding.code, ROUTES.appUninstalled);
	assert.equal(
		formatFinding(finding, 'shopify.app.toml'),
		`webhooks.subscriptions.uri["app/uninstalled"]: /webhooks/app/uninstall ≠ ${ROUTES.appUninstalled} ` +
			'(shopify.app.toml ↔ src/contract/constants.ts)',
	);
});

test('the uninstall subscription missing from the manifest is reported as absent', () => {
	const findings = checkManifest(writeManifest(manifestText({ omitUninstalled: true })), CONSTANTS);

	assert.equal(findings.length, 1);
	const finding = divergenceAt(findings, 0);
	assert.equal(finding.point, 'webhooks.subscriptions.uri["app/uninstalled"]');
	assert.equal(finding.manifest, '(absent)');
	assert.equal(finding.code, ROUTES.appUninstalled);
});

test('the scope-change address changed in the manifest is reported, naming the topic', () => {
	const findings = checkManifest(
		writeManifest(manifestText({ scopesUpdateUri: '/webhooks/app/scopes-update' })),
		CONSTANTS,
	);

	assert.equal(findings.length, 1);
	const finding = divergenceAt(findings, 0);
	assert.equal(finding.point, 'webhooks.subscriptions.uri["app/scopes_update"]');
	assert.equal(finding.manifest, '/webhooks/app/scopes-update');
	assert.equal(finding.code, ROUTES.appScopesUpdate);
});

test('the scope-change subscription missing from the manifest is reported as absent', () => {
	// The fifth subscription is the one this change adds, and it is the one whose
	// absence would be invisible without the widened comparison: a merchant who
	// removes a permission would keep a live session and nothing would say so.
	const findings = checkManifest(writeManifest(manifestText({ omitScopesUpdate: true })), CONSTANTS);

	assert.equal(findings.length, 1);
	const finding = divergenceAt(findings, 0);
	assert.equal(finding.point, 'webhooks.subscriptions.uri["app/scopes_update"]');
	assert.equal(finding.manifest, '(absent)');
	assert.equal(finding.code, ROUTES.appScopesUpdate);
});

test('the command line exits 1 and prints a lifecycle address divergence', () => {
	const { status, stdout } = runGate(
		writeManifest(manifestText({ scopesUpdateUri: '/webhooks/app/scopes-update' })),
	);

	assert.equal(status, 1, `the gate exited ${String(status)} on a divergent scope-change address`);
	assert.match(stdout, /webhooks\.subscriptions\.uri\["app\/scopes_update"\]/);
	assert.match(stdout, /1 finding\(s\)/);
});

test('a non-compliance topic this app does not serve is reported, naming the key', () => {
	// Order topics belong to the Factuarea backend connector, which registers and
	// repairs them against its own address. Declared here they would create a
	// second owner for one behaviour and point deliveries at an app that does not
	// process orders — so the manifest side of the comparison has to catch them.
	const withExtra = `${manifestText()}\n  [[webhooks.subscriptions]]\n  topics = [ "orders/paid" ]\n  uri = "/webhooks/orders/paid"\n`;
	const findings = checkManifest(writeManifest(withExtra), CONSTANTS);

	assert.equal(findings.length, 1);
	const finding = divergenceAt(findings, 0);
	assert.equal(finding.point, 'webhooks.subscriptions.topics["orders/paid"]');
	assert.equal(finding.manifest, 'orders/paid');
	assert.equal(finding.code, '(absent)');
});

test('one topic subscribed twice at different addresses is reported, showing both', () => {
	const twice = `${manifestText()}\n  [[webhooks.subscriptions]]\n  topics = [ "app/uninstalled" ]\n  uri = "/webhooks/app/uninstalled-too"\n`;
	const findings = checkManifest(writeManifest(twice), CONSTANTS);

	assert.equal(findings.length, 1);
	const finding = divergenceAt(findings, 0);
	assert.equal(finding.point, 'webhooks.subscriptions.uri["app/uninstalled"]');
	assert.equal(finding.manifest, `${ROUTES.appUninstalled} + /webhooks/app/uninstalled-too`);
	assert.equal(finding.code, ROUTES.appUninstalled);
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

test('the command line exits 2 — not 1, not 0 — without the compiled constants', () => {
	// The other side of that line, and the reason the two exit codes are not
	// interchangeable: a missing manifest is a finding about the repository, a
	// missing build is the gate saying it could not run. Reporting either as the
	// other is how "I could not look" becomes "it is clean".
	//
	// The gate resolves the compiled constants relative to ITS OWN file, so the
	// honest way to stage "npm run build was skipped" is to run a copy of the
	// gate from outside the build tree. Nothing under `dist/` is touched.
	const isolated = path.join(WORKSPACE, 'no-build', 'scripts');
	mkdirSync(isolated, { recursive: true });
	const gateCopy = path.join(isolated, 'check-app-manifest.mjs');
	copyFileSync(GATE, gateCopy);

	const result = spawnSync(process.execPath, [gateCopy, writeManifest(manifestText())], {
		cwd: ROOT,
		encoding: 'utf8',
	});

	assert.equal(result.error, undefined, 'the gate copy could not be spawned');
	assert.equal(
		result.status,
		2,
		`a gate with no compiled constants exited ${String(result.status)}: ${result.stdout}${result.stderr}`,
	);
	assert.match(result.stderr, /cannot load the compiled constants/);
	assert.match(result.stderr, /npm run build/);
	assert.equal(result.stdout, '', 'nothing that reads like a clean run is printed');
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

	assert.equal(subscriptions.length, ADDRESS_COUNT);
	assert.deepEqual(subscriptions[0]?.get('compliance_topics'), ['customers/data_request']);
	assert.deepEqual(subscriptions[3]?.get('topics'), ['app/uninstalled']);
	assert.equal(subscriptions[4]?.get('uri'), ROUTES.appScopesUpdate);
});
