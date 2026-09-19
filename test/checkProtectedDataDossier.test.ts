import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
	MINIMIZATION_SECTION,
	REQUIRED_SECTIONS,
	checkDossier,
	formatFinding,
} from '../scripts/check-protected-data-dossier.mjs';

/**
 * The self-check of the Protected Customer Data dossier gate.
 *
 * The Level 2 review is a second, separate review with its own timetable, and
 * the dossier is what its reviewer reads. The failure worth catching is not a
 * missing file — nobody deletes the whole document — but a section that quietly
 * disappears in an edit, or one that answers with an assertion instead of a
 * guarantee anyone can open. Both are invisible to a human rereading a long
 * document and obvious to a gate, which is the whole reason the gate exists.
 *
 * Reference dossiers are written into a temporary directory laid out LIKE this
 * repository — a `docs/` holding the document, a `src/` and a `package.json`
 * beside it — and the gate is pointed at that directory as the repository root.
 * The layout is not decoration: the real dossier lives in `docs/` and therefore
 * links to code as `../src/…`, because a Markdown link resolves against the
 * DOCUMENT. A suite whose fixture sat at the root would exercise a resolution
 * base the real document never uses, and would have passed a gate that rejected
 * every correct link in `docs/PROTECTED-CUSTOMER-DATA.md`. That is exactly the
 * defect this layout caught, so it stays.
 *
 * The third rule the gate carries — every requested permission is NAMED in the
 * minimization section — is exercised against a permission set of this suite's
 * own, written below and handed to the gate, never against `REQUESTED_SCOPES`.
 * A self-check that read the real set would go red the day the real set grows,
 * before anybody had a chance to update the real dossier, and would say nothing
 * about whether the RULE works.
 */

type Finding = ReturnType<typeof checkDossier>[number];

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
const GATE = path.join(ROOT, 'scripts', 'check-protected-data-dossier.mjs');

/**
 * A miniature repository: `docs/` for the document, and the anchors it links to
 * laid out where the real ones are.
 */
const WORKSPACE = mkdtempSync(path.join(tmpdir(), 'factuarea-shopify-dossier-'));
const WORKSPACE_DOCS = path.join(WORKSPACE, 'docs');
after(() => {
	rmSync(WORKSPACE, { recursive: true, force: true });
});

/**
 * Anchors, as the dossier writes them: relative to `docs/`, so every one of them
 * climbs out with `../` exactly like the real document does.
 */
const ANCHORS = [
	'../package.json',
	'../src/contract/types.ts',
	'../src/sessions/encryption.ts',
	'../src',
	'./DATA-RETENTION.md',
	'../scripts/check-no-buyer-pii.mjs',
	'../test',
] as const;

mkdirSync(WORKSPACE_DOCS, { recursive: true });
for (const anchor of ANCHORS) {
	const target = path.resolve(WORKSPACE_DOCS, anchor);
	if (path.extname(target) === '') {
		mkdirSync(target, { recursive: true });
		continue;
	}
	mkdirSync(path.dirname(target), { recursive: true });
	// The `package.json` anchor gets real JSON rather than a marker line. Node
	// reads the nearest package.json to resolve ANY module under a directory, so
	// a workspace whose package.json is prose makes every import from it fail
	// with "Invalid package config" — including the fixture permission set the
	// command-line cases below hand to the gate.
	writeFileSync(
		target,
		path.basename(target) === 'package.json' ? '{ "name": "fixture-repository", "private": true }\n' : 'fixture anchor\n',
		'utf8',
	);
}

test('the fixture repository holds every anchor the reference dossier links to', () => {
	for (const anchor of ANCHORS) {
		assert.ok(existsSync(path.resolve(WORKSPACE_DOCS, anchor)), `the fixture anchor ${anchor} was not created`);
	}
});

/**
 * The permission set these fixtures declare — this suite's own, not the app's.
 *
 * One read permission and two write ones, which is the shape of the real set
 * without being the real set. `write_products` is here because the boundary case
 * below needs a name that a LONGER identifier could be mistaken for.
 */
