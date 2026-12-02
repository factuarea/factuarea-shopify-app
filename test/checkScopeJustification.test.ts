import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkScopeJustification, formatFinding } from '../scripts/check-scope-justification.mjs';
import { REQUESTED_SCOPES } from '../src/contract/constants.js';
import * as COHERENT from './fixtures/scope-justification/coherent-constants.js';
import * as UNATTRIBUTED from './fixtures/scope-justification/justification-without-consumer.js';
import * as ORPHAN from './fixtures/scope-justification/orphan-justification.js';
import * as UNJUSTIFIED from './fixtures/scope-justification/scope-without-justification.js';

/**
 * The self-check of the scope justification gate.
 *
 * This gate is what replaced an invariant instead of deleting it. The repository
 * used to assert that every requested permission began with `read_`; the write
 * scopes this change requests make that impossible to keep, and a defence that is
 * merely removed leaves the repository weaker than it was. The rule that took its
 * place — never ask for anything you cannot justify — only protects the merchant
 * for as long as it goes red, so every case below is a set of constants built on
 * purpose to break one half of it.
 *
 * Both halves are exercised, for the reason the sibling suites give. The pure
 * function is used for the findings, so the kind and the permission are asserted
 * rather than a substring of stdout; the command line is spawned, because what CI
 * consumes is an exit code, and an exit code is not implied by a returned array.
 * The three exit codes matter separately here: 0 and 1 are the gate's verdict, and
 * 2 is the gate saying it could not reach one — which must never be reported as a
 * clean run.
 */

type Finding = ReturnType<typeof checkScopeJustification>[number];

/**
 * The repository root, found by walking up from this module until `package.json`
 * appears — the same technique the sibling gates' suites use, and for the same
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
const GATE = path.join(ROOT, 'scripts', 'check-scope-justification.mjs');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'scope-justification');

const COHERENT_CONSTANTS = path.join(FIXTURES, 'coherent-constants.js');
const UNJUSTIFIED_CONSTANTS = path.join(FIXTURES, 'scope-without-justification.js');
const ORPHAN_CONSTANTS = path.join(FIXTURES, 'orphan-justification.js');
const UNATTRIBUTED_CONSTANTS = path.join(FIXTURES, 'justification-without-consumer.js');
const COMPLETE_DOSSIER = path.join(FIXTURES, 'dossier-complete.md');
const SHORT_DOSSIER = path.join(FIXTURES, 'dossier-missing-a-permission.md');

/** The permission the red fixtures all move, so the assertions can name it once. */
const MOVED = 'write_orders';

/**
 * Feeds one fixture module to the pure function, in the shape the gate builds
 * from the compiled constants.
 */
function constantsOf(fixture: {
	readonly REQUESTED_SCOPES: readonly string[];
	readonly SCOPE_JUSTIFICATIONS: Readonly<Record<string, unknown>>;
}): { requestedScopes: readonly string[]; justifications: Readonly<Record<string, unknown>> } {
	return { requestedScopes: fixture.REQUESTED_SCOPES, justifications: fixture.SCOPE_JUSTIFICATIONS };
}

function dossierText(file: string): string {
	return readFileSync(file, 'utf8');
}

function at(findings: readonly Finding[], index: number): Finding {
	const finding = findings[index];
	if (finding === undefined) {
		assert.fail(`expected a finding at index ${index}, but the gate reported ${findings.length}`);
	}
	return finding;
}

