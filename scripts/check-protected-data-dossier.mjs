#!/usr/bin/env node
/**
 * Protected Customer Data dossier gate: the seven sections exist, and each one
 * points at a guarantee that is really in this repository.
 *
 * Shopify's Level 2 Protected Customer Data review is a SECOND review, separate
 * from the App Store one and with its own timetable. Without it the buyer's
 * name, address and email come back `null` with HTTP 200: the app looks like it
 * works and the connector cannot issue a legal invoice. The dossier is what the
 * reviewer reads, and the failure this gate exists to prevent is not a missing
 * document — nobody forgets the whole file. It is a section quietly deleted
 * during an edit, or a section that answers with an assertion instead of with a
 * guarantee anyone can open.
 *
 * So two things are checked, and the second is the one that matters:
 *
 *   1. All SEVEN sections are present, spelled exactly as enumerated below.
 *   2. Each section contains at least one Markdown link to a file or directory
 *      of this repository that EXISTS ON DISK. "We encrypt tokens at rest" is an
 *      assertion; "[`src/sessions/encryption.ts`](src/sessions/encryption.ts)"
 *      is a guarantee, and the difference is the whole point of the requirement
 *      (`spec.md`: each section "SHALL apuntar a la garantía del propio
 *      repositorio que lo sostiene y NO SHALL limitarse a una afirmación").
 *
 * The seven are the seven the requirement enumerates, in that order, and they are
 * written here rather than derived from whatever headings the document happens to
 * carry. A gate that read its own expectations out of the file it checks would
 * pass any document, including an empty one.
 *
 * ## Usage
 *
 *     node scripts/check-protected-data-dossier.mjs [dossier-path] [repo-root]
 *
 * `dossier-path` defaults to `docs/PROTECTED-CUSTOMER-DATA.md` and `repo-root`
 * to the package root; links are resolved against the document and required to
 * land inside `repo-root`. Exit codes:
 *
 *   - 0 — seven sections, every one of them anchored ("7 sections checked" is
 *     printed, so a run is never silent).
 *   - 1 — a section is missing, unanchored or points at something that is not
 *     there; or the dossier itself does not exist / cannot be read.
 *   - 2 — the gate could not run: the repository root is not a directory.
 *
 * A missing dossier is a FINDING and not a misconfiguration, for the same reason
 * the sibling manifest gate gives: the document is this gate's subject. Green has
 * to mean "the dossier covers its seven points", and a document that is not there
 * covers none of them.
 *
 * ## What counts as a link to a guarantee
 *
 * A Markdown inline link — `[text](target)` — whose target resolves, as a file
 * or a directory that exists, inside the repository.
 *
 * The target is resolved RELATIVE TO THE DOCUMENT, which is what every Markdown
 * renderer does and therefore what the link a reviewer clicks actually means.
 * The dossier lives in `docs/`, so its links to code read `../src/…`; a gate
 * that resolved them against the repository root instead would reject every
 * correct link in the document and accept a `docs/`-relative one that leads
 * nowhere. The repository root is the CONTAINMENT boundary, not the resolution
 * base: the target has to land inside it.
 *
 * Deliberately excluded, each for a reason worth writing down:
 *
 *   - absolute URLs (`https://…`): a page on the internet is not a guarantee of
 *     THIS repository, and it is exactly what an assertion dressed up as
 *     evidence looks like;
 *   - absolute filesystem paths (`/etc/…`) and anything that climbs out of the
 *     repository root: not part of what is shipped or reviewed;
 *   - anything inside a fenced code block: an example is not a reference, and a
 *     fence containing a heading would otherwise let a section be "present"
 *     because it appears in a snippet.
 *
 * A `#fragment` or `?query` on the target is stripped before resolving, so
 * linking to a specific line of a file is allowed and still checked.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_DOSSIER = path.join('docs', 'PROTECTED-CUSTOMER-DATA.md');

const EXIT_OK = 0;
const EXIT_FINDINGS = 1;
const EXIT_MISCONFIGURED = 2;

/** The gate could not run — as opposed to the dossier being incomplete. */
class GateConfigurationError extends Error {}

/**
 * The seven sections, with their EXACT heading text, in the order the Level 2
 * requirement enumerates them.
 *
 * Numbered on purpose. The numbers make a deletion visible to a human reading
 * the file (a jump from 4 to 6 is obvious in a way a missing prose heading is
 * not) and they make the heading text a single frozen string that this gate, the
 * document and the submission questionnaire can all quote without paraphrasing.
 *
 * "Data minimization" keeps Shopify's own spelling of the Level 2 requirement,
 * even though the prose of this repository is otherwise British (`authorisation`,
 * and the "data minimisation" wording in the comment on `STORE_SESSION_FIELDS` in
 * `src/contract/types.ts`). These seven strings are quoted back to a reviewer in
 * the access request, so they follow the reviewer's vocabulary rather than the
 * repository's house style; nothing else here does.
 *
 * Changing one of these strings is changing the contract with the document, so
 * it moves in ONE commit with `docs/PROTECTED-CUSTOMER-DATA.md`; there is no
 * fuzzy matching here that would let the two drift apart quietly.
 *
 * @type {readonly string[]}
 */
