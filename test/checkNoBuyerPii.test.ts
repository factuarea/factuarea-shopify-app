import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { scan } from '../scripts/check-no-buyer-pii.mjs';

/**
 * The self-check of the buyer personal data gate.
 *
 * The gate carries the claim the whole Protected Customer Data (Level 2) dossier
 * rests on — "this application stores no personal data about buyers" — so a green
 * run has to mean something. It does not, on its own: a gate run only against a
 * clean repository is indistinguishable from one pointed at the wrong directory,
 * or one whose vocabulary never matches. So this suite runs it against fixtures
 * built to be opposites — a file that MUST be reported, a file that must NOT be
 * even though it names every forbidden field, and a session record with a fifth
 * field — and asserts the exit codes a CI run depends on.
 *
 * Two of the fixtures are the pair the permission expansion made necessary, and
 * they pull in opposite directions on purpose. `types-with-persisted-grant.ts`
 * keeps the granted permission set as a fifth field on the store record, which is
 * the one new way the record could grow and the thing D12 forbids; it has to go
 * red, by name. `persists-scope-identifiers.ts` writes all seven permission
 * identifiers into durable calls, which is what the honest code does when it
 * reports which permissions are missing; it has to stay green, because a
 * permission identifier is configuration text and `read_customers` is not a
 * buyer. A gate that got either one backwards would be useless in the direction
 * that matters.
 *
 * Both halves are exercised on purpose. `scan()` is used for the findings, so
 * that file, line and matched field are asserted rather than a substring of
 * stdout; the command line is spawned as a child process, because what CI
 * consumes is an exit code and a message, and neither is implied by the other.
 */

type Finding = ReturnType<typeof scan>[number];

/**
 * The repository root, found by walking up from this module until `package.json`
 * appears.
 *
 * The fixtures are resolved from there rather than relative to this file, and the
 * reason is measured rather than stylistic. `npm run build` compiles this suite
 * into `dist/test/`, and the fixtures are `.ts`, so in the compiled tree they
 * exist only as `.js` — with `removeComments: true` applied, which strips exactly
 * the comments the "names them all" fixture exists to prove are ignored. Reading
 * them from the source tree keeps the fixture that runs identical to the fixture
 * that is written, whichever tree the suite is executed from.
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
const GATE = path.join(ROOT, 'scripts', 'check-no-buyer-pii.mjs');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'buyer-pii');
const PERSISTS_BUYER_FIELD = path.join(FIXTURES, 'persists-buyer-field.ts');
const PERSISTS_NOTHING_PERSONAL = path.join(FIXTURES, 'persists-nothing-personal.ts');
const PERSISTS_SCOPE_IDENTIFIERS = path.join(FIXTURES, 'persists-scope-identifiers.ts');
const FIVE_FIELD_RECORD = path.join(FIXTURES, 'types-with-five-fields.ts');
const PERSISTED_GRANT_RECORD = path.join(FIXTURES, 'types-with-persisted-grant.ts');
const PUBLISHABLE_CODE = path.join(ROOT, 'src');
const SESSION_RECORD = path.join(ROOT, 'src', 'contract', 'types.ts');

/**
 * The 1-based line on which `needle` first appears in `filePath`.
 *
 * The expected line is derived from the fixture instead of being written as a
 * constant here, so that the assertion keeps meaning "the gate points at the
 * right line" after somebody edits the fixture, rather than "somebody remembered
 * to renumber the test".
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

function matches(findings: readonly Finding[], needle: string): Finding[] {
	return findings.filter((finding) => finding.match.includes(needle));
}

function runGate(
	sourceTarget: string,
	typesTarget: string,
): { status: number | null; stdout: string; stderr: string } {
	const result = spawnSync(process.execPath, [GATE, sourceTarget, typesTarget], { cwd: ROOT, encoding: 'utf8' });
	assert.equal(result.error, undefined, 'the gate could not be spawned');
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/* -------------------------------------------------------------------------- */
/* The fixture that must go red                                                */
/* -------------------------------------------------------------------------- */

