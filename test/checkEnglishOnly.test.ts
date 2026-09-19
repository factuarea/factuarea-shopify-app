/**
 * Self-check of the english-only gate.
 *
 * A gate that is only ever seen green on a clean repository has not been shown
 * to be looking at anything: it could be sweeping an empty file list, or
 * matching nothing, and the run would look identical. So the two directions are
 * measured here against fixtures written for the purpose — one file per kind
 * that MUST be reported, one that MUST NOT — and the exit code is measured by
 * running the script the way `npm run check:english` runs it, as a process.
 *
 * The fixtures are read from the SOURCE tree and never from `dist/`, because
 * two of them are `.ts` files: the build compiles those away and strips their
 * comments, so the copy under `dist/` is no longer the thing the gate reads.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

import { scan } from '../scripts/check-english-only.mjs';

/**
 * The repository root, found by walking up from this file until a directory
 * holds both the package manifest and the gate.
 *
 * Written this way because this test runs from `dist/test/` after the build and
 * from `test/` when read by a human, and a hard-coded number of `..` segments
 * would be right in exactly one of the two.
 */
function repositoryRoot(): string {
	let directory = path.dirname(fileURLToPath(import.meta.url));

	for (let hop = 0; hop < 10; hop += 1) {
		const manifest = path.join(directory, 'package.json');
		const gate = path.join(directory, 'scripts', 'check-english-only.mjs');
		if (existsSync(manifest) && existsSync(gate)) {
			return directory;
		}
		const parent = path.dirname(directory);
		if (parent === directory) {
			break;
		}
		directory = parent;
	}

	throw new Error('Cannot find the repository root from the test file.');
}

const ROOT = repositoryRoot();
const GATE = path.join(ROOT, 'scripts', 'check-english-only.mjs');
const ALLOWLIST_PATH = path.join(ROOT, 'scripts', 'english-only-allowlist.json');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'english-only');

const SPANISH_MARKDOWN = path.join(FIXTURES, 'spanish.md');
const SPANISH_SOURCE = path.join(FIXTURES, 'spanish.ts');
const ENGLISH_MARKDOWN = path.join(FIXTURES, 'english.md');
const ENGLISH_SOURCE = path.join(FIXTURES, 'english.ts');

/**
 * The two kinds the scope grew by: the app manifest and the environment example.
 *
 * They are fixtured as a pair like the other two kinds, because the gate is only
 * shown to be looking at a kind when it has been seen to go red on it AND green
 * on its correct counterpart. The environment example is the interesting one:
 * its extension is in none of the gate's extension tables, so before the rule
 * that a file named on the command line is always inspected it was collected by
 * nothing and the run reported "no Spanish found" without having read a byte.
 */
const SPANISH_MANIFEST = path.join(FIXTURES, 'spanish.toml');
const ENGLISH_MANIFEST = path.join(FIXTURES, 'english.toml');
const SPANISH_ENV_EXAMPLE = path.join(FIXTURES, 'spanish.env.example');
const ENGLISH_ENV_EXAMPLE = path.join(FIXTURES, 'english.env.example');

/**
 * A module of the shape this change adds to `src/`: a security module two
 * directories deep. `src/security/grantCoverage.ts`, `src/webhooks/appScopesUpdate.ts`
 * and `src/ui/reauthorise.ts` are all reached by the same recursion, and this
 * fixture is the one place where that recursion is measured rather than assumed.
 */
const NESTED_FIXTURES = path.join(FIXTURES, 'nested');
const NESTED_SPANISH_MODULE = path.join(NESTED_FIXTURES, 'security', 'grantCoverage.ts');

/**
 * What the frozen invocation of `check:english` has to name.
 *
 * The scope of this gate is its ARGUMENT LIST and nothing else — the script
 * hardcodes no path, which is what lets it be copied unchanged into the sibling
 * repositories. That single definition lives in `package.json`, and this list is
 * what stops it being trimmed there without anybody noticing: drop a target and
 * the assertion below names the exact command that has to be restored.
 */