export const REQUIRED_SECTIONS = Object.freeze([
	'1. Data minimization',
	'2. Data retention',
	'3. Encryption at rest',
	'4. Encryption in transit',
	'5. Test and production environment separation',
	'6. Staff access and access logging',
	'7. Incident response',
]);

/* -------------------------------------------------------------------------- */
/* Reading the document                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Blanks out fenced code blocks, keeping the line count intact.
 *
 * Line numbers stay usable because every removed line is replaced by an empty
 * one rather than dropped. Both fence markers are handled (``` and ~~~), and a
 * fence that is never closed swallows the rest of the file — which is what a
 * Markdown renderer does too, so the gate and the reader see the same document.
 *
 * @param {string} text
 * @returns {string}
 */
function blankFencedBlocks(text) {
	const lines = text.split(/\r?\n/);
	/** @type {string[]} */
	const kept = [];
	/** @type {string | null} */
	let fence = null;

	for (const line of lines) {
		const opener = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
		if (fence === null) {
			if (opener !== null && opener[1] !== undefined) {
				fence = opener[1][0] ?? null;
				kept.push('');
				continue;
			}
			kept.push(line);
			continue;
		}
		if (opener !== null && opener[1] !== undefined && opener[1][0] === fence) {
			fence = null;
		}
		kept.push('');
	}

	return kept.join('\n');
}

/**
 * A section of the dossier: its heading and the body up to the next `## `.
 *
 * @typedef {{ heading: string, startLine: number, body: string }} Section
 */

/**
 * Splits a Markdown document into its level-two sections.
 *
 * Only `## ` counts. A `###` subheading belongs to the section above it, which
 * is what lets a section answer in several parts and still be one answer.
 *
 * @param {string} text already stripped of fenced blocks
 * @returns {Section[]}
 */
function sectionsOf(text) {
	const lines = text.split(/\r?\n/);
	/** @type {Section[]} */
	const sections = [];
	/** @type {Section | null} */
	let current = null;

	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index] ?? '';
		const heading = /^##\s+(.+?)\s*$/.exec(line);
		if (heading !== null && heading[1] !== undefined && !line.startsWith('###')) {
			current = { heading: heading[1].trim(), startLine: index + 1, body: '' };
			sections.push(current);
			continue;
		}
		if (current !== null) {
			current.body += `${line}\n`;
		}
	}

	return sections;
}

/**
 * Every Markdown inline link target of a body.
 *
 * The pattern is deliberately narrow: `[text](target)` with a target that
 * contains no whitespace and no closing parenthesis. Reference-style links and
 * bare URLs are not accepted, because a reference-style link's target lives
 * somewhere else in the document and following it here would mean implementing
 * a Markdown parser to check a rule that is satisfied just as well by writing
 * the path inline.
 *
 * @param {string} body
 * @returns {string[]}
 */
function linkTargets(body) {
	/** @type {string[]} */
	const targets = [];
	const pattern = /\[[^\]]*\]\(([^)\s]+)\)/g;
	let match;
	while ((match = pattern.exec(body)) !== null) {
		if (match[1] !== undefined) {
			targets.push(match[1]);
		}
	}
	return targets;
}

/**
 * Resolves a link target to a repository path, or explains why it is not one.
 *
 * @param {string} target
 * @param {string} documentDir directory the dossier lives in — the resolution base
 * @param {string} repoRoot absolute — the containment boundary
 * @returns {{ ok: true, absolute: string } | { ok: false }}
 */
function repositoryTarget(target, documentDir, repoRoot) {
	if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//') || target.startsWith('#')) {
		return { ok: false };
	}
	const cleaned = target.split('#')[0]?.split('?')[0] ?? '';
	if (cleaned === '' || path.isAbsolute(cleaned)) {
		return { ok: false };
	}

	const resolved = path.resolve(documentDir, cleaned);
	const relative = path.relative(repoRoot, resolved);
	if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
		return { ok: false };
	}
	return { ok: true, absolute: resolved };
}

/* -------------------------------------------------------------------------- */
/* The check                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * One reason the gate is red.
 *
 * @typedef {{ kind: 'unreadable', reason: string }} Unreadable
 * @typedef {{ kind: 'missing-section', section: string }} MissingSection
 * @typedef {{ kind: 'unanchored-section', section: string }} UnanchoredSection
 * @typedef {{ kind: 'broken-link', section: string, target: string }} BrokenLink
 * @typedef {Unreadable | MissingSection | UnanchoredSection | BrokenLink} Finding
 */

/**
 * Checks a dossier against the seven required sections and the link rule.
 *
 * @param {string} dossierPath file to read
 * @param {string} repoRoot links are resolved against this directory
 * @returns {Finding[]} empty when the dossier holds up
 * @throws {GateConfigurationError} when `repoRoot` is not a directory
 */
