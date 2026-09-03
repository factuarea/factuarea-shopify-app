import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { scan } from '../scripts/check-no-paywall.mjs';

/**
 * The self-check of the no-paywall gate.
 *
 * A gate that is only ever run against a clean repository proves nothing: it is
 * indistinguishable from a gate pointed at the wrong directory, or one whose
 * vocabulary never matches anything. So this suite runs it against fixtures built
 * to be opposites — a file that MUST be reported and one that must NOT, even
 * though both spell the forbidden vocabulary out — plus a manifest that declares a
 * price, and asserts the exit codes a CI run depends on.
 *
 * Both halves are exercised on purpose. `scan()` is used for the findings, so that
 * file, line and matched text are asserted rather than a substring of stdout; the
 * command line is spawned as a child process, because what CI consumes is an exit
 * code and a message, and neither is implied by the other.
 */

type Finding = ReturnType<typeof scan>[number];

/**
 * The repository root, found by walking up from this module until `package.json`
 * appears.
 *
 * The fixtures are resolved from there rather than relative to this file, for the
 * reason the sibling suites give: `npm run build` compiles this suite into
 * `dist/test/` with `removeComments: true`, which would strip exactly the comments
 * the "no paywall" fixture exists to prove are ignored.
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
const GATE = path.join(ROOT, 'scripts', 'check-no-paywall.mjs');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'paywall');
const PAYWALL_FIXTURE = path.join(FIXTURES, 'gated-feature.ts');
const CLEAN_FIXTURE = path.join(FIXTURES, 'no-paywall.ts');
const PRICED_MANIFEST = path.join(FIXTURES, 'manifest-with-price.toml');
const PUBLISHABLE_CODE = path.join(ROOT, 'src');
const REAL_MANIFEST = path.join(ROOT, 'shopify.app.toml');

/**
 * The 1-based line on which `needle` first appears in `filePath`.
 *
 * Derived from the fixture instead of written as a constant, so that the
 * assertion keeps meaning "the gate points at the right line" after somebody
 * edits the fixture, rather than "somebody remembered to renumber the test".
 */
function lineOf(filePath: string, needle: string): number {
	const lines = readFileSync(filePath, 'utf8').split('\n');
	const index = lines.findIndex((line) => line.includes(needle));
	if (index === -1) {
		assert.fail(`the fixture ${path.basename(filePath)} no longer contains ${needle}`);
	}
	return index + 1;
}

function matchesOf(findings: readonly Finding[]): string[] {
	return findings.map((finding) => finding.match);
}

