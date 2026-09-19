#!/usr/bin/env node
/**
 * Scope justification gate: every permission this app asks the merchant for says
 * what it buys and WHO exercises it, in both of the two places that have a
 * reader.
 *
 * ## The invariant this replaces, and why it is not simply gone
 *
 * Until this app started publishing back into the store, the repository held a
 * real defence against permission creep: `ShopifyOAuthAdapterTest` in the
 * Factuarea monorepo walked the connector's set and required every entry to begin
 * with `read_`, and the constants here said in prose that no WRITE permission of
 * any kind was requested. Five write permissions make that invariant impossible
 * to keep — it was written against exactly this change — and an invariant that is
 * merely deleted leaves the repository weaker than it was before anyone thought
 * about the problem. The next extension would meet no resistance at all.
 *
 * So it is not deleted; it is exchanged for a stronger one. The rule goes from
 *
 *     never ask for a write permission
 *
 * to
 *
 *     NEVER ASK FOR ANYTHING YOU CANNOT JUSTIFY,
 *
 * which keeps protecting the merchant after the set stops being read-only, and
 * which — unlike the old one — also catches a READ permission added without a
 * reason. That is the decision `design.md` records as D8, and this file is the
 * half of it that runs.
 *
 * ## Why a gate at all, when the compiler already checks half of it
 *
 * In `src/contract/constants.ts` the key type of `SCOPE_JUSTIFICATIONS` is
 * exactly the members of `REQUESTED_SCOPES`, so a permission added without an
 * entry does not compile and an entry for a permission nobody requests does not
 * compile either. That is a strong check and it covers the SOURCE.
 *
 * Three things it does not cover, and they are this gate's whole subject:
 *
 *   1. THE COMPILED MODULE. What ships, what the manifest gate compares against
 *      and what a deployment actually serves is `dist/src/contract/constants.js`,
 *      where no type survives. A build made from another tree, a hand-edited
 *      artefact or a constant renamed in one place reaches production without the
 *      compiler ever being asked. This gate reads the compiled module for the
 *      same reason the manifest gate does: it checks what ships.
 *   2. AN ENTRY THAT SAYS NOTHING. `{ reason: '', exercisedBy: '' }` satisfies
 *      the type perfectly. The field a reviewer actually asks about is
 *      `exercisedBy`, because this app mutates nothing in the store: all five
 *      write permissions are exercised by the Factuarea backend connector with
 *      the token this app obtains. That is legitimate — one Shopify application,
 *      two authorisation legs — and it is exactly the kind of thing that gets an
 *      app sent back when nobody wrote it down.
 *   3. THE DOSSIER. The Level 2 Protected Customer Data dossier is a different
 *      document with a different reader, and no type system spans the two.
 *
 * ## Two places, because there are two readers
 *
 * A justification lives in `src/contract/constants.ts`, next to the set itself,
 * where whoever writes code will see it; and in the data minimization section of
 * `docs/PROTECTED-CUSTOMER-DATA.md`, where whoever reviews the app will read it.
 * Requiring both is what stops this gate from decaying into a checkbox: keeping
 * one file honest is cheap, and keeping two files that different people read
 * honest is the actual obligation.
 *
 * ## Usage
 *
 *     node scripts/check-scope-justification.mjs [dossier-path] [constants-path]
 *
 * `dossier-path` defaults to `docs/PROTECTED-CUSTOMER-DATA.md` and
 * `constants-path` to the compiled `dist/src/contract/constants.js`. Both are
 * arguments so that the self-check can point the gate at one reference example at
 * a time, which is how every gate in this repository is proved to go red.
 *
 * Exit codes, the same three its siblings use:
 *
 *   - 0 — every requested permission is justified, attributed and enumerated
 *     ("7 permissions checked" is printed, so a run is never silent).
 *   - 1 — at least one finding: a permission with no justification, a
 *     justification with no permission, one that never says who exercises it, or
 *     one the dossier does not enumerate.
 *   - 2 — the gate could not run: the constants are not compiled, they are not
 *     the module this gate reads, the dossier cannot be read, or it has no data
 *     minimization section. "I could not look" is NEVER reported as "it is
 *     clean", and nothing is written to stdout in that case so that no reader and
 *     no log scraper can mistake one for the other.
 *
 * ## Where this gate draws the dossier line, and why not where its sibling does
 *
 * `scripts/check-protected-data-dossier.mjs` treats a missing dossier as a
 * FINDING, because the document is that gate's subject: green there means "the
 * dossier covers its seven points", and a document that is not there covers none
 * of them. Here the subject is the permission SET, and the dossier is the second
 * witness the comparison needs. A witness that cannot be read did not testify —
 * the comparison did not happen — so it exits 2 and says so. The two lines are
 * different on purpose, and between them every state of that document is red.
 *
 * ## The section, and why its heading is written here again
 *
 * Only the data minimization section counts. The requirement puts the
 * enumeration there — the minimization section shall list every requested
 * permission with its justification and with WHO exercises it — and that is the
 * section a reviewer reads to answer that question; a permission named in passing
 * under retention answers a different one.
 *
 * The heading is re-stated below rather than imported from the sibling gate that
 * freezes the same string in `REQUIRED_SECTIONS`. Importing it would make one
 * gate's failure the other's, and would quietly turn two independent checks into
 * one. The duplication is safe because that sibling already fails when the
 * heading is not in the document, so the two cannot drift apart without something
 * going red.
 *
 * ## How a permission is recognised in prose
 *
 * By its exact identifier, bounded by non-identifier characters, outside fenced
 * code blocks:
 *
 *   - bounded, because `write_orders` is not named by
 *     `write_orders_and_then_some`, and a substring match would read a document
 *     that never mentions the permission as one that does;
 *   - outside fences, because a fenced block is an example and not an
 *     enumeration — otherwise a snippet showing what the section ought to say
 *     would satisfy this gate on behalf of the section it describes. Inline code
 *     spans are kept: `` `read_orders` `` is how the document names a permission
 *     in a sentence, which is exactly what is being looked for.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_DOSSIER = path.join('docs', 'PROTECTED-CUSTOMER-DATA.md');

/** Where the frozen constants live once `npm run build` has compiled them. */
const COMPILED_CONSTANTS = '../dist/src/contract/constants.js';

