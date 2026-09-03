import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { scan } from '../scripts/check-legacy-admin-calls.mjs';

/**
 * The self-check of the legacy Admin API gate.
 *
 * A gate that is only ever run against a clean repository proves nothing: it is
 * indistinguishable from a gate pointed at the wrong directory, or one whose
 * pattern never matches anything. So this suite runs it against two fixtures
 * built to be opposites — one file that MUST be reported and one that must NOT,
 * even though both spell the forbidden path out — and asserts the exit codes a
 * CI run depends on.
 *
 * Both halves are exercised on purpose. `scan()` is used for the findings, so
 * that file, line and matched text are asserted rather than a substring of
 * stdout; the command line is spawned as a child process, because what CI
 * consumes is an exit code and a message, and neither is implied by the other.
 */

type Finding = ReturnType<typeof scan>[number];

/**
 * The repository root, found by walking up from this module until `package.json`
 * appears.
 *
 * The fixtures are resolved from there rather than relative to this file, and
 * the reason is measured rather than stylistic. `npm run build` compiles this
 * suite into `dist/test/`, and the fixtures are `.ts`, so in the compiled tree
 * they exist only as `.js` — with `removeComments: true` applied, which strips
 * exactly the comments the "mentions only" fixture exists to prove are ignored.
 * Reading them from the source tree keeps the fixture that runs identical to the
 * fixture that is written, whichever tree the suite is executed from.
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
const GATE = path.join(ROOT, 'scripts', 'check-legacy-admin-calls.mjs');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'legacy-admin-calls');
const LEGACY_FIXTURE = path.join(FIXTURES, 'legacy-call.ts');
const MENTION_FIXTURE = path.join(FIXTURES, 'only-mentions-in-comment.ts');
const PUBLISHABLE_CODE = path.join(ROOT, 'src');

/**
 * The 1-based line on which `needle` first appears in `filePath`.
 *
 * The expected line is derived from the fixture instead of being written as a
 * constant here, so that the assertion keeps meaning "the gate points at the
 * right line" after somebody edits the fixture, rather than "somebody
 * remembered to renumber the test".
 */
function lineOf(filePath: string, needle: string): number {
	const lines = readFileSync(filePath, 'utf8').split('\n');
	const index = lines.findIndex((line) => line.includes(needle));
	if (index === -1) {
		assert.fail(`the fixture ${path.basename(filePath)} no longer contains ${needle}`);
	}
	return index + 1;
}

function at(findings: readonly Finding[], index: number): Finding {
	const finding = findings[index];
	if (finding === undefined) {
		assert.fail(`expected a finding at index ${index}, but the gate reported ${findings.length}`);
	}
	return finding;
}

function runGate(target: string): { status: number | null; stdout: string; stderr: string } {
	const result = spawnSync(process.execPath, [GATE, target], { cwd: ROOT, encoding: 'utf8' });
	assert.equal(result.error, undefined, 'the gate could not be spawned');
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/* -------------------------------------------------------------------------- */
/* The fixture that must go red                                                */
/* -------------------------------------------------------------------------- */

test('the gate reports the hardcoded legacy path, naming file, line and match', () => {
	const findings = scan(LEGACY_FIXTURE);
	const finding = at(findings, 0);

	assert.ok(finding.file.endsWith('legacy-call.ts'), `the finding names ${finding.file}`);
	assert.equal(finding.line, lineOf(LEGACY_FIXTURE, "const REST_ORDERS_ENDPOINT ="));
	assert.equal(finding.match, '/admin/api/2024-01/orders.json');
});

test('the gate reports a legacy path built with the version interpolated', () => {
	// The realistic form: the version is pinned in configuration, so a real
	// legacy call would be written as a template. A scanner that split templates
	// at their holes would see `/admin/api/` and `/customers/` as harmless
	// fragments and report this file clean.
	const findings = scan(LEGACY_FIXTURE);
	const finding = at(findings, 1);

	assert.equal(finding.line, lineOf(LEGACY_FIXTURE, '/admin/api/${apiVersion}/customers/'));
	assert.equal(finding.match, '/admin/api/${apiVersion}/customers/${customerId}.json');
});

test('the fixture that must go red produces exactly the two findings it declares', () => {
	assert.equal(scan(LEGACY_FIXTURE).length, 2);
});

test('the command line exits 1 and prints file:line: match for the legacy fixture', () => {
	const expectedLine = lineOf(LEGACY_FIXTURE, "const REST_ORDERS_ENDPOINT =");
	const { status, stdout } = runGate(LEGACY_FIXTURE);

	assert.equal(status, 1, `the gate exited ${String(status)} on a file with a legacy call`);
	assert.match(stdout, /legacy-call\.ts:\d+: \/admin\/api\/2024-01\/orders\.json/);
	assert.ok(
		stdout.includes(`legacy-call.ts:${expectedLine}: /admin/api/2024-01/orders.json`),
		`stdout does not name line ${expectedLine}:\n${stdout}`,
	);
	assert.match(stdout, /2 finding\(s\)/);
});

/* -------------------------------------------------------------------------- */
/* The fixture that must stay green                                            */
/* -------------------------------------------------------------------------- */

test('naming the legacy shape in a comment is not a finding', () => {
	// The fixture spells the forbidden path out in a line comment, in a block
	// comment and in a regular expression, and holds the one allowed endpoint as
	// a literal. All four have to go through, or every document in this
	// repository that explains the prohibition turns the gate red and the gate
	// gets bypassed.
	assert.deepEqual(scan(MENTION_FIXTURE), []);
});

test('the command line exits 0 on the mentions-only fixture and says so', () => {
	const { status, stdout } = runGate(MENTION_FIXTURE);

	assert.equal(status, 0, `the gate exited ${String(status)} on a file that only mentions the shape`);
	assert.match(stdout, /0 findings/);
});

/* -------------------------------------------------------------------------- */
/* The publishable code, which is what the gate is aimed at                     */
/* -------------------------------------------------------------------------- */

test('the publishable code has no legacy Admin API call today', () => {
	assert.deepEqual(scan(PUBLISHABLE_CODE), []);
});

test('the command line exits 0 over src, which is what CI runs', () => {
	const { status, stdout } = runGate(PUBLISHABLE_CODE);

	assert.equal(status, 0, `the gate exited ${String(status)} over src`);
	assert.match(stdout, /0 findings/);
});

/* -------------------------------------------------------------------------- */
/* Walking, and the refusal to report a blind spot as clean                     */
/* -------------------------------------------------------------------------- */

test('scanning the fixture directory finds the two calls and nothing from the other file', () => {
	const findings = scan(FIXTURES);

	assert.equal(findings.length, 2);
	for (const finding of findings) {
		assert.ok(finding.file.endsWith('legacy-call.ts'), `unexpected finding in ${finding.file}`);
	}
});

test('a path the gate cannot see is an error and never a clean run', () => {
	const missing = path.join(FIXTURES, 'there-is-no-such-directory');

	assert.throws(() => scan(missing), /Cannot inspect/);

	const { status, stderr } = runGate(missing);
	assert.equal(status, 2, 'a missing path must exit 2, not 0');
	assert.match(stderr, /legacy-admin-calls gate/);
});