function runGate(...args: readonly string[]): { status: number | null; stdout: string; stderr: string } {
	const result = spawnSync(process.execPath, [GATE, ...args], { cwd: ROOT, encoding: 'utf8' });
	assert.equal(result.error, undefined, 'the gate could not be spawned');
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/* -------------------------------------------------------------------------- */
/* The fixture that must go red                                                */
/* -------------------------------------------------------------------------- */

test('the gate reports the licence credential, naming file, line and match', () => {
	const findings = scan(PAYWALL_FIXTURE, REAL_MANIFEST);
	const finding = findings.find((candidate) => candidate.match === 'LICENSE_KEY');

	assert.ok(finding !== undefined, `no finding named LICENSE_KEY among ${matchesOf(findings).join(', ')}`);
	assert.ok(finding.file.endsWith('gated-feature.ts'), `the finding names ${finding.file}`);
	assert.equal(finding.line, lineOf(PAYWALL_FIXTURE, 'const LICENSE_KEY ='));
	assert.match(finding.reason, /licence key/);
});

test('the gate reports the Shopify billing mutation inside a template literal', () => {
	// The realistic form: a GraphQL document is written as a template, and a
	// scanner that split templates at their holes, or skipped literals because
	// "it is only a string", would report this file clean.
	const findings = scan(PAYWALL_FIXTURE, REAL_MANIFEST);
	const billing = findings.filter((candidate) => candidate.match === 'appSubscriptionCreate');

	assert.equal(billing.length, 2, 'both spellings of the mutation must be reported');
	assert.equal(billing[0]?.line, lineOf(PAYWALL_FIXTURE, 'mutation appSubscriptionCreate'));
	assert.match(billing[0]?.reason ?? '', /Billing API/);
});

test('the gate reports the withheld-feature sentence and the tier flag', () => {
	const matches = matchesOf(scan(PAYWALL_FIXTURE, REAL_MANIFEST));

	assert.ok(matches.includes('Upgrade to premium'), `sentence not reported: ${matches.join(', ')}`);
	assert.ok(matches.includes('unlock this'), `sentence not reported: ${matches.join(', ')}`);
	assert.ok(matches.includes('isPro'), `tier flag not reported: ${matches.join(', ')}`);
});

test('the command line exits 1 and prints file:line: match for the paywall fixture', () => {
	const expectedLine = lineOf(PAYWALL_FIXTURE, 'const LICENSE_KEY =');
	const { status, stdout } = runGate(PAYWALL_FIXTURE);

	assert.equal(status, 1, `the gate exited ${String(status)} on a file with a paywall`);
	assert.ok(
		stdout.includes(`gated-feature.ts:${expectedLine}: LICENSE_KEY`),
		`stdout does not name line ${expectedLine}:\n${stdout}`,
	);
	assert.match(stdout, /finding\(s\)/);
});

/* -------------------------------------------------------------------------- */
/* The fixture that must stay green                                            */
/* -------------------------------------------------------------------------- */

test('naming the vocabulary in comments, in a pattern and in the promise itself is not a finding', () => {
	// The fixture spells the forbidden words out in a line comment, in a block
	// comment, in a regular expression that describes an upsell, and inside the
	// three user-facing sentences that exist to promise the app is free. All of
	// them have to go through, or `src/ui/strings.ts` turns the gate red and the
	// gate gets bypassed.
	assert.deepEqual(scan(CLEAN_FIXTURE, REAL_MANIFEST), []);
});

test('the command line exits 0 on the clean fixture and says so', () => {
	const { status, stdout } = runGate(CLEAN_FIXTURE);

	assert.equal(status, 0, `the gate exited ${String(status)} on a file that only mentions the vocabulary`);
	assert.match(stdout, /0 findings/);
});

/* -------------------------------------------------------------------------- */
/* The manifest half                                                           */
/* -------------------------------------------------------------------------- */

test('a manifest with a billing table, a price and a subscription scope is reported three times', () => {
	const findings = scan(CLEAN_FIXTURE, PRICED_MANIFEST);
	const matches = matchesOf(findings);

	assert.equal(findings.length, 3, `expected three manifest findings, got: ${matches.join(', ')}`);
	assert.ok(matches.includes('[billing]'), `the billing table is not reported: ${matches.join(', ')}`);
	assert.ok(matches.includes('price'), `the price key is not reported: ${matches.join(', ')}`);
	assert.ok(
		matches.includes('read_own_subscription_contracts'),
		`the subscription scope is not reported: ${matches.join(', ')}`,
	);
	for (const finding of findings) {
		assert.equal(finding.kind, 'manifest');
		assert.ok(finding.line > 0, `${finding.match} is reported without a line`);
	}
});

test("the compliance webhook table is not read as a merchant's subscription", () => {
	// `[[webhooks.subscriptions]]` is where the three mandatory compliance
	// receivers are declared. A rule that matched the last segment of a table name
	// reported it as a charge on the first run of this gate, which would have made
	// the mandatory part of the app indistinguishable from a paywall.
	const findings = scan(CLEAN_FIXTURE, PRICED_MANIFEST);

	for (const finding of findings) {
		assert.ok(
			!finding.match.includes('webhooks'),
			`the compliance webhook table is reported as a paywall: ${finding.match}`,
		);
	}
});

test('a manifest that cannot be read is a finding and never a clean run', () => {
	const missing = path.join(FIXTURES, 'there-is-no-such-manifest.toml');
	const findings = scan(CLEAN_FIXTURE, missing);

	assert.equal(findings.length, 1);
	assert.equal(findings[0]?.kind, 'manifest-unreadable');

	const { status, stdout } = runGate(CLEAN_FIXTURE, missing);
	assert.equal(status, 1, 'an unreadable manifest must exit 1, not 0');
	assert.match(stdout, /there-is-no-such-manifest\.toml/);
});

/* -------------------------------------------------------------------------- */
/* The repository, which is what the gate is aimed at                          */
/* -------------------------------------------------------------------------- */

test('the publishable code has no paywall today and the manifest declares nothing to pay for', () => {
	assert.deepEqual(scan(PUBLISHABLE_CODE, REAL_MANIFEST), []);
});

test('the command line exits 0 over src and the real manifest, which is what CI runs', () => {
	const { status, stdout } = runGate();

	assert.equal(status, 0, `the gate exited ${String(status)} over the repository`);
	assert.match(stdout, /0 findings/);
	assert.match(stdout, /declares nothing to pay for/);
});

/* -------------------------------------------------------------------------- */
/* Walking, and the refusal to report a blind spot as clean                    */
/* -------------------------------------------------------------------------- */

test('scanning the fixture directory finds the paywall and nothing from the clean file', () => {
	const findings = scan(FIXTURES, REAL_MANIFEST);

	assert.ok(findings.length > 0, 'the fixture directory must not be reported clean');
	for (const finding of findings) {
		assert.ok(finding.file.endsWith('gated-feature.ts'), `unexpected finding in ${finding.file}`);
	}
});

test('a path the gate cannot see is an error and never a clean run', () => {
	const missing = path.join(FIXTURES, 'there-is-no-such-directory');

	assert.throws(() => scan(missing, REAL_MANIFEST), /Cannot inspect/);

	const { status, stderr } = runGate(missing);
	assert.equal(status, 2, 'a missing path must exit 2, not 0');
	assert.match(stderr, /no-paywall gate/);
});