/** The file the constants are WRITTEN in, named in every finding. */
const CONSTANTS_SOURCE = 'src/contract/constants.ts';

/**
 * The only section of the dossier that answers "which permissions, and who
 * exercises them". Spelled exactly as `REQUIRED_SECTIONS[0]` of the sibling
 * dossier gate freezes it; see the header for why it is re-stated and not
 * imported.
 */
const MINIMIZATION_SECTION = '1. Data minimization';

const EXIT_OK = 0;
const EXIT_FINDINGS = 1;
const EXIT_MISCONFIGURED = 2;

/** The gate could not run — as opposed to a permission being unjustified. */
class GateConfigurationError extends Error {}

/* -------------------------------------------------------------------------- */
/* Reading the dossier                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Blanks out fenced code blocks, keeping the line count intact.
 *
 * Every removed line is replaced by an empty one rather than dropped, so a
 * section's boundaries stay where the reader sees them. Both fence markers are
 * handled (``` and ~~~), and a fence that is never closed swallows the rest of
 * the file — which is what a Markdown renderer does too, so the gate and the
 * reader see the same document.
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
 * The body of the data minimization section: everything from its `## ` heading
 * to the next one.
 *
 * A `###` subheading belongs to the section above it, which is what lets the
 * minimization answer be written in several parts — the real document already
 * does, under "Purpose limitation and consent".
 *
 * @param {string} text whole dossier, already stripped of fenced blocks
 * @returns {string | null} `null` when the section is not in the document
 */