function runGate(
	dossierPath: string,
	constantsPath: string,
): { status: number | null; stdout: string; stderr: string } {
	const result = spawnSync(process.execPath, [GATE, dossierPath, constantsPath], {
		cwd: ROOT,
		encoding: 'utf8',
	});
	assert.equal(result.error, undefined, 'the gate could not be spawned');
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/* -------------------------------------------------------------------------- */
/* The fixture set is the real one                                             */
/* -------------------------------------------------------------------------- */

test('the coherent fixture declares the permission set the contract freezes', () => {
	// The duplication is the test. Without it the fixtures would slowly become a
	// description of the app as it was when they were written, and a gate proved
	// only against an imaginary permission set proves nothing about this one. An
	// eighth permission fails here, which is where somebody decides whether these
	// fixtures grow with it.
	assert.deepEqual([...COHERENT.REQUESTED_SCOPES], [...REQUESTED_SCOPES]);
});

test('every red fixture moves exactly one permission, and it is the one the assertions name', () => {
	assert.ok(COHERENT.REQUESTED_SCOPES.includes(MOVED), `${MOVED} is not in the coherent fixture`);
	assert.ok(
		!Object.hasOwn(UNJUSTIFIED.SCOPE_JUSTIFICATIONS, MOVED),
		`${MOVED} still has a justification in the unjustified fixture`,
	);
	assert.ok(
		!ORPHAN.REQUESTED_SCOPES.includes(MOVED),
		`${MOVED} is still requested in the orphan fixture`,
	);
});

/* -------------------------------------------------------------------------- */
/* Coherent constants and a dossier that enumerates them                       */
/* -------------------------------------------------------------------------- */

test('coherent constants and a complete dossier produce no findings', () => {
	assert.deepEqual(
		checkScopeJustification(constantsOf(COHERENT), dossierText(COMPLETE_DOSSIER)),
		[],
	);
});

test('the command line exits 0 on them and says how many permissions it checked', () => {
	const { status, stdout, stderr } = runGate(COMPLETE_DOSSIER, COHERENT_CONSTANTS);

	assert.equal(status, 0, `the gate exited ${String(status)} on coherent input: ${stdout}${stderr}`);
	assert.match(stdout, /7 permissions checked/);
});

/* -------------------------------------------------------------------------- */
/* A permission with no justification                                          */
/* -------------------------------------------------------------------------- */

test('a requested permission with no justification is reported, naming it', () => {
	const findings = checkScopeJustification(constantsOf(UNJUSTIFIED), dossierText(COMPLETE_DOSSIER));

	assert.equal(findings.length, 1);
	const finding = at(findings, 0);
	assert.equal(finding.kind, 'unjustified-scope');
	assert.equal(finding.scope, MOVED);
	assert.match(
		formatFinding(finding, 'src/contract/constants.ts', 'docs/PROTECTED-CUSTOMER-DATA.md'),
		/write_orders is requested and has no justification/,
	);
});

test('the command line exits 1 on a permission with no justification and names it', () => {
	const { status, stdout } = runGate(COMPLETE_DOSSIER, UNJUSTIFIED_CONSTANTS);

	assert.equal(status, 1, `an unjustified permission exited ${String(status)}`);
	assert.match(stdout, /write_orders is requested and has no justification/);
	assert.match(stdout, /1 finding\(s\)/);
});

test('an entry that is not an object at all counts as no justification', () => {
	// The compiled module carries no types, so "the entry is there" is not the
	// same statement as "the entry is an entry".
	const findings = checkScopeJustification(
		{ requestedScopes: ['read_orders'], justifications: { read_orders: 'see the design document' } },
		dossierText(COMPLETE_DOSSIER),
	);

	assert.equal(findings.length, 1);
	assert.equal(at(findings, 0).kind, 'unjustified-scope');
});

test('an entry whose reason is blank is not a justification either', () => {
	const findings = checkScopeJustification(
		{
			requestedScopes: ['read_orders'],
			justifications: { read_orders: { reason: '  ', exercisedBy: 'the Factuarea backend connector' } },
		},
		dossierText(COMPLETE_DOSSIER),
	);

	assert.equal(findings.length, 1);
	const finding = at(findings, 0);
	assert.equal(finding.kind, 'unreasoned-scope');
	assert.match(
		formatFinding(finding, 'src/contract/constants.ts', 'docs/PROTECTED-CUSTOMER-DATA.md'),
		/says nothing about what it is for/,
	);
});

/* -------------------------------------------------------------------------- */
/* A justification with no permission left                                     */
/* -------------------------------------------------------------------------- */

test('a justification that matches no requested permission is reported, naming the entry', () => {
	const findings = checkScopeJustification(constantsOf(ORPHAN), dossierText(COMPLETE_DOSSIER));

	assert.equal(findings.length, 1);
	const finding = at(findings, 0);
	assert.equal(finding.kind, 'orphan-justification');
	assert.equal(finding.scope, MOVED);
	assert.match(
		formatFinding(finding, 'src/contract/constants.ts', 'docs/PROTECTED-CUSTOMER-DATA.md'),
		/write_orders is justified and not requested/,
	);
});

test('the command line exits 1 on an orphan justification and names the entry', () => {
	const { status, stdout } = runGate(COMPLETE_DOSSIER, ORPHAN_CONSTANTS);

	assert.equal(status, 1, `an orphan justification exited ${String(status)}`);
	assert.match(stdout, /write_orders is justified and not requested/);
	assert.match(stdout, /1 finding\(s\)/);
});

/* -------------------------------------------------------------------------- */
/* A justification that never says who exercises the permission                */
/* -------------------------------------------------------------------------- */

test('a justification with a blank consumer is reported, naming the permission', () => {
	const findings = checkScopeJustification(constantsOf(UNATTRIBUTED), dossierText(COMPLETE_DOSSIER));

	assert.equal(findings.length, 1);
	const finding = at(findings, 0);
	assert.equal(finding.kind, 'unattributed-scope');
	assert.equal(finding.scope, MOVED);
	assert.match(
		formatFinding(finding, 'src/contract/constants.ts', 'docs/PROTECTED-CUSTOMER-DATA.md'),
		/does not say who exercises it/,
	);
});

test('the command line exits 1 on a justification with no consumer and names the permission', () => {
	const { status, stdout } = runGate(COMPLETE_DOSSIER, UNATTRIBUTED_CONSTANTS);

	assert.equal(status, 1, `a justification with no consumer exited ${String(status)}`);
	assert.match(stdout, /write_orders/);
	assert.match(stdout, /does not say who exercises it/);
});

test('a justification with no consumer FIELD is the same finding as a blank one', () => {
	const findings = checkScopeJustification(
		{
			requestedScopes: ['read_orders'],
			justifications: { read_orders: { reason: 'the material an invoice is made of' } },
		},
		dossierText(COMPLETE_DOSSIER),
	);

	assert.equal(findings.length, 1);
	assert.equal(at(findings, 0).kind, 'unattributed-scope');
});

/* -------------------------------------------------------------------------- */
/* A dossier that is one permission short                                      */
/* -------------------------------------------------------------------------- */

test('a permission the dossier does not enumerate is reported, naming it', () => {
	const findings = checkScopeJustification(constantsOf(COHERENT), dossierText(SHORT_DOSSIER));

	assert.equal(findings.length, 1);
	const finding = at(findings, 0);
	assert.equal(finding.kind, 'absent-from-dossier');
	assert.equal(finding.scope, MOVED);
	assert.match(
		formatFinding(finding, 'src/contract/constants.ts', 'docs/PROTECTED-CUSTOMER-DATA.md'),
		/write_orders is requested and never named under "## 1\. Data minimization"/,
	);
});

test('the command line exits 1 on a dossier one permission short and names it', () => {
	const { status, stdout } = runGate(SHORT_DOSSIER, COHERENT_CONSTANTS);

	assert.equal(status, 1, `a dossier one permission short exited ${String(status)}`);
	assert.match(stdout, /write_orders is requested and never named/);
	assert.match(stdout, /1 finding\(s\)/);
});

test('naming the permission somewhere else in the document does not answer the question', () => {
	// The short dossier names `write_orders` under "## 2. Data retention". The
	// reviewer's question — which permissions does this app request, and who
	// exercises them — is asked of the minimization section, so an answer filed
	// under another heading is not an answer.
	const text = dossierText(SHORT_DOSSIER);

	assert.match(text, /## 2\. Data retention[\s\S]*write_orders/);
	assert.equal(at(checkScopeJustification(constantsOf(COHERENT), text), 0).kind, 'absent-from-dossier');
});

test('a permission named only inside a fenced block is not enumerated', () => {
	// A fenced block is an example, not an enumeration. If fences counted, a
	// snippet showing what the section should look like would satisfy the gate on
	// behalf of the section it describes.
	const fenced = [
		'## 1. Data minimization',
		'',
		'The app requests `read_orders`.',
		'',
		'```js',
		"export const REQUESTED_SCOPES = ['read_orders', 'write_orders'];",
		'```',
		'',
	].join('\n');

	const findings = checkScopeJustification(
		{
			requestedScopes: ['read_orders', 'write_orders'],
			justifications: {
				read_orders: { reason: 'the material an invoice is made of', exercisedBy: 'the connector' },
				write_orders: { reason: 'publishing the refund', exercisedBy: 'the connector' },
			},
		},
		fenced,
	);

	assert.equal(findings.length, 1);
	const finding = at(findings, 0);
	assert.equal(finding.kind, 'absent-from-dossier');
	assert.equal(finding.scope, MOVED);
});

test('a longer permission name does not enumerate the shorter one it contains', () => {
	// `write_orders` is not named by `write_orders_and_then_some`, and a gate that
	// matched substrings would call this document complete.
	const text = ['## 1. Data minimization', '', 'The app requests `write_orders_and_then_some`.'].join('\n');

	const findings = checkScopeJustification(
		{
			requestedScopes: ['write_orders'],
			justifications: {
				write_orders: { reason: 'publishing the refund', exercisedBy: 'the connector' },
			},
		},
		text,
	);

	assert.equal(findings.length, 1);
	assert.equal(at(findings, 0).kind, 'absent-from-dossier');
});

/* -------------------------------------------------------------------------- */
/* "I could not look" is never "it is clean"                                   */
/* -------------------------------------------------------------------------- */

test('compiled constants that are not there stop the gate with 2, never 0', () => {
	// The whole point of the third exit code. The gate reads the COMPILED module,
	// so `check:scope-justification` runs after `build` inside `verify`; when the
	// build was skipped, the honest answer is "I could not read the permissions",
	// and reporting that as a clean run is the phantom guardrail this repository
	// is built to avoid.
	const { status, stdout, stderr } = runGate(
		COMPLETE_DOSSIER,
		path.join(FIXTURES, 'there-are-no-such-constants.js'),
	);

	assert.equal(status, 2, `missing compiled constants exited ${String(status)}: ${stdout}${stderr}`);
	assert.match(stderr, /there-are-no-such-constants\.js/);
	assert.match(stderr, /npm run build/);
	assert.equal(stdout, '', 'a gate that could not run must not print a verdict on stdout');
});

test('a module that loads and exports something else stops the gate with 2', () => {
	const { status, stdout, stderr } = runGate(
		COMPLETE_DOSSIER,
		path.join(FIXTURES, 'constants-of-another-shape.js'),
	);

	assert.equal(status, 2, `constants of another shape exited ${String(status)}`);
	assert.match(stderr, /REQUESTED_SCOPES/);
	assert.match(stderr, /SCOPE_JUSTIFICATIONS/);
	assert.equal(stdout, '', 'a gate that could not run must not print a verdict on stdout');
});

test('a dossier that cannot be read stops the gate with 2', () => {
	// The line this gate draws in the other direction from its sibling, on
	// purpose: `check:dossier` owns whether the document exists and covers its
	// seven sections. Here the document is the second WITNESS, not the subject, so
	// not being able to read it means this comparison did not happen.
	const { status, stderr } = runGate(path.join(FIXTURES, 'there-is-no-such-dossier.md'), COHERENT_CONSTANTS);

	assert.equal(status, 2, `a missing dossier exited ${String(status)}`);
	assert.match(stderr, /there-is-no-such-dossier\.md/);
});

test('a dossier with no minimization section stops the gate instead of passing it', () => {
	assert.throws(
		() => checkScopeJustification(constantsOf(COHERENT), '# A document\n\n## 9. Something else\n\nNo.\n'),
		/1\. Data minimization/,
	);
});

test('the command line exits 2 on a dossier with no minimization section', () => {
	// Any readable file without the heading serves; one of this suite's own
	// fixtures keeps the case inside its own material.
	const { status, stderr } = runGate(COHERENT_CONSTANTS, COHERENT_CONSTANTS);

	assert.equal(status, 2, `a dossier without the section exited ${String(status)}`);
	assert.match(stderr, /1\. Data minimization/);
});