export function checkDossier(dossierPath, repoRoot) {
	const root = path.resolve(repoRoot);
	if (!existsSync(root) || !statSync(root).isDirectory()) {
		throw new GateConfigurationError(`the repository root ${repoRoot} is not a directory, so no link can be resolved.`);
	}

	let text;
	try {
		text = readFileSync(dossierPath, 'utf8');
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		return [{ kind: 'unreadable', reason }];
	}

	const documentDir = path.dirname(path.resolve(dossierPath));
	const sections = sectionsOf(blankFencedBlocks(text));
	/** @type {Map<string, Section>} */
	const byHeading = new Map();
	for (const section of sections) {
		// First occurrence wins: a duplicated heading is a document problem, but
		// it is not THIS gate's, and taking the first keeps the failure of a
		// genuinely missing section unambiguous.
		if (!byHeading.has(section.heading)) {
			byHeading.set(section.heading, section);
		}
	}

	/** @type {Finding[]} */
	const findings = [];

	for (const required of REQUIRED_SECTIONS) {
		const section = byHeading.get(required);
		if (section === undefined) {
			findings.push({ kind: 'missing-section', section: required });
			continue;
		}

		let anchored = false;
		for (const target of linkTargets(section.body)) {
			const resolved = repositoryTarget(target, documentDir, root);
			if (!resolved.ok) {
				continue;
			}
			if (existsSync(resolved.absolute)) {
				anchored = true;
			} else {
				findings.push({ kind: 'broken-link', section: required, target });
			}
		}

		if (!anchored) {
			findings.push({ kind: 'unanchored-section', section: required });
		}
	}

	return findings;
}

/**
 * Renders a finding as the one line a reader has to act on.
 *
 * @param {Finding} finding
 * @param {string} dossierSite path shown as the document side
 * @returns {string}
 */
export function formatFinding(finding, dossierSite) {
	switch (finding.kind) {
		case 'unreadable':
			return (
				`cannot read ${dossierSite}: ${finding.reason}. The dossier is what this gate checks, so a gate ` +
				'that cannot see it fails; it never reports a clean run.'
			);
		case 'missing-section':
			return `${dossierSite}: missing section "## ${finding.section}".`;
		case 'unanchored-section':
			return (
				`${dossierSite}: section "## ${finding.section}" has no link to a file of this repository. ` +
				'An assertion is not a guarantee — link the code, the gate or the document that backs it.'
			);
		case 'broken-link':
			return `${dossierSite}: section "## ${finding.section}" links to ${finding.target}, which does not exist.`;
		default: {
			/** @type {never} */
			const exhaustive = finding;
			return String(exhaustive);
		}
	}
}

/* -------------------------------------------------------------------------- */
/* Entry point                                                                 */
/* -------------------------------------------------------------------------- */

const HELP_TEXT = `Protected Customer Data dossier gate.

  node check-protected-data-dossier.mjs [dossier-path] [repo-root]

Checks that the Level 2 dossier carries its seven '## ' sections and that each
one links to a file or directory of this repository that exists on disk.

The seven, spelled exactly:
${REQUIRED_SECTIONS.map((section) => `  ## ${section}`).join('\n')}

'dossier-path' defaults to ${DEFAULT_DOSSIER} and 'repo-root' to the package
root. Exit codes: 0 complete, 1 findings or dossier missing, 2 the gate could
not run.
`;

/**
 * @param {string[]} argv
 * @returns {number}
 */
function main(argv) {
	if (argv.includes('--help') || argv.includes('-h')) {
		process.stdout.write(HELP_TEXT);
		return EXIT_OK;
	}

	const positional = argv.filter((argument) => !argument.startsWith('-'));
	if (positional.length > 2) {
		process.stderr.write('protected-data-dossier gate: expected at most a dossier path and a repository root.\n');
		return EXIT_MISCONFIGURED;
	}
	const dossierPath = positional[0] ?? DEFAULT_DOSSIER;
	const repoRoot = positional[1] ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

	const site = path.relative(process.cwd(), path.resolve(dossierPath)) || dossierPath;

	/** @type {Finding[]} */
	let findings;
	try {
		findings = checkDossier(dossierPath, repoRoot);
	} catch (error) {
		if (error instanceof GateConfigurationError) {
			process.stderr.write(`protected-data-dossier gate: ${error.message}\n`);
			return EXIT_MISCONFIGURED;
		}
		throw error;
	}

	if (findings.length === 0) {
		process.stdout.write(
			`protected-data-dossier gate: ${REQUIRED_SECTIONS.length} sections checked in ${site}, all present and anchored.\n`,
		);
		return EXIT_OK;
	}

	for (const finding of findings) {
		process.stdout.write(`${formatFinding(finding, site)}\n`);
	}
	process.stdout.write(
		`protected-data-dossier gate: ${findings.length} finding(s). The Level 2 review reads this document; ` +
			'a section that is absent, or that answers without pointing at a guarantee, is what gets it sent back.\n',
	);
	return EXIT_FINDINGS;
}

const invokedPath = process.argv[1];
const isEntryPoint = invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href;
if (isEntryPoint) {
	process.exitCode = main(process.argv.slice(2));
}