const REQUIRED_SCOPE_TARGETS = ['src', 'docs', 'README.md', 'shopify.app.toml', '.env.example'];
const GATE_INVOCATION_PREFIX = 'node scripts/check-english-only.mjs';
const FROZEN_INVOCATION = `${GATE_INVOCATION_PREFIX} ${REQUIRED_SCOPE_TARGETS.join(' ')}`;

/** The allowlist as it ships, so that every assertion below uses the real one. */
function realAllowlist(): Record<string, string[]> {
	return JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8')) as Record<string, string[]>;
}

/** Runs the gate as a process, the way `npm run check:english` does. */
function runGate(targets: string[]): { status: number; stdout: string; stderr: string } {
	const result = spawnSync(process.execPath, [GATE, ...targets], {
		cwd: ROOT,
		encoding: 'utf8',
	});

	return {
		status: result.status ?? -1,
		stdout: result.stdout ?? '',
		stderr: result.stderr ?? '',
	};
}

/* -------------------------------------------------------------------------- */
/* The gate goes red on the Spanish fixtures                                   */
/* -------------------------------------------------------------------------- */

test('reports the Spanish Markdown fixture, naming the file and the line', () => {
	const findings = scan([SPANISH_MARKDOWN], realAllowlist());

	assert.ok(findings.length > 0, 'the Spanish document must produce findings');

	for (const finding of findings) {
		assert.ok(finding.file.endsWith('spanish.md'), `unexpected file in a finding: ${finding.file}`);
		assert.ok(Number.isInteger(finding.line) && finding.line > 0, 'every finding names a 1-based line');
		assert.ok(finding.text.length > 0, 'every finding carries the offending string');
		assert.ok(finding.markers.length > 0, 'every finding names what matched');
	}

	// The title is line 1 and is Spanish twice over: an accented letter and two
	// enumerated words. Asserting the line number is the point of the exercise -
	// "it went red somewhere" is not what a reader of the report needs.
	const firstLine = findings.find((finding) => finding.line === 1);
	assert.ok(firstLine !== undefined, 'the Spanish title on line 1 must be reported');

	const titleMarkers = firstLine?.markers ?? [];
	assert.ok(
		titleMarkers.some((marker) => marker.startsWith('Spanish character')),
		`line 1 must report the accented letter: ${titleMarkers.join(', ')}`,
	);
	assert.ok(
		titleMarkers.some((marker) => marker.startsWith('Spanish word')),
		`line 1 must report an enumerated word: ${titleMarkers.join(', ')}`,
	);
});

test('reports the Spanish TypeScript fixture in its comment and in its literals', () => {
	const findings = scan([SPANISH_SOURCE], realAllowlist());

	assert.ok(findings.length >= 4, `expected the comment and the four literals, got ${findings.length}`);

	const reported = findings.map((finding) => finding.text);

	assert.ok(
		reported.some((text) => text.includes('Configuraci') && text.includes('tienda')),
		'the Spanish line comment must be reported',
	);
	assert.ok(
		reported.some((text) => text.includes('No se pudo conectar')),
		'the Spanish string literal must be reported',
	);
	assert.ok(
		reported.some((text) => text.startsWith('¿')),
		'the literal opening with an inverted question mark must be reported',
	);

	// The English docblock at the top of that fixture is on lines 1 to 12. A gate
	// that reported it would be reporting correct English, which is the failure
	// mode that gets a gate switched off.
	assert.equal(
		findings.filter((finding) => finding.line <= 12).length,
		0,
		'the English docblock of the Spanish fixture must not be reported',
	);
});

/* -------------------------------------------------------------------------- */
/* The gate stays green on the English fixtures                                */
/* -------------------------------------------------------------------------- */

test('passes the English fixtures, typography and links included', () => {
	const findings = scan([ENGLISH_SOURCE, ENGLISH_MARKDOWN], realAllowlist());

	assert.deepEqual(
		findings.map((finding) => `${finding.file}:${finding.line}: ${finding.text}`),
		[],
		'the English fixtures must produce no finding',
	);
});