function minimizationBody(text) {
	const lines = text.split(/\r?\n/);
	/** @type {string[] | null} */
	let body = null;

	for (const line of lines) {
		const heading = /^##\s+(.+?)\s*$/.exec(line);
		const title = heading !== null && !line.startsWith('###') ? heading[1] : undefined;
		if (title !== undefined) {
			if (body !== null) {
				break;
			}
			if (title.trim() === MINIMIZATION_SECTION) {
				body = [];
			}
			continue;
		}
		if (body !== null) {
			body.push(line);
		}
	}

	return body === null ? null : body.join('\n');
}

/**
 * Whether a permission identifier is NAMED in a piece of prose.
 *
 * @param {string} text
 * @param {string} scope
 * @returns {boolean}
 */
function names(text, scope) {
	const escaped = scope.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`).test(text);
}

/* -------------------------------------------------------------------------- */
/* The check                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * The two frozen values this gate reads, in the shape the compiled module
 * exports them.
 *
 * Passed IN rather than imported inside, so that the comparison is a pure
 * function the tests can drive with reference constants, and the one place that
 * reaches for the compiled build is `main`.
 *
 * `justifications` is typed as far as a module with no types can be trusted:
 * every value is `unknown` until this gate has looked at it. That is not
 * pedantry — an entry that is a bare string, or one missing a field, is exactly
 * the state the compiler used to make impossible and the compiled artefact does
 * not.
 *
 * @typedef {Object} DeclaredConstants
 * @property {readonly string[]} requestedScopes
 * @property {Readonly<Record<string, unknown>>} justifications
 */

/**
 * One reason the gate is red. Each names the permission, which is the only thing
 * a reader has to act on.
 *
 * @typedef {{ kind: 'unjustified-scope', scope: string }} UnjustifiedScope
 * @typedef {{ kind: 'unreasoned-scope', scope: string }} UnreasonedScope
 * @typedef {{ kind: 'unattributed-scope', scope: string }} UnattributedScope
 * @typedef {{ kind: 'orphan-justification', scope: string }} OrphanJustification
 * @typedef {{ kind: 'absent-from-dossier', scope: string }} AbsentFromDossier
 * @typedef {UnjustifiedScope | UnreasonedScope | UnattributedScope | OrphanJustification | AbsentFromDossier} Finding
 */

/**
 * Checks the requested permissions against their justifications and against the
 * dossier.
 *
 * The two sets are compared in BOTH directions, because the two failures are
 * different and only one of them is loud. A permission with no justification is
 * noticed the first time someone asks why the install screen grew; a
 * justification whose permission is gone is noticed by nobody, and leaves a
 * document describing an app that no longer exists.
 *
 * Findings come out in a stable order — the declared order of the set, then the
 * declared order of the table, then the set again for the dossier — so that two
 * runs over the same input produce the same message, and a diff of two CI logs
 * shows what changed instead of what moved.
 *
 * @param {DeclaredConstants} constants
 * @param {string} dossierText whole dossier as written on disk
 * @returns {Finding[]} empty when both places hold up
 * @throws {GateConfigurationError} when the dossier has no data minimization section
 */
export function checkScopeJustification(constants, dossierText) {
	const body = minimizationBody(blankFencedBlocks(dossierText));
	if (body === null) {
		throw new GateConfigurationError(
			`the dossier has no "## ${MINIMIZATION_SECTION}" section, so there is nowhere to check the ` +
				'permissions against. Whether that section exists at all is `npm run check:dossier`, which ' +
				'fails on it too; this gate reports that its comparison did not happen.',
		);
	}

	/** @type {Finding[]} */
	const findings = [];
	const requested = new Set(constants.requestedScopes);

	/* 1. Every requested permission carries a justification that says something */

	for (const scope of constants.requestedScopes) {
		const entry = constants.justifications[scope];
		if (typeof entry !== 'object' || entry === null) {
			findings.push({ kind: 'unjustified-scope', scope });
			continue;
		}

		const record = /** @type {Record<string, unknown>} */ (entry);
		const reason = record['reason'];
		if (typeof reason !== 'string' || reason.trim() === '') {
			findings.push({ kind: 'unreasoned-scope', scope });
		}
		const exercisedBy = record['exercisedBy'];
		if (typeof exercisedBy !== 'string' || exercisedBy.trim() === '') {
			findings.push({ kind: 'unattributed-scope', scope });
		}
	}

	/* 2. Every justification still has a permission to belong to ------------- */

	for (const scope of Object.keys(constants.justifications)) {
		if (!requested.has(scope)) {
			findings.push({ kind: 'orphan-justification', scope });
		}
	}

	/* 3. Every requested permission is enumerated where the reviewer reads --- */

	for (const scope of constants.requestedScopes) {
		if (!names(body, scope)) {
			findings.push({ kind: 'absent-from-dossier', scope });
		}
	}

	return findings;
}

/**
 * Renders a finding as the one line a reader has to act on.
 *
 * @param {Finding} finding
 * @param {string} constantsSite path shown as the code side
 * @param {string} dossierSite path shown as the document side
 * @returns {string}
 */
export function formatFinding(finding, constantsSite, dossierSite) {
	switch (finding.kind) {
		case 'unjustified-scope':
			return (
				`${finding.scope} is requested and has no justification in ${constantsSite}. ` +
				'Add its entry to SCOPE_JUSTIFICATIONS, or stop asking the merchant for it: those are the two ' +
				'honest options.'
			);
		case 'unreasoned-scope':
			return (
				`${finding.scope} has an entry in ${constantsSite} that says nothing about what it is for. ` +
				'An empty reason is a permission nobody can defend on the install screen.'
			);
		case 'unattributed-scope':
			return (
				`${finding.scope} has an entry in ${constantsSite} that does not say who exercises it. ` +
				'That is the question the App Store review asks about a write permission on an app that mutates ' +
				'nothing itself, and the answer here is usually the Factuarea backend connector, not this app.'
			);
		case 'orphan-justification':
			return (
				`${finding.scope} is justified and not requested in ${constantsSite}. ` +
				'A justification outliving its permission is how a document ends up describing an app that no ' +
				'longer exists.'
			);
		case 'absent-from-dossier':
			return (
				`${finding.scope} is requested and never named under "## ${MINIMIZATION_SECTION}" in ` +
				`${dossierSite}. Whoever reviews this app reads that section, not ${constantsSite}, and a ` +
				'permission missing from it is one the review will ask about.'
			);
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

/**
 * Loads the permission set and its justifications from the COMPILED build.
 *
 * `check:scope-justification` runs after `build` inside `verify`, so the compiled
 * tree is there by the time this runs. When it is not, that is a runner problem
 * and it exits 2 saying so — never 0, because "I could not read the permissions"
 * is not "every permission is justified".
 *
 * @param {string} constantsPath
 * @returns {Promise<DeclaredConstants>}
 * @throws {GateConfigurationError}
 */
async function loadConstants(constantsPath) {
	const absolute = path.resolve(constantsPath);
	const site = path.relative(process.cwd(), absolute) || constantsPath;

	let module;
	try {
		module = await import(pathToFileURL(absolute).href);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new GateConfigurationError(
			`cannot load the compiled constants at ${site}: ${reason}. Run \`npm run build\` first; ` +
				'`verify` does that for you.',
		);
	}

	const scopes = module.REQUESTED_SCOPES;
	const justifications = module.SCOPE_JUSTIFICATIONS;
	if (!Array.isArray(scopes) || typeof justifications !== 'object' || justifications === null) {
		throw new GateConfigurationError(
			`the module at ${site} does not export the shape this gate reads (REQUESTED_SCOPES as an array, ` +
				`SCOPE_JUSTIFICATIONS as an object). Check ${CONSTANTS_SOURCE}.`,
		);
	}

	return {
		requestedScopes: scopes.map((scope) => String(scope)),
		justifications: /** @type {Readonly<Record<string, unknown>>} */ (justifications),
	};
}