const FIXTURE_SCOPES = ['read_orders', 'write_products', 'write_orders'] as const;

/**
 * A stand-in for the compiled constants, so the command line can be exercised
 * against a known set instead of against whatever the build happens to hold.
 *
 * The gate takes the module path as its third argument for exactly this reason,
 * the way its sibling gates take the paths of the files they read.
 */
const FIXTURE_CONSTANTS = path.join(WORKSPACE, 'fixture-constants.mjs');
writeFileSync(
	FIXTURE_CONSTANTS,
	`export const REQUESTED_SCOPES = ${JSON.stringify([...FIXTURE_SCOPES])};\n`,
	'utf8',
);

/** A constants module that exports an empty set: nothing to check is not "clean". */
const EMPTY_CONSTANTS = path.join(WORKSPACE, 'empty-constants.mjs');
writeFileSync(EMPTY_CONSTANTS, 'export const REQUESTED_SCOPES = [];\n', 'utf8');

/**
 * The seven headings, written out BY HAND.
 *
 * The duplication is the test. `REQUIRED_SECTIONS` is imported too, and the two
 * are compared below, so renaming a section in the gate without deciding to
 * rename it in the document breaks here — which is the only place the decision
 * can be seen. A suite that only used the import would agree with the gate about
 * anything, including a list that had silently lost a section.
 */
const EXPECTED_HEADINGS = [
	'1. Data minimization',
	'2. Data retention',
	'3. Encryption at rest',
	'4. Encryption in transit',
	'5. Test and production environment separation',
	'6. Staff access and access logging',
	'7. Incident response',
] as const;

test('the gate requires exactly the seven sections the Level 2 review enumerates', () => {
	assert.deepEqual([...REQUIRED_SECTIONS], [...EXPECTED_HEADINGS]);
});

interface DossierOverrides {
	/** Heading to leave out entirely. */
	readonly omit?: string;
	/** Heading whose body is replaced by the given Markdown. */
	readonly replaceBodyOf?: string;
	readonly withBody?: string;
	/** Extra Markdown appended after the seven sections. */
	readonly append?: string;
	/**
	 * Permissions the minimization section names. Defaults to the whole fixture
	 * set, so every case that is not about permissions keeps passing unchanged.
	 */
	readonly namedScopes?: readonly string[];
}

/**
 * Builds a complete dossier, one anchored section per required heading.
 *
 * The minimization section additionally names every permission of
 * `namedScopes`, because that is what the real document has to do and therefore
 * what a reference dossier has to do to count as complete.
 */