test('the allowlist is what keeps the English fixtures green, and nothing else is', () => {
	// With NO allowlist, exactly one thing may report: the country name. If this
	// list ever grows, the English fixtures stopped being English, or the gate
	// started reporting typography.
	const findings = scan([ENGLISH_SOURCE, ENGLISH_MARKDOWN], {});

	assert.ok(findings.length > 0, 'without the allowlist the country name must report; a green run here means the sweep is inert');

	for (const finding of findings) {
		assert.ok(
			finding.text.includes('Espa'),
			`only the allowlisted country name may report without the allowlist, got: ${finding.file}:${finding.line}: ${finding.text}`,
		);
	}
});

test('code is not prose: a fenced block and an inline span are not reported', () => {
	// The fenced block of `english.md` is Spanish on purpose and must be dropped
	// whole; the paragraph after it names an inline span that is Spanish too.
	// Both are already covered by the zero-finding assertion above, so this test
	// proves they are Spanish enough to have been reported had they been prose.
	const markdown = readFileSync(ENGLISH_MARKDOWN, 'utf8');
	const fenced = markdown.split('```')[1] ?? '';

	assert.ok(fenced.includes('Configuraci'), 'the fixture must keep Spanish inside its fenced block');

	const asProse = scan([SPANISH_MARKDOWN], realAllowlist());
	assert.ok(asProse.length > 0, 'the same kind of Spanish is reported when it is prose');
});

/* -------------------------------------------------------------------------- */
/* Exit codes, measured by running the script                                  */
/* -------------------------------------------------------------------------- */

test('exits 1 on the Spanish fixtures and prints file:line', () => {
	const run = runGate([SPANISH_MARKDOWN, SPANISH_SOURCE]);

	assert.equal(run.status, 1, `expected exit 1, got ${run.status}. stderr: ${run.stderr}`);
	assert.match(run.stdout, /spanish\.md:\d+: /, 'the report names the Markdown file and a line');
	assert.match(run.stdout, /spanish\.ts:\d+: /, 'the report names the TypeScript file and a line');
	assert.match(run.stdout, /^ {4}markers: /m, 'the report names the markers under each finding');
});

test('exits 0 on the English fixtures', () => {
	const run = runGate([ENGLISH_MARKDOWN, ENGLISH_SOURCE]);

	assert.equal(run.status, 0, `expected exit 0, got ${run.status}. stdout: ${run.stdout} stderr: ${run.stderr}`);
});

test('exits 2 when it cannot run as configured, instead of reporting clean', () => {
	const noPaths = runGate([]);
	assert.equal(noPaths.status, 2, 'no paths is a misconfiguration, not a clean run');

	const missingAllowlist = runGate([ENGLISH_MARKDOWN, '--allowlist', path.join(ROOT, 'nope.json')]);
	assert.equal(missingAllowlist.status, 2, 'an allowlist that was asked for and is missing is a misconfiguration');
});

/* -------------------------------------------------------------------------- */
/* The allowlist and the header of the script                                  */
/* -------------------------------------------------------------------------- */

test('every allowlist entry is keyed by a written reason', () => {
	const allowlist = realAllowlist();
	const reasons = Object.keys(allowlist);

	assert.ok(reasons.length > 0, 'the allowlist must exist and hold at least one entry');

	for (const reason of reasons) {
		assert.ok(
			reason.trim().length >= 80,
			`the key is the reason, and a label is not a reason: "${reason.slice(0, 40)}..."`,
		);
		assert.ok(Array.isArray(allowlist[reason]), `the reason "${reason.slice(0, 40)}..." must map to a list of terms`);
	}

	assert.ok(
		reasons.some((reason) => reason.includes('EXACTLY WHAT THIS GATE EXISTS TO PREVENT')),
		'the allowlist must say in writing that moving real debt into it is what the gate exists to prevent',
	);
});