/**
 * Reads the dossier, or explains that the comparison could not happen.
 *
 * @param {string} dossierPath
 * @param {string} site
 * @returns {string}
 * @throws {GateConfigurationError}
 */
function readDossier(dossierPath, site) {
	try {
		return readFileSync(dossierPath, 'utf8');
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new GateConfigurationError(
			`cannot read ${site}: ${reason}. The dossier is the second place a permission has to be written ` +
				'down, so a gate that cannot see it reports that it could not run; it never reports a clean run. ' +
				'Whether the document exists at all is `npm run check:dossier`.',
		);
	}
}

const HELP_TEXT = `Scope justification gate.

  node check-scope-justification.mjs [dossier-path] [constants-path]

Checks that every permission of REQUESTED_SCOPES carries a justification in
SCOPE_JUSTIFICATIONS which says what it is for and who exercises it, that no
justification outlives its permission, and that every requested permission is
named under '## ${MINIMIZATION_SECTION}' of the Protected Customer Data dossier.

This is the gate that replaced the "no write permission of any kind" invariant
the write scopes made impossible to keep: the rule is no longer "never ask for
write", it is never ask for anything you cannot justify.

'dossier-path' defaults to ${DEFAULT_DOSSIER} and
'constants-path' to the compiled ${COMPILED_CONSTANTS.replace('../', '')}.

Exit codes: 0 justified, 1 findings, 2 the gate could not run (no compiled
build, or no readable dossier).
`;