function dossierText(overrides: DossierOverrides = {}): string {
	const lines = ['# Protected Customer Data — Level 2 dossier', ''];

	for (const [index, heading] of REQUIRED_SECTIONS.entries()) {
		if (overrides.omit === heading) {
			continue;
		}
		lines.push(`## ${heading}`, '');
		if (overrides.replaceBodyOf === heading) {
			lines.push(overrides.withBody ?? '', '');
		} else {
			const anchor = ANCHORS[index % ANCHORS.length] ?? 'package.json';
			lines.push(
				`The answer for this point, backed by [\`${anchor}\`](${anchor}) rather than by an assertion.`,
				'',
			);
		}
		if (heading === MINIMIZATION_SECTION) {
			// Appended rather than woven into the body above, so that a case which
			// replaces this section's body to test the LINK rule still names its
			// permissions and stays a case about links.
			const named = overrides.namedScopes ?? FIXTURE_SCOPES;
			lines.push(`Permissions requested: ${named.map((scope) => `\`${scope}\``).join(', ')}.`, '');
		}
	}

	if (overrides.append !== undefined) {
		lines.push(overrides.append, '');
	}

	return lines.join('\n');
}

let dossierCounter = 0;

function writeDossier(text: string): string {
	dossierCounter += 1;
	const file = path.join(WORKSPACE_DOCS, `dossier-${dossierCounter}.md`);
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

function runGate(
	dossierPath: string,
	constantsPath: string = FIXTURE_CONSTANTS,
): { status: number | null; stdout: string; stderr: string } {
	const result = spawnSync(process.execPath, [GATE, dossierPath, WORKSPACE, constantsPath], {
		cwd: ROOT,
		encoding: 'utf8',
	});
	assert.equal(result.error, undefined, 'the gate could not be spawned');
	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/* -------------------------------------------------------------------------- */
/* The complete dossier                                                        */
/* -------------------------------------------------------------------------- */

test('a complete dossier produces no findings', () => {
	assert.deepEqual(checkDossier(writeDossier(dossierText()), WORKSPACE, FIXTURE_SCOPES), []);
});

test('the command line exits 0 on a complete dossier and says how many sections it read', () => {
	const { status, stdout, stderr } = runGate(writeDossier(dossierText()));

	assert.equal(status, 0, `the gate exited ${String(status)} on a complete dossier: ${stdout}${stderr}`);
	assert.match(stdout, /7 sections checked/);
});

test('a section may answer in several parts under ### subheadings', () => {
	const findings = checkDossier(
		writeDossier(
			dossierText({
				replaceBodyOf: '4. Encryption in transit',
				withBody: [
					'### In the browser',
					'',
					'Answered here.',
					'',
					'### Towards Shopify',
					'',
					'Backed by [`src/contract/types.ts`](../src/contract/types.ts).',
				].join('\n'),
			}),
		),
		WORKSPACE,
		FIXTURE_SCOPES,
	);

	assert.deepEqual(findings, []);
});

/* -------------------------------------------------------------------------- */
/* A missing section — the failure the gate is named after                      */
/* -------------------------------------------------------------------------- */

test('a dossier missing one section fails naming that section', () => {
	const findings = checkDossier(
		writeDossier(dossierText({ omit: '5. Test and production environment separation' })),
		WORKSPACE,
		FIXTURE_SCOPES,
	);

	assert.equal(findings.length, 1);
	const finding = at(findings, 0);
	assert.equal(finding.kind, 'missing-section');
	assert.equal(
		formatFinding(finding, 'docs/PROTECTED-CUSTOMER-DATA.md'),
		'docs/PROTECTED-CUSTOMER-DATA.md: missing section "## 5. Test and production environment separation".',
	);
});

test('the command line exits 1 on a dossier missing a section and names it', () => {
	const { status, stdout } = runGate(writeDossier(dossierText({ omit: '7. Incident response' })));

	assert.equal(status, 1, `a dossier missing a section exited ${String(status)}`);
	assert.match(stdout, /missing section "## 7\. Incident response"/);
	assert.match(stdout, /1 finding\(s\)/);
});

test('each of the seven, removed on its own, is reported by name', () => {
	// One deletion at a time, so a gate that only ever noticed the first or the
	// last heading cannot pass. That failure is realistic: a loop written over
	// the wrong index reports section 1 forever.
	for (const heading of REQUIRED_SECTIONS) {
		const findings = checkDossier(writeDossier(dossierText({ omit: heading })), WORKSPACE, FIXTURE_SCOPES);
		assert.equal(findings.length, 1, `removing "${heading}" produced ${findings.length} findings`);
		const finding = at(findings, 0);
		assert.equal(finding.kind, 'missing-section');
		assert.equal(finding.kind === 'missing-section' ? finding.section : '', heading);
	}
});

/* -------------------------------------------------------------------------- */
/* A section that answers without pointing at anything                          */
/* -------------------------------------------------------------------------- */

test('a section that only asserts is reported, naming the section', () => {
	const findings = checkDossier(
		writeDossier(
			dossierText({
				replaceBodyOf: '3. Encryption at rest',
				withBody: 'Access tokens are encrypted at rest with a key held outside the store.',
			}),
		),
		WORKSPACE,
		FIXTURE_SCOPES,
	);

	assert.equal(findings.length, 1);
	const finding = at(findings, 0);
	assert.equal(finding.kind, 'unanchored-section');
	assert.match(
		formatFinding(finding, 'docs/PROTECTED-CUSTOMER-DATA.md'),
		/section "## 3\. Encryption at rest" has no link to a file of this repository/,
	);
});

test('an external link does not count as a guarantee of this repository', () => {
	const findings = checkDossier(
		writeDossier(
			dossierText({
				replaceBodyOf: '6. Staff access and access logging',
				withBody: 'See [our security page](https://factuarea.com/security).',
			}),
		),
		WORKSPACE,
		FIXTURE_SCOPES,
	);

	assert.equal(findings.length, 1);
	assert.equal(at(findings, 0).kind, 'unanchored-section');
});

test('a link inside a fenced block anchors nothing, and neither does a heading in one', () => {
	// A fenced block is an example, not a reference. If fences counted, a snippet
	// showing what the document should look like would satisfy the gate on
	// behalf of the section it describes.
	const fenced = [
		'```markdown',
		'## 2. Data retention',
		'',
		'Backed by [`package.json`](../package.json).',
		'```',
	].join('\n');

	const findings = checkDossier(
		writeDossier(dossierText({ omit: '2. Data retention', append: fenced })),
		WORKSPACE,
		FIXTURE_SCOPES,
	);

	assert.equal(findings.length, 1);
	const finding = at(findings, 0);
	assert.equal(finding.kind, 'missing-section');
});