test('the gate carries no literal Spanish character, so signal (a) never reports it', () => {
	// The accented letters and the inverted marks are written as unicode escapes
	// in the gate on purpose: a file that carries the characters it hunts reports
	// ITSELF, and the fix for that would be to exempt it from its own sweep,
	// which is where a gate stops meaning anything. Signal (b) does report the
	// gate - its vocabulary is plain ASCII and spelling it in escapes would make
	// the one list that has to be re-read by hand unreadable - and that half is
	// carried by the scope, which excludes `scripts/`. This asserts the half that
	// IS carried by the source, so that typing an accent into the gate goes red.
	const findings = scan([GATE], realAllowlist());

	const characterFindings = findings.filter((finding) =>
		finding.markers.some((marker) => marker.startsWith('Spanish character')),
	);

	assert.deepEqual(
		characterFindings.map((finding) => `${finding.file}:${finding.line}: ${finding.text}`),
		[],
		'write the Spanish character as a unicode escape, the way the constants at the top of the gate do',
	);
});

test('the allowlist file is clean under its own rules', () => {
	// Its terms whiten themselves and its reasons are English, so pointing the
	// gate at it must be silent. If this goes red, a reason was written in
	// Spanish, which is the one place nobody would think to look.
	const findings = scan([ALLOWLIST_PATH], realAllowlist());

	assert.deepEqual(
		findings.map((finding) => `${finding.file}:${finding.line}: ${finding.text}`),
		[],
		'the allowlist must be readable by the gate it configures',
	);
});

test('the script says it is meant to be copied to the sibling repositories', () => {
	const source = readFileSync(GATE, 'utf8');
	// Whitespace-collapsed and the docblock markers removed, so that re-wrapping
	// the paragraph does not break the assertion. Only the header is read: the
	// note has to be where somebody opening the file lands.
	const header = source.slice(0, 2000).replace(/^\s*\*+ ?/gm, '').replace(/\s+/g, ' ');

	assert.ok(
		header.includes(
			'Designed to be copied verbatim to the sibling repositories; only the scope arguments change.',
		),
		'the portability note must be in the header of the script',
	);
});

/* -------------------------------------------------------------------------- */
/* The two kinds the scope grew by, and the rule that makes naming a file work  */
/* -------------------------------------------------------------------------- */

test('a file named on the command line is inspected whatever its extension', () => {
	// `.example` is in none of the extension tables. Before the rule this
	// asserts, naming `.env.example` collected nothing and the gate printed "no
	// Spanish found" without having opened it — "I cannot see it" reported as "it
	// is clean", which is the one outcome the exit codes of this gate exist to
	// make impossible.
	const findings = scan([SPANISH_ENV_EXAMPLE], realAllowlist());

	assert.ok(
		findings.length > 0,
		'a file named explicitly must be read; an unknown extension is not a reason to report it clean',
	);
	assert.ok(
		findings.every((finding) => finding.file.endsWith('spanish.env.example')),
		'only the named file may be reported',
	);

	const run = runGate([SPANISH_ENV_EXAMPLE]);
	assert.equal(run.status, 1, `expected exit 1, got ${run.status}. stdout: ${run.stdout} stderr: ${run.stderr}`);
});

test('the English environment example is passed with no finding', () => {
	// A fixture that does not exist is skipped with a warning and produces no
	// finding, which would make this assertion pass by absence.
	assert.ok(existsSync(ENGLISH_ENV_EXAMPLE), 'the positive fixture must exist, or this test passes by not looking');

	const findings = scan([ENGLISH_ENV_EXAMPLE], realAllowlist());

	assert.deepEqual(
		findings.map((finding) => `${finding.file}:${finding.line}: ${finding.text}`),
		[],
		'the positive half of the pair must be silent, or the negative half proves nothing',
	);
});

test('the manifest kind is swept whole, its hash comments included', () => {
	const findings = scan([SPANISH_MANIFEST], realAllowlist());

	assert.ok(findings.length >= 2, `expected the comment and the value, got ${findings.length}`);

	const reported = findings.map((finding) => finding.text);
	assert.ok(
		reported.some((text) => text.startsWith('#')),
		`a hash comment of the manifest must be reported: ${reported.join(' | ')}`,
	);
	assert.ok(
		reported.some((text) => text.includes('=')),
		`a declared value of the manifest must be reported: ${reported.join(' | ')}`,
	);
});

test('the English manifest fixture is passed with no finding', () => {
	assert.ok(existsSync(ENGLISH_MANIFEST), 'the positive fixture must exist, or this test passes by not looking');

	const findings = scan([ENGLISH_MANIFEST], realAllowlist());

	assert.deepEqual(
		findings.map((finding) => `${finding.file}:${finding.line}: ${finding.text}`),
		[],
		'an English manifest must be silent, permission identifiers and all',
	);
});