test('the gate reports a buyer field smuggled into the record handed to the store', () => {
	const findings = scan(PERSISTS_BUYER_FIELD, SESSION_RECORD);
	const finding = at(findings, 0);

	assert.equal(finding.kind, 'buyer-field');
	assert.ok(finding.file.endsWith('persists-buyer-field.ts'), `the finding names ${finding.file}`);
	assert.equal(finding.line, lineOf(PERSISTS_BUYER_FIELD, 'email: contact,'));
	assert.equal(finding.match, 'email');
	assert.match(finding.reason, /Contact detail of a buyer/);
	assert.match(finding.context, /^put\(/);
});

test('the gate reports a buyer object serialised straight to disk', () => {
	// The nested form: the field name is not the first token after the
	// parenthesis, so a scanner that only looked at the head of the argument
	// list would report this file clean.
	const findings = scan(PERSISTS_BUYER_FIELD, SESSION_RECORD);
	const finding = at(findings, 1);

	assert.equal(finding.line, lineOf(PERSISTS_BUYER_FIELD, 'JSON.stringify({ customer })'));
	assert.equal(finding.match, 'customer');
	assert.match(finding.reason, /Identity of a buyer/);
});

test('a buyer logged beside the permission set is still reported, and the permissions are not', () => {
	// The counterpart of the green fixture, and what stops its zero from being
	// vacuous: the same call shape, the same argument list, permission
	// identifiers and a buyer in it. Exactly one of the three is a finding.
	const findings = scan(PERSISTS_BUYER_FIELD, SESSION_RECORD);
	const finding = at(findings, 2);

	assert.equal(finding.line, lineOf(PERSISTS_BUYER_FIELD, "logger?.info('grant probed'"));
	assert.equal(finding.match, 'email');
	assert.match(finding.context, /^logger\.info\(/);
	assert.equal(matches(findings, 'read_customers').length, 0);
	assert.equal(matches(findings, 'write_products').length, 0);
});

test('the fixture that must go red produces exactly the three findings it declares', () => {
	assert.equal(scan(PERSISTS_BUYER_FIELD, SESSION_RECORD).length, 3);
});

test('the command line exits 1 and prints file:line: field for the red fixture', () => {
	const expectedLine = lineOf(PERSISTS_BUYER_FIELD, 'email: contact,');
	const { status, stdout } = runGate(PERSISTS_BUYER_FIELD, SESSION_RECORD);

	assert.equal(status, 1, `the gate exited ${String(status)} on a file that persists a buyer field`);
	assert.ok(
		stdout.includes(`persists-buyer-field.ts:${expectedLine}: email`),
		`stdout does not name line ${expectedLine}:\n${stdout}`,
	);
	assert.match(stdout, /persists-buyer-field\.ts:\d+: customer/);
	assert.match(stdout, /3 finding\(s\)/);
});

/* -------------------------------------------------------------------------- */
/* The fixture that must stay green                                            */
/* -------------------------------------------------------------------------- */

test('naming every buyer field in comments and in a non-persisted constant is not a finding', () => {
	// The fixture spells the whole vocabulary out in a line comment, in a block
	// comment, in a docblock and in the very sentence the app answers a data
	// request with. All of them have to go through, or every file in this
	// repository that documents the prohibition turns the gate red and the gate
	// gets bypassed.
	assert.deepEqual(scan(PERSISTS_NOTHING_PERSONAL, SESSION_RECORD), []);
});

test('the command line exits 0 on the clean fixture and says so', () => {
	const { status, stdout } = runGate(PERSISTS_NOTHING_PERSONAL, SESSION_RECORD);

	assert.equal(status, 0, `the gate exited ${String(status)} on a file that persists nothing personal`);
	assert.match(stdout, /0 findings/);
});

test('a permission identifier inside a durable write is not a finding', () => {
	// The proposition this change adds. The set the app asks for went from two
	// read permissions to seven, and five of the seven are writes; every surface
	// added here — the permission block on the settings screen, the
	// app/scopes_update receiver, the start-up probe — has a legitimate reason to
	// write down which permissions are present and which are missing.
	//
	// `read_customers` is the hard case and the reason this test exists: a
	// substring scanner turns it into `customer` and reports the honest code. The
	// sweep matches whole identifiers, `_` is a word character, and so the token
	// is `read_customers` and nothing else. The same argument covers
	// `write_products` and `write_inventory`, whose words the vocabulary does not
	// hold at all.
	assert.deepEqual(scan(PERSISTS_SCOPE_IDENTIFIERS, SESSION_RECORD), []);
});

test('the command line exits 0 over the fixture that writes every permission identifier', () => {
	const { status, stdout } = runGate(PERSISTS_SCOPE_IDENTIFIERS, SESSION_RECORD);

	assert.equal(status, 0, `the gate exited ${String(status)} on a file that persists only permission identifiers`);
	assert.match(stdout, /0 findings/);
});

/* -------------------------------------------------------------------------- */
/* The closed session record                                                   */
/* -------------------------------------------------------------------------- */

test('a fifth field in the session record turns the gate red', () => {
	const findings = scan(PERSISTS_NOTHING_PERSONAL, FIVE_FIELD_RECORD);

	assert.equal(matches(findings, 'STORE_SESSION_FIELDS has 5 fields, expected 4').length, 1, JSON.stringify(findings));
	for (const finding of findings) {
		assert.equal(finding.kind, 'session-record');
		assert.ok(finding.file.endsWith('types-with-five-fields.ts'), `the finding names ${finding.file}`);
		assert.equal(finding.line, lineOf(FIVE_FIELD_RECORD, 'export const STORE_SESSION_FIELDS = ['));
	}
});

test('the fifth field is reported by name, and so is the count annotation that let it through', () => {
	// Three independent reports, because a fifth field really does break the
	// record in three places: the number the dossier cites, the closed list of
	// names, and the compiler-checked count that was supposed to stop it.
	const findings = scan(PERSISTS_NOTHING_PERSONAL, FIVE_FIELD_RECORD);

	assert.equal(matches(findings, '"customerEmail", which is outside the closed record').length, 1);
	assert.equal(matches(findings, 'STORE_SESSION_FIELD_COUNT is declared 5, expected 4').length, 1);
	assert.equal(findings.length, 3, JSON.stringify(findings));
});

test('the command line exits 1 and prints the types: line the dossier quotes', () => {
	const { status, stdout } = runGate(PERSISTS_NOTHING_PERSONAL, FIVE_FIELD_RECORD);

	assert.equal(status, 1, `the gate exited ${String(status)} on a record with five fields`);
	assert.match(stdout, /^types: STORE_SESSION_FIELDS has 5 fields, expected 4$/m);
	assert.match(stdout, /3 finding\(s\)/);
});

test('keeping the granted scopes on the store record turns the gate red', () => {
	// The specific fifth field this change makes tempting, and the one the
	// write-scopes design forbids by name in D12: now that it asks for seven, keeping
	// what a store granted so the screen can render it without asking is the
	// obvious next thought. It costs a record the dossier no longer describes,
	// and this is where that cost is charged.
	const findings = scan(PERSISTS_NOTHING_PERSONAL, PERSISTED_GRANT_RECORD);

	assert.equal(matches(findings, 'STORE_SESSION_FIELDS has 5 fields, expected 4').length, 1, JSON.stringify(findings));
	for (const finding of findings) {
		assert.equal(finding.kind, 'session-record');
		assert.ok(finding.file.endsWith('types-with-persisted-grant.ts'), `the finding names ${finding.file}`);
		assert.equal(finding.line, lineOf(PERSISTED_GRANT_RECORD, 'export const STORE_SESSION_FIELDS = ['));
	}
});

test('the grant is reported BY NAME, so the message says which field is the one too many', () => {
	// Naming it is the whole difference between a gate somebody can act on and a
	// gate that says the count moved. A finding that reads "5 fields, expected 4"
	// sends a reader to diff the list; one that reads `grantedScopes` sends them
	// to D12.
	const findings = scan(PERSISTS_NOTHING_PERSONAL, PERSISTED_GRANT_RECORD);

	assert.equal(matches(findings, '"grantedScopes", which is outside the closed record').length, 1);
	assert.equal(matches(findings, 'STORE_SESSION_FIELD_COUNT is declared 5, expected 4').length, 1);
	assert.equal(findings.length, 3, JSON.stringify(findings));
});

test('the command line exits 1 and prints the grant field by name', () => {
	const { status, stdout } = runGate(PERSISTS_NOTHING_PERSONAL, PERSISTED_GRANT_RECORD);

	assert.equal(status, 1, `the gate exited ${String(status)} on a record that keeps the granted scopes`);
	assert.match(stdout, /^types: STORE_SESSION_FIELDS names "grantedScopes", which is outside the closed record$/m);
	assert.match(stdout, /3 finding\(s\)/);
});

test('the real session record still holds exactly the four expected fields', () => {
	// The assertion the dossier and the customers/data_request answer both rest
	// on, made against the file that ships rather than against a copy of it.
	assert.deepEqual(scan(PERSISTS_NOTHING_PERSONAL, SESSION_RECORD), []);
});

/* -------------------------------------------------------------------------- */
/* The publishable code, which is what the gate is aimed at                     */
/* -------------------------------------------------------------------------- */

test('the publishable code persists no buyer field today', () => {
	assert.deepEqual(scan(PUBLISHABLE_CODE, SESSION_RECORD), []);
});

test('the command line exits 0 over src, which is what CI runs', () => {
	const { status, stdout } = runGate(PUBLISHABLE_CODE, SESSION_RECORD);

	assert.equal(status, 0, `the gate exited ${String(status)} over src`);
	assert.match(stdout, /0 findings/);
	assert.match(stdout, /exactly 4 session fields/);
});

/* -------------------------------------------------------------------------- */
/* Walking, and the refusal to report a blind spot as clean                     */
/* -------------------------------------------------------------------------- */

test('scanning the fixture directory finds the three writes and nothing from the other files', () => {
	// The other files are the ones that must stay quiet under a WALK rather than
	// under a single-file run: the fixture that names the whole vocabulary in
	// comments, the one that writes every permission identifier, and the two
	// record fixtures, which declare a list and call nothing.
	const findings = scan(FIXTURES, SESSION_RECORD);

	assert.equal(findings.length, 3);
	for (const finding of findings) {
		assert.ok(finding.file.endsWith('persists-buyer-field.ts'), `unexpected finding in ${finding.file}`);
	}
});

test('a path the gate cannot see is an error and never a clean run', () => {
	const missing = path.join(FIXTURES, 'there-is-no-such-directory');

	assert.throws(() => scan(missing, SESSION_RECORD), /Cannot inspect/);

	const { status, stderr } = runGate(missing, SESSION_RECORD);
	assert.equal(status, 2, 'a missing path must exit 2, not 0');
	assert.match(stderr, /no-buyer-pii gate/);
});

test('a record the gate cannot find is an error and never a clean run', () => {
	// Pointed at a file that holds no STORE_SESSION_FIELDS at all. Reporting the
	// app clean because the list could not be located is the phantom guardrail
	// this repository is built to avoid.
	assert.throws(() => scan(PERSISTS_NOTHING_PERSONAL, PERSISTS_NOTHING_PERSONAL), /Cannot find the STORE_SESSION_FIELDS/);

	const { status, stderr } = runGate(PERSISTS_NOTHING_PERSONAL, PERSISTS_NOTHING_PERSONAL);
	assert.equal(status, 2, 'an unreadable record must exit 2, not 0');
	assert.match(stderr, /STORE_SESSION_FIELDS/);
});