/* -------------------------------------------------------------------------- */
/* A link that points at something that is not there                            */
/* -------------------------------------------------------------------------- */

test('a link to a file that does not exist is reported, naming section and target', () => {
	const findings = checkDossier(
		writeDossier(
			dossierText({
				replaceBodyOf: '1. Data minimization',
				withBody: 'Backed by [`src/sessions/thereIsNoSuchModule.ts`](../src/sessions/thereIsNoSuchModule.ts).',
			}),
		),
		WORKSPACE,
		FIXTURE_SCOPES,
	);

	assert.equal(findings.length, 2, 'a broken link is both a broken link and an unanchored section');
	const broken = at(findings, 0);
	assert.equal(broken.kind, 'broken-link');
	assert.match(
		formatFinding(broken, 'docs/PROTECTED-CUSTOMER-DATA.md'),
		/section "## 1\. Data minimization" links to \.\.\/src\/sessions\/thereIsNoSuchModule\.ts, which does not exist/,
	);
	assert.equal(at(findings, 1).kind, 'unanchored-section');
});

test('a root-relative link written from docs/ is reported as broken, not silently accepted', () => {
	// The near miss that looks right in a diff and is wrong everywhere it is
	// rendered. From `docs/`, `src/contract/types.ts` resolves to
	// `docs/src/contract/types.ts` — on GitHub, in an editor preview and here.
	// It stays INSIDE the repository, so it is not discarded as an outside link;
	// it is a reference that leads nowhere, which is the finding.
	const findings = checkDossier(
		writeDossier(
			dossierText({
				replaceBodyOf: '5. Test and production environment separation',
				withBody: 'Backed by [`src/contract/types.ts`](src/contract/types.ts).',
			}),
		),
		WORKSPACE,
		FIXTURE_SCOPES,
	);

	assert.equal(findings.length, 2, 'the dead reference is a finding and the section is left unanchored');
	const broken = at(findings, 0);
	assert.equal(broken.kind, 'broken-link');
	assert.equal(broken.kind === 'broken-link' ? broken.target : '', 'src/contract/types.ts');
	assert.equal(at(findings, 1).kind, 'unanchored-section');
});

test('a link written relative to the document, the way the real dossier writes them, anchors the section', () => {
	// The mirror of the case above, and the one that matters: `docs/` links its
	// code with `../src/…` and its sibling documents with `./OTHER.md`. Both are
	// what a Markdown renderer follows, so both are what this gate follows.
	const findings = checkDossier(
		writeDossier(
			dossierText({
				replaceBodyOf: '2. Data retention',
				withBody:
					'Backed by [`src/sessions/encryption.ts`](../src/sessions/encryption.ts) and ' +
					'set out in [DATA-RETENTION.md](./DATA-RETENTION.md).',
			}),
		),
		WORKSPACE,
		FIXTURE_SCOPES,
	);

	assert.deepEqual(findings, []);
});