test('walking a directory still goes by extension, so the rule is about naming a file', () => {
	// The counterpart of the rule above, and the reason it is a rule about the
	// ARGUMENT and not a new extension in the tables: a walk cannot ask whether
	// an unknown extension holds prose, while somebody who types the path has
	// already answered that question.
	const findings = scan([FIXTURES], realAllowlist());
	const reportedFiles = new Set(findings.map((finding) => path.basename(finding.file)));

	assert.ok(
		!reportedFiles.has('spanish.env.example'),
		'a walked file with an unknown extension is not collected; only a named one is',
	);
	assert.ok(reportedFiles.has('spanish.toml'), 'the walk still collects the known plain-text kinds');
	assert.ok(reportedFiles.has('spanish.md'), 'the walk still collects Markdown');
	assert.ok(reportedFiles.has('spanish.ts'), 'the walk still collects sources');
});

test('the sweep reaches a module nested inside a directory of the tree it is given', () => {
	// `src/security/grantCoverage.ts`, `src/webhooks/appScopesUpdate.ts` and
	// `src/ui/reauthorise.ts` are all two levels below the `src` argument. This
	// fixture has the same shape, and a Spanish string inside it has to be
	// reported with its nested path, not merely counted.
	const findings = scan([NESTED_FIXTURES], realAllowlist());

	const nested = findings.filter((finding) =>
		finding.file.split(path.sep).join('/').endsWith('nested/security/grantCoverage.ts'),
	);

	assert.ok(
		nested.length > 0,
		`the recursion must reach the nested module: ${findings.map((finding) => finding.file).join(', ')}`,
	);
	assert.ok(
		nested.some((finding) => finding.markers.some((marker) => marker.startsWith('Spanish word'))),
		'the Spanish inside the nested module must be named, not just located',
	);
	assert.ok(existsSync(NESTED_SPANISH_MODULE), 'the nested fixture must be the file the assertion above names');
});

/* -------------------------------------------------------------------------- */
/* The real scope of this repository is clean today                            */
/* -------------------------------------------------------------------------- */

/**
 * The targets of the frozen invocation, read from `package.json`.
 *
 * Parsed rather than hardcoded so that the sweep measured below is whatever the
 * repository actually runs. The list it has to contain is asserted separately:
 * one definition of the scope, and a test that it cannot shrink in silence.
 */
function frozenScopeTargets(): string[] {
	const manifest = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
		scripts?: Record<string, string>;
	};
	const script = manifest.scripts?.['check:english'] ?? '';

	assert.ok(
		script.startsWith(GATE_INVOCATION_PREFIX),
		`check:english must run this gate and nothing else, got: ${script}`,
	);

	return script
		.slice(GATE_INVOCATION_PREFIX.length)
		.trim()
		.split(/\s+/)
		.filter((target) => target !== '');
}

test('the frozen scope names every tree and file this gate has to sweep', () => {
	const targets = frozenScopeTargets();

	for (const required of REQUIRED_SCOPE_TARGETS) {
		assert.ok(
			targets.includes(required),
			`check:english no longer sweeps "${required}". The frozen invocation is: ${FROZEN_INVOCATION}`,
		);
	}
});

test('the declared scope is free of Spanish today', () => {
	// Paths that do not exist yet are skipped with a warning: a document written
	// by a later phase must not make the gate die, or everybody stops running it.
	//
	// The sweep is the union of what `package.json` declares and what this file
	// requires, so the measurement holds while the two are being brought into
	// line rather than only afterwards.
	const swept = [...new Set([...frozenScopeTargets(), ...REQUIRED_SCOPE_TARGETS])];

	const findings = scan(
		swept.map((target) => path.join(ROOT, target)),
		realAllowlist(),
	);

	assert.deepEqual(
		findings.map((finding) => `${finding.file}:${finding.line}: ${finding.text} [${finding.markers.join(', ')}]`),
		[],
		'the shipped scope must be English',
	);
});