/**
 * @param {string[]} argv
 * @returns {Promise<number>}
 */
async function main(argv) {
	if (argv.includes('--help') || argv.includes('-h')) {
		process.stdout.write(HELP_TEXT);
		return EXIT_OK;
	}

	const positional = argv.filter((argument) => !argument.startsWith('-'));
	if (positional.length > 2) {
		process.stderr.write('scope-justification gate: expected at most a dossier path and a constants path.\n');
		return EXIT_MISCONFIGURED;
	}
	const dossierPath = positional[0] ?? DEFAULT_DOSSIER;
	const constantsPath =
		positional[1] ?? fileURLToPath(new URL(COMPILED_CONSTANTS, import.meta.url));

	const dossierSite = path.relative(process.cwd(), path.resolve(dossierPath)) || dossierPath;
	const constantsSite = path.relative(process.cwd(), path.resolve(constantsPath)) || constantsPath;

	/** @type {Finding[]} */
	let findings;
	/** @type {DeclaredConstants} */
	let constants;
	try {
		constants = await loadConstants(constantsPath);
		findings = checkScopeJustification(constants, readDossier(dossierPath, dossierSite));
	} catch (error) {
		if (error instanceof GateConfigurationError) {
			process.stderr.write(`scope-justification gate: ${error.message}\n`);
			return EXIT_MISCONFIGURED;
		}
		throw error;
	}

	if (findings.length === 0) {
		process.stdout.write(
			`scope-justification gate: ${constants.requestedScopes.length} permissions checked in ` +
				`${constantsSite} and ${dossierSite}, every one justified, attributed and enumerated.\n`,
		);
		return EXIT_OK;
	}

	for (const finding of findings) {
		process.stdout.write(`${formatFinding(finding, CONSTANTS_SOURCE, dossierSite)}\n`);
	}
	process.stdout.write(
		`scope-justification gate: ${findings.length} finding(s). Asking a merchant for a permission nobody ` +
			'wrote a reason for is what this repository stopped doing when it exchanged the "no write ' +
			'permission" invariant for this one.\n',
	);
	return EXIT_FINDINGS;
}

const invokedPath = process.argv[1];
const isEntryPoint = invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href;
if (isEntryPoint) {
	process.exitCode = await main(process.argv.slice(2));
}
