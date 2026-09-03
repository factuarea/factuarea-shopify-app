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
/* The real scope of this repository is clean today                            */
/* -------------------------------------------------------------------------- */

test('the frozen scope of check:english is the scope this test measures', () => {
	const manifest = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
		scripts?: Record<string, string>;
	};
	const script = manifest.scripts?.['check:english'] ?? '';

	assert.equal(
		script,
		'node scripts/check-english-only.mjs src docs README.md',
		'the scope below is copied from this script; if it changed, this test is measuring the wrong thing',
	);
});

test('src, docs and README.md are free of Spanish today', () => {
	// Paths that do not exist yet are skipped with a warning: `docs/` and
	// `README.md` are written by a later phase, and a gate that dies on a
	// not-yet-written README teaches everybody to stop running it.
	const findings = scan(
		[path.join(ROOT, 'src'), path.join(ROOT, 'docs'), path.join(ROOT, 'README.md')],
		realAllowlist(),
	);

	assert.deepEqual(
		findings.map((finding) => `${finding.file}:${finding.line}: ${finding.text} [${finding.markers.join(', ')}]`),
		[],
		'the shipped scope must be English',
	);
});