test('a broken link next to a working one still fails, because the dead reference is the finding', () => {
	const findings = checkDossier(
		writeDossier(
			dossierText({
				replaceBodyOf: '2. Data retention',
				withBody:
					'Backed by [`package.json`](../package.json) and by [`src/gone.ts`](../src/gone.ts).',
			}),
		),
		WORKSPACE,
		FIXTURE_SCOPES,
	);

	assert.equal(findings.length, 1);
	assert.equal(at(findings, 0).kind, 'broken-link');
});

test('a link escaping the repository root is not a repository anchor', () => {
	// Two dots climb out of `docs/` and are the normal way this document links
	// its code; four climb out of the repository, and what is out there is not
	// something the review can inspect or the release can ship.
	const findings = checkDossier(
		writeDossier(
			dossierText({
				replaceBodyOf: '7. Incident response',
				withBody: 'Backed by [the monorepo](../../factuarea/backend/config/services.php).',
			}),
		),
		WORKSPACE,
		FIXTURE_SCOPES,
	);

	assert.equal(findings.length, 1);
	assert.equal(at(findings, 0).kind, 'unanchored-section');
});

test('a fragment on the target is stripped before the file is resolved', () => {
	const findings = checkDossier(
		writeDossier(
			dossierText({
				replaceBodyOf: '3. Encryption at rest',
				withBody: 'Backed by [`src/contract/types.ts`](../src/contract/types.ts#L24).',
			}),
		),
		WORKSPACE,
		FIXTURE_SCOPES,
	);

	assert.deepEqual(findings, []);
});

/* -------------------------------------------------------------------------- */
/* A permission the app requests and the dossier does not name                  */
/* -------------------------------------------------------------------------- */

test('the permission rule is checked against the minimization section, spelled out here too', () => {
	// Hand-written for the same reason as EXPECTED_HEADINGS above: if the gate
	// ever pointed the permission rule at another section, that decision has to
	// break something visible.
	assert.equal(MINIMIZATION_SECTION, '1. Data minimization');
	assert.ok(REQUIRED_SECTIONS.includes(MINIMIZATION_SECTION), 'the minimization section is one of the seven');
});

test('a dossier that names every requested permission produces no findings', () => {
	assert.deepEqual(checkDossier(writeDossier(dossierText()), WORKSPACE, FIXTURE_SCOPES), []);
});

test('a dossier missing one requested permission fails naming that permission', () => {
	const findings = checkDossier(
		writeDossier(dossierText({ namedScopes: ['read_orders', 'write_products'] })),
		WORKSPACE,
		FIXTURE_SCOPES,
	);

	assert.equal(findings.length, 1);
	const finding = at(findings, 0);
	assert.equal(finding.kind, 'unnamed-scope');
	assert.equal(finding.kind === 'unnamed-scope' ? finding.scope : '', 'write_orders');
	assert.match(
		formatFinding(finding, 'docs/PROTECTED-CUSTOMER-DATA.md'),
		/section "## 1\. Data minimization" does not name the requested permission `write_orders`/,
	);
});

test('each requested permission, dropped on its own, is reported by name', () => {
	// One at a time, so a gate that only ever noticed the first or the last
	// permission of the set cannot pass.
	for (const scope of FIXTURE_SCOPES) {
		const named = FIXTURE_SCOPES.filter((candidate) => candidate !== scope);
		const findings = checkDossier(writeDossier(dossierText({ namedScopes: named })), WORKSPACE, FIXTURE_SCOPES);

		assert.equal(findings.length, 1, `dropping "${scope}" produced ${findings.length} findings`);
		const finding = at(findings, 0);
		assert.equal(finding.kind, 'unnamed-scope');
		assert.equal(finding.kind === 'unnamed-scope' ? finding.scope : '', scope);
	}
});

test('a permission that appears only inside a longer identifier is not named', () => {
	// `write_products_extra` contains the requested name and is a different
	// permission. A substring search would read the dossier as covering one it
	// never mentions, which is the quiet way this rule would stop working.
	const findings = checkDossier(
		writeDossier(dossierText({ namedScopes: ['read_orders', 'write_products_extra', 'write_orders'] })),
		WORKSPACE,
		FIXTURE_SCOPES,
	);

	assert.equal(findings.length, 1);
	const finding = at(findings, 0);
	assert.equal(finding.kind, 'unnamed-scope');
	assert.equal(finding.kind === 'unnamed-scope' ? finding.scope : '', 'write_products');
});

test('a missing minimization section is reported once, not once per permission', () => {
	// The section is gone, so the answer is "write the section", not a list of
	// seven permissions it does not name. Piling both on would bury the finding
	// that can actually be acted on.
	const findings = checkDossier(writeDossier(dossierText({ omit: MINIMIZATION_SECTION })), WORKSPACE, FIXTURE_SCOPES);

	assert.equal(findings.length, 1);
	assert.equal(at(findings, 0).kind, 'missing-section');
});

test('the command line exits 1 on a dossier that omits a permission and names it', () => {
	const { status, stdout } = runGate(writeDossier(dossierText({ namedScopes: ['read_orders', 'write_orders'] })));

	assert.equal(status, 1, `a dossier omitting a permission exited ${String(status)}`);
	assert.match(stdout, /does not name the requested permission `write_products`/);
	assert.match(stdout, /1 finding\(s\)/);
});

test('the command line says how many permissions it checked when the dossier holds up', () => {
	const { status, stdout, stderr } = runGate(writeDossier(dossierText()));

	assert.equal(status, 0, `the gate exited ${String(status)} on a complete dossier: ${stdout}${stderr}`);
	assert.match(stdout, /7 sections checked/);
	assert.match(stdout, /3 requested permission/);
});

test('the gate exits 2, not 0, when it cannot read the permission set it has to check', () => {
	const { status, stdout, stderr } = runGate(
		writeDossier(dossierText()),
		path.join(WORKSPACE, 'there-is-no-such-constants.mjs'),
	);

	assert.equal(status, 2, `an unreadable permission set exited ${String(status)}: ${stdout}${stderr}`);
	assert.match(stderr, /cannot load the declared permission set/);
});

test('an empty permission set stops the gate instead of passing it', () => {
	// A set with nothing in it means the gate would check nothing and print a
	// clean run: "I could not see the permissions" must never read as "the
	// dossier names them all".
	const { status, stderr } = runGate(writeDossier(dossierText()), EMPTY_CONSTANTS);

	assert.equal(status, 2, `an empty permission set exited ${String(status)}`);
	assert.match(stderr, /empty/);
});

/* -------------------------------------------------------------------------- */
/* A dossier the gate cannot see is a failure, never a clean run                 */
/* -------------------------------------------------------------------------- */

test('a dossier that does not exist is a finding and not an empty result', () => {
	const findings = checkDossier(path.join(WORKSPACE_DOCS, 'there-is-no-such-dossier.md'), WORKSPACE, FIXTURE_SCOPES);

	assert.equal(findings.length, 1);
	assert.equal(at(findings, 0).kind, 'unreadable');
});

test('the command line exits 1 on a missing dossier and says it never reports clean', () => {
	const { status, stdout } = runGate(path.join(WORKSPACE_DOCS, 'there-is-no-such-dossier.md'));

	assert.equal(status, 1, `a missing dossier exited ${String(status)}`);
	assert.match(stdout, /cannot read .*there-is-no-such-dossier\.md/);
	assert.match(stdout, /never reports a clean run/);
});

test('a repository root that is not a directory stops the gate instead of passing it', () => {
	assert.throws(
		() => checkDossier(writeDossier(dossierText()), path.join(WORKSPACE, 'there-is-no-such-root'), FIXTURE_SCOPES),
		/is not a directory/,
	);
});
