#!/usr/bin/env node
/**
 * English-only gate: fails when a human-visible string of this package is
 * written in Spanish.
 *
 * Designed to be copied verbatim to the sibling repositories; only the scope arguments change.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS EXISTS
 * ---------------------------------------------------------------------------
 * Every other repository of this project writes its user-facing text in
 * Spanish, and its own gate enforces that. This package is the declared,
 * bounded exception: it is published through the Shopify App Store, its
 * reviewers read English, and its merchants are not only Spanish. An exception
 * that nobody measures becomes a licence within a month, which is why the
 * exception ships with the gate that bounds it instead of with a paragraph
 * asking people to remember.
 *
 * ---------------------------------------------------------------------------
 * USAGE
 * ---------------------------------------------------------------------------
 *     node scripts/check-english-only.mjs <path> [<path>...] [--allowlist <file>]
 *
 * The frozen invocation of this repository lives in `package.json` as
 * `check:english` and is
 * `node scripts/check-english-only.mjs src docs README.md shopify.app.toml .env.example`.
 *
 * THE ARGUMENT LIST IS THE ONLY DEFINITION OF WHAT IS SWEPT. This file hardcodes
 * no path — that is what lets it be copied into a sibling repository unchanged —
 * so a target dropped from `package.json` is a tree that stops being read, and
 * the run stays green while it happens. `test/checkEnglishOnly.test.ts` is what
 * stops that: it reads the frozen invocation out of `package.json`, asserts that
 * every target above is still named, and sweeps whatever it found. A trim goes
 * red there, naming the command that has to be restored.
 *
 * THE LAST TWO TARGETS WERE ADDED BY THE WRITE-PERMISSION CHANGE, and the reason
 * is that both carry text a person reads and neither is source or documentation:
 * the manifest declares the application name, the handle and the block comments
 * that explain the seven permissions, and the environment example is the file a
 * maintainer opens first, whose hash comments explain what each variable is for.
 * They were outside the scope for as long as they carried nothing anybody read
 * as prose, and the permissions table put prose in both.
 *
 * TWO DIRECTORIES ARE OUTSIDE THAT SCOPE, and both exclusions are mechanical
 * rather than convenient. A repository that copies this file has to keep its own
 * scope off them for the same two reasons:
 *
 *   - `test/`, because this gate's own self-check fixtures are Spanish BY
 *     DESIGN. Sweeping them would make a correct repository red for ever.
 *   - `scripts/`, because THIS FILE ENUMERATES THE VOCABULARY IT HUNTS. Pointed
 *     at itself it reports its own list — one finding per enumerated entry, plus
 *     every line of prose that names one — which is measured in one command,
 *     `node scripts/check-english-only.mjs scripts`, and is deliberately not
 *     frozen as a number here: a count of a file that counts itself rots on the
 *     next edit of the file. The accented
 *     characters below are written as escapes precisely so that signal (a) never
 *     reports this file — that half IS clean, and a test asserts it stays clean —
 *     but signal (b)'s vocabulary is plain ASCII, and spelling `factura` as a
 *     run of character escapes would make the one list that has to be re-read by
 *     hand unreadable. That is the worse trade, so the scope carries the
 *     decision instead of the source. It is written HERE, next to the list, and
 *     not left for whoever first points the gate at `scripts/` to work out.
 *
 * Each `<path>` is a file or a directory. Directories are walked recursively,
 * skipping `node_modules`, `dist`, `.git` and every other dot-directory.
 *
 * A path that DOES NOT EXIST is skipped with a warning on stderr and does NOT
 * fail the run: `docs/` and `README.md` are written by a later phase, and a
 * gate that dies on a not-yet-written README teaches everyone to stop running
 * it. A path that EXISTS and cannot be read IS an error, exit code 2: "I
 * cannot see it" must never be reported as "it is clean".
 *
 * ---------------------------------------------------------------------------
 * THE SURFACES THIS IS AIMED AT
 * ---------------------------------------------------------------------------
 * A human review of a pull request catches a Spanish sentence in a paragraph
 * it happens to read. It does not catch these four, which is why the scope
 * above is what it is:
 *
 *   1. The screen string module (`src/ui/strings.ts`). Every label the merchant
 *      reads lives there in ONE place, so one Spanish entry ships to every
 *      merchant and appears in no diff anybody re-reads. Reached as a source
 *      file: its string literals are inspected.
 *   2. The exception messages (`src/contract/errors.ts`). They are written once
 *      and read only when something breaks, which is precisely when nobody is
 *      reviewing. Reached the same way.
 *   3. The catalog listing copy. It is prose in `docs/`, it is what the App
 *      Store reviewer reads first, and it is the text most likely to be drafted
 *      in Spanish and translated later. Reached as Markdown prose.
 *   4. Every document of the repository, `README.md` included. Reached because
 *      the scope names the directory and not a list of files, so a document
 *      added tomorrow is swept without anybody remembering to add it.
 *
 *   5. The app manifest and the environment example, both named as files rather
 *      than reached through a directory. They are configuration that carries
 *      prose: the permissions block of the manifest and the variable comments of
 *      the example both explain, in sentences, what seven permissions are for.
 *
 * If human-visible text ever lands outside those five, the scope argument in
 * `package.json` has to grow again. That is a `package.json` edit, not a change
 * to this file — and the self-check has to grow with it, or the new target is a
 * target nothing pins.
 *
 * ---------------------------------------------------------------------------
 * FILE KINDS
 * ---------------------------------------------------------------------------
 *   - `.ts` `.mts` `.mjs` `.js` — only string literal contents and comment
 *     bodies are inspected. Identifiers, keys and type names are code, not
 *     human-visible text, and flagging them would make the gate unusable.
 *   - `.md` — the whole prose except code: fenced blocks and inline code spans
 *     are removed before inspection.
 *   - `.json` `.toml` `.txt` `.html` — every line, as plain text. These carry
 *     configuration and copy in equal measure and have no cheap way to tell the
 *     two apart, so the conservative reading wins: inspect everything. A hash
 *     comment is a line like any other and is inspected with the rest, which is
 *     what puts the commentary of the app manifest under the gate.
 *   - every other extension is ignored WHEN THE WALK FOUND IT, and inspected as
 *     plain text WHEN IT WAS NAMED on the command line. The asymmetry is the
 *     point: a walk cannot ask whether an unknown extension holds prose, while
 *     somebody who typed the path has already answered that question. Without
 *     the second half, naming `.env.example` collected nothing and the gate
 *     printed "no Spanish found" on a file it had never opened — "I cannot see
 *     it" reported as "it is clean", which is what the exit codes below exist to
 *     make impossible.
 *
 * ---------------------------------------------------------------------------
 * OUTPUT AND EXIT CODES
 * ---------------------------------------------------------------------------
 * One `file:line: <string>` line per finding, followed by an indented line
 * naming the markers that matched.
 *
 *   - 0 — no findings.
 *   - 1 — at least one finding.
 *   - 2 — the gate could not run as configured: an invalid allowlist (empty
 *     reason, a value that is not a list of strings, malformed JSON), an
 *     explicitly requested allowlist file that is missing, no paths given, or a
 *     file that exists and cannot be read.
 *
 * ---------------------------------------------------------------------------
 * KNOWN LIMITATIONS, STATED ON PURPOSE
 * ---------------------------------------------------------------------------
 * This is a SPANISH detector, not a "not English" classifier. It will happily
 * wave through German, Portuguese or nonsense. That is enough, because the
 * declared risk is not "some other language sneaks in": it is that the English
 * exception gets used to smuggle SPANISH back in, which is the one language
 * everybody working on this repository writes by default. A real language
 * classifier would mean a model or a dependency, and both cost more than the
 * risk they would cover.
 *
 * Three smaller limitations, so nobody reads a green run as more than it is.
 * First, a short accent-free Spanish sentence built from none of the enumerated
 * words goes through. Second, a Spanish character written as a JavaScript
 * unicode escape inside a string literal is not decoded, so it is not seen —
 * which is also what makes THIS file safe to sweep, see the note on the
 * character constants below. Third, an enumerated phrase split across two lines
 * is not matched, because segments are produced one per line so that every
 * finding can name the line it is on.
 *
 * ---------------------------------------------------------------------------
 * PORTABILITY, AND WHY THERE IS NOT A SINGLE IMPORT FROM THIS PACKAGE
 * ---------------------------------------------------------------------------
 * The sibling repositories of this epic need exactly this gate. This file is
 * meant to be copied into them unchanged. That is why it imports nothing from
 * this package, reads no `package.json`, assumes no directory layout beyond the
 * paths handed to it on the command line, and uses only Node built-ins with
 * zero npm dependencies. The only thing it looks for on its own is its default
 * allowlist, resolved NEXT TO THIS FILE and never from the working directory,
 * so that copying the pair (script + allowlist) keeps working from any cwd.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * @typedef {object} Finding
 * @property {string} file  Path as it is reported, relative to the cwd when possible.
 * @property {number} line  1-based line number inside that file.
 * @property {string} text  The offending segment, whitespace-collapsed and truncated.
 * @property {string[]} markers  The signals that matched, each one named.
 */

/**
 * @typedef {object} Segment
 * @property {number} line
 * @property {string} text
 */

/* -------------------------------------------------------------------------- */
/* Spanish characters, written as escapes                                      */
/* -------------------------------------------------------------------------- */

/*
 * Every Spanish character below is written as a unicode ESCAPE and never as
 * itself.
 *
 * The reason is mechanical: a sibling repository may point this gate at its own
 * `scripts/` directory, and a file that carries the characters it hunts reports
 * ITSELF on every run. The fix for that would be to exempt the gate from its
 * own sweep, which is the beginning of a gate that stops meaning anything. The
 * escapes are not decoded by the extractor (see the limitation above), so this
 * file is clean under its own rules, honestly and not by exemption.
 */
const A_ACUTE = '\u{00E1}';
const E_ACUTE = '\u{00E9}';
const I_ACUTE = '\u{00ED}';
const O_ACUTE = '\u{00F3}';
const U_ACUTE = '\u{00FA}';
const U_DIAERESIS = '\u{00FC}';
const N_TILDE = '\u{00F1}';

const A_ACUTE_UPPER = '\u{00C1}';
const E_ACUTE_UPPER = '\u{00C9}';
const I_ACUTE_UPPER = '\u{00CD}';
const O_ACUTE_UPPER = '\u{00D3}';
const U_ACUTE_UPPER = '\u{00DA}';
const U_DIAERESIS_UPPER = '\u{00DC}';
const N_TILDE_UPPER = '\u{00D1}';

const INVERTED_QUESTION = '\u{00BF}';
const INVERTED_EXCLAMATION = '\u{00A1}';

/* -------------------------------------------------------------------------- */
/* Signal (a): characters that only Spanish writes                             */
/* -------------------------------------------------------------------------- */

/**
 * SIGNAL (A) — characters exclusive to Spanish.
 *
 * The two inverted opening marks and the accented vowels in both cases, plus
 * the n with a tilde. One match is evidence: none of them belongs in an English
 * sentence, and an English text that needs one is naming something Spanish,
 * which is what the allowlist is for.
 *
 * `u` with a diaeresis is included even though German writes it too. This
 * repository has no German in it and no reason to acquire any, and leaving it
 * out would wave through the Spanish words that carry it. If a German loanword
 * ever earns its place, it goes in the allowlist with its reason.
 *
 * The grave-accented vowels (`a`, `e`, `o`) are NOT here: they are Catalan,
 * French and Italian, not the language this gate is aimed at, and the project
 * ships a Catalan locale whose proper nouns would report constantly.
 *
 * TYPOGRAPHY IS NOT A SIGNAL, and this is a measured decision, not an
 * oversight. `src/` of this repository already writes the em dash, the ellipsis
 * character, the angle quotation marks and the euro sign in ENGLISH prose (the
 * frozen contracts of phase 1 and the signature module of phase 2 both do), and
 * all four are ordinary English typography. A gate that reported them would go
 * red on correct English on its first run and would be switched off the same
 * afternoon.
 */
const SPANISH_CHARACTERS = [
	INVERTED_QUESTION,
	INVERTED_EXCLAMATION,
	A_ACUTE,
	E_ACUTE,
	I_ACUTE,
	O_ACUTE,
	U_ACUTE,
	U_DIAERESIS,
	N_TILDE,
	A_ACUTE_UPPER,
	E_ACUTE_UPPER,
	I_ACUTE_UPPER,
	O_ACUTE_UPPER,
	U_ACUTE_UPPER,
	U_DIAERESIS_UPPER,
	N_TILDE_UPPER,
];

const SPANISH_CHARACTER_PATTERN = new RegExp(`[${SPANISH_CHARACTERS.join('')}]`, 'gu');

/* -------------------------------------------------------------------------- */
/* Signal (b): an enumerated vocabulary that English does not contain          */
/* -------------------------------------------------------------------------- */

/**
 * SIGNAL (B) — an ENUMERATED vocabulary of Spanish words and phrases that do
 * not exist in English, matched as WHOLE words and case-insensitively.
 *
 * One match is evidence. The list is enumerated and never derived: a
 * "looks Spanish" heuristic bends with every new word and a derived list is a
 * list nobody has read.
 *
 * WHAT IS DELIBERATELY ABSENT, and why. Words that are ALSO English are not
 * here and must never be added: `no`, `a`, `me`, `sin`, `son`, `van`, `dice`,
 * `pan`, `red`, `mar`. Each of them appears in correct English sentences, and a
 * false positive is paid as noise by every future contributor — a noisy gate is
 * a bypassed gate. The two-letter forms `es` and `en` are absent for a second
 * reason on top of that one: they are the locale codes this project uses
 * everywhere.
 *
 * WHY THE ACCENTED ENTRIES ARE HERE AT ALL, since signal (a) already catches
 * every one of them: the marker they produce names the WORD. A report that says
 * `Spanish word "configuracion"` tells the reader what to rewrite; one that says
 * `Spanish letter "o with an acute accent"` makes them go and look. The
 * redundancy buys a better message and costs one array entry.
 *
 * NUMBER: when a noun is enumerated, its other number is enumerated too — a
 * gate that catches `pedido` and not `pedidos` is a gate somebody walks around
 * by writing the plural. The accent-bearing nouns need no partner, because
 * signal (a) catches every form of them.
 *
 * The accented entries are composed from the escape constants above for the
 * same reason those constants exist.
 */
const SPANISH_VOCABULARY = [
	// Nouns this app would use if one of its messages were written in Spanish.
	// The failure this gate is aimed at is a sentence about an invoice, an order
	// or a store, not a paragraph of literature.
	'factura',
	'facturas',
	'tienda',
	'tiendas',
	'pedido',
	'pedidos',
	'cliente',
	'clientes',
	'empresa',
	'empresas',
	'usuario',
	'usuarios',
	`contrase${N_TILDE}a`,
	`configuraci${O_ACUTE}n`,
	'ajuste',
	'ajustes',

	// Verbs that name the buttons of a settings screen.
	'guardar',
	'cancelar',
	'conectar',
	'desconectar',

	// The two openings of a Spanish error message.
	'error al',
	'no se pudo',

	// Function-word phrases. Written as phrases and never as their single words,
	// because `de`, `la`, `los`, `el`, `con` and `sin` each appear inside correct
	// English text, inside identifiers and inside proper nouns, while the phrase
	// does not.
	'de la',
	'de los',
	'para el',
	'con el',
	'sin el',
	'por favor',

	// Adverbs and quantifiers that carry a whole Spanish sentence with them.
	`tambi${E_ACUTE}n`,
	`aqu${I_ACUTE}`,
	'desde',
	'hasta',
	`seg${U_ACUTE}n`,
	'ninguno',
	'ninguna',
];

/**
 * Word boundaries built by hand instead of with the shorthand.
 *
 * A hyphen counts as a word character, so the English compound `de-duplicate`
 * and a header name such as `Factuarea-Event-Id` do not read as a Spanish
 * word inside them. Letters are matched by their unicode property so that an
 * accented neighbour counts as a word character too, which the shorthand gets
 * wrong.
 */
const WORD_BOUNDARY_BEFORE = '(?<![\\p{L}\\p{N}_-])';
const WORD_BOUNDARY_AFTER = '(?![\\p{L}\\p{N}_-])';

/** @param {string} value */
function escapeForRegExp(value) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/*
 * Longest first, so that the alternation reports `de los` rather than stopping
 * at a shorter entry that overlaps it, and so that `facturas` is reported as
 * itself instead of as a failed attempt at `factura`.
 *
 * The single space inside a phrase becomes `\s+`: the same phrase written with
 * two spaces, or with a tab, is the same phrase.
 */
const SPANISH_VOCABULARY_PATTERN = new RegExp(
	`${WORD_BOUNDARY_BEFORE}(?:${[...SPANISH_VOCABULARY]
		.sort((left, right) => right.length - left.length)
		.map((entry) => escapeForRegExp(entry).replace(/ /g, '\\s+'))
		.join('|')})${WORD_BOUNDARY_AFTER}`,
	'giu',
);

/**
 * Web addresses are removed before signal (b) runs, and ONLY before signal (b).
 *
 * A link to a Spanish page of the product site — `.../es/facturas` — is a
 * legitimate thing for an English document to contain, and its path segments
 * are not prose anybody reads as a sentence. Signal (a) still sees the address,
 * on purpose and asymmetrically: a raw accented character inside a URL is
 * exceptional enough (addresses are percent-encoded in practice) that seeing it
 * is worth more than the noise it might cause.
 *
 * Removal is by REPLACEMENT WITH A SPACE, so a line that is nothing but an
 * address becomes empty and reports nothing, while an address embedded in a
 * sentence leaves the sentence intact and still inspected.
 *
 * IT RUNS BEFORE THE ALLOWLIST, and the order is not cosmetic. It was measured
 * the other way round first: the allowlist removes the product name, the host
 * name of the product site CONTAINS the product name, and cutting it out left
 * `https://www. .com/es/facturas` behind. The address then ended at the space
 * this removal had introduced, its tail survived as prose, and the gate reported
 * a path segment as a Spanish word on a document that was correct English.
 */
const URL_PATTERN = /(?:https?:\/\/|mailto:)[^\s<>"'`)\]]+/giu;

const SOURCE_EXTENSIONS = new Set(['.ts', '.mts', '.mjs', '.js']);
const MARKDOWN_EXTENSIONS = new Set(['.md']);
const PLAIN_TEXT_EXTENSIONS = new Set(['.json', '.toml', '.txt', '.html']);
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist']);

const EXIT_OK = 0;
const EXIT_FINDINGS = 1;
const EXIT_MISCONFIGURED = 2;

const MAX_REPORTED_STRING_LENGTH = 200;

const SCRIPT_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ALLOWLIST_PATH = path.join(SCRIPT_DIRECTORY, 'english-only-allowlist.json');

class GateConfigurationError extends Error {}

/* -------------------------------------------------------------------------- */
/* Arguments                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * @param {string[]} argv
 * @returns {{ help: boolean, targets: string[], allowlistPath: string, allowlistWasRequested: boolean }}
 */
function parseArguments(argv) {
	/** @type {string[]} */
	const targets = [];
	/** @type {string | null} */
	let allowlistPath = null;
	let allowlistWasRequested = false;

	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index] ?? '';

		if (argument === '--allowlist') {
			const value = argv[index + 1];
			if (value === undefined || value.startsWith('--')) {
				throw new GateConfigurationError('--allowlist needs a file path right after it.');
			}
			allowlistPath = value;
			allowlistWasRequested = true;
			index += 1;
			continue;
		}

		if (argument.startsWith('--allowlist=')) {
			const value = argument.slice('--allowlist='.length);
			if (value === '') {
				throw new GateConfigurationError('--allowlist needs a file path right after it.');
			}
			allowlistPath = value;
			allowlistWasRequested = true;
			continue;
		}

		if (argument === '--help' || argument === '-h') {
			return {
				help: true,
				targets: [],
				allowlistPath: DEFAULT_ALLOWLIST_PATH,
				allowlistWasRequested: false,
			};
		}

		if (argument.startsWith('-')) {
			throw new GateConfigurationError(`Unknown option ${argument}.`);
		}

		targets.push(argument);
	}

	if (targets.length === 0) {
		throw new GateConfigurationError(
			'No paths given. Usage: node check-english-only.mjs <path> [<path>...] [--allowlist <file>]',
		);
	}

	return {
		help: false,
		targets,
		allowlistPath: allowlistPath ?? DEFAULT_ALLOWLIST_PATH,
		allowlistWasRequested,
	};
}

/* -------------------------------------------------------------------------- */
/* Allowlist                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Turns the allowlist into the flat list of terms the sweep uses.
 *
 * The accepted shape is `{ "<reason>": ["<term>", ...] }` — THE REASON IS THE
 * KEY. That is the whole point: an entry cannot exist without somebody writing
 * down why it is there, because a bare list of allowed strings becomes, within
 * a few commits, a place to silence the gate rather than a record of decisions.
 *
 * An already-flat list of terms is accepted too, for a caller that built one
 * itself; the file on disk is always the keyed shape.
 *
 * A malformed allowlist is exit code 2 and never a silent fallback to "no
 * exceptions": that would turn a typo into either a flood of noise or, worse, a
 * green run whose exceptions nobody is applying.
 *
 * @param {unknown} allowlist
 * @param {string} origin  Named in the error message so the reader knows what to fix.
 * @returns {string[]}
 */
function normalizeAllowlist(allowlist, origin) {
	if (allowlist === undefined || allowlist === null) {
		return [];
	}

	/** @type {string[]} */
	const terms = [];

	if (Array.isArray(allowlist)) {
		for (const term of allowlist) {
			if (typeof term !== 'string' || term === '') {
				throw new GateConfigurationError(`The allowlist from ${origin} has a non-string or empty term.`);
			}
			terms.push(term);
		}
	} else if (typeof allowlist === 'object') {
		for (const [reason, value] of Object.entries(allowlist)) {
			if (reason.trim() === '') {
				throw new GateConfigurationError(
					`The allowlist from ${origin} has an entry with an empty reason. The reason is the key: an exception without a written reason is not an exception.`,
				);
			}
			if (!Array.isArray(value)) {
				throw new GateConfigurationError(
					`The allowlist from ${origin} maps the reason "${reason}" to something that is not a list of terms.`,
				);
			}
			for (const term of value) {
				if (typeof term !== 'string' || term === '') {
					throw new GateConfigurationError(
						`The allowlist from ${origin} has a non-string or empty term under the reason "${reason}".`,
					);
				}
				terms.push(term);
			}
		}
	} else {
		throw new GateConfigurationError(
			`The allowlist from ${origin} must be an object mapping a reason to a list of terms.`,
		);
	}

	// Longest first, so that a long term is removed as a whole instead of being
	// cut in half by a shorter entry that overlaps it.
	terms.sort((left, right) => right.length - left.length);
	return terms;
}

/**
 * @param {string} allowlistPath
 * @param {boolean} allowlistWasRequested
 * @returns {string[]}
 */
function loadAllowlist(allowlistPath, allowlistWasRequested) {
	let contents;
	try {
		contents = readFileSync(allowlistPath, 'utf8');
	} catch (error) {
		const code = error instanceof Error ? /** @type {{ code?: string }} */ (error).code : undefined;
		if (code === 'ENOENT' && !allowlistWasRequested) {
			process.stderr.write(
				`warning: no allowlist found next to the gate at ${allowlistPath}; running with no exceptions.\n`,
			);
			return [];
		}
		throw new GateConfigurationError(
			`Cannot read the allowlist at ${allowlistPath}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	let parsed;
	try {
		parsed = JSON.parse(contents);
	} catch (error) {
		throw new GateConfigurationError(
			`The allowlist at ${allowlistPath} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	return normalizeAllowlist(parsed, allowlistPath);
}

/**
 * Removes every allowlisted term from a text before the two signals run.
 *
 * Matching is case-INSENSITIVE, so an allowlisted proper noun does not have to
 * be listed once per capitalisation. Signal (b) is case-insensitive too, so
 * anything else would let a shouted heading through the exception it was
 * granted in lowercase.
 *
 * An allowlisted term whitens ITSELF and nothing else: the rest of the text is
 * still inspected. Whitening the whole line would make one legitimate proper
 * noun a free pass for the Spanish sentence wrapped around it.
 *
 * Removal replaces the term with a SPACE rather than with nothing, so that
 * cutting a term out of the middle of a word cannot glue its two halves into a
 * new word that then matches.
 *
 * @param {string} text
 * @param {string[]} terms
 * @returns {string}
 */
function stripAllowlistedTerms(text, terms) {
	let result = text;
	for (const term of terms) {
		const pattern = new RegExp(escapeForRegExp(term), 'giu');
		result = result.replace(pattern, ' ');
	}
	return result;
}

/* -------------------------------------------------------------------------- */
/* Source extraction                                                           */
/* -------------------------------------------------------------------------- */

const REGEX_CAN_FOLLOW = new Set([
	'(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^',
]);
const REGEX_CAN_FOLLOW_KEYWORD = new Set([
	'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'do', 'else', 'yield', 'await', 'case',
]);

/**
 * Extracts the inspectable text of a source file: string literal contents and
 * comment bodies, one segment PER LINE so that every finding can name the line
 * it is on.
 *
 * This is a small lexer rather than a set of regular expressions because the
 * dangerous failure of a regex-based scanner is not noise, it is SILENCE: a
 * quote inside a comment desynchronises the match, the rest of the file stops
 * being inspected, and the gate still reports green. For the same reason an
 * unterminated single- or double-quoted string is closed at the end of its line
 * instead of swallowing everything after it.
 *
 * @param {string} text
 * @returns {Segment[]}
 */
function extractSourceSegments(text) {
	const MODE_CODE = 0;
	const MODE_LINE_COMMENT = 1;
	const MODE_BLOCK_COMMENT = 2;
	const MODE_SINGLE_QUOTE = 3;
	const MODE_DOUBLE_QUOTE = 4;
	const MODE_TEMPLATE = 5;
	const MODE_REGEX = 6;

	/** @type {Segment[]} */
	const segments = [];
	let mode = MODE_CODE;
	let buffer = '';
	let bufferLine = 1;
	let line = 1;
	let index = 0;

	/** Brace depth of the `${ ... }` holes we are currently inside of. @type {number[]} */
	const templateFrames = [];
	let braceDepth = 0;

	let previousSignificantChar = '';
	let previousWord = '';
	let currentWord = '';
	let regexInCharacterClass = false;

	const flush = () => {
		// A docblock line arrives as ` * text`; the leading marker is layout, not
		// text, and reporting it would put noise in front of every finding.
		const cleaned = mode === MODE_BLOCK_COMMENT ? buffer.replace(/^\s*\*+ ?/, '') : buffer;
		if (cleaned.trim() !== '') {
			segments.push({ line: bufferLine, text: cleaned });
		}
		buffer = '';
	};

	const startBuffer = () => {
		buffer = '';
		bufferLine = line;
	};

	/** @param {string} character */
	const isWordChar = (character) => /[A-Za-z0-9_$]/.test(character);

	while (index < text.length) {
		// `index < text.length` guarantees both reads below; the fallbacks exist
		// only so that the checker does not have to be told twice.
		const character = text[index] ?? '';
		const next = text[index + 1] ?? '';

		if (mode === MODE_CODE) {
			if (character === '\n') {
				line += 1;
				index += 1;
				continue;
			}

			if (isWordChar(character)) {
				currentWord += character;
			} else if (currentWord !== '') {
				previousWord = currentWord;
				currentWord = '';
			}

			if (character === '/' && next === '/') {
				mode = MODE_LINE_COMMENT;
				index += 2;
				startBuffer();
				continue;
			}
			if (character === '/' && next === '*') {
				mode = MODE_BLOCK_COMMENT;
				index += 2;
				startBuffer();
				continue;
			}
			if (character === '/') {
				const canBeRegex =
					previousSignificantChar === '' ||
					REGEX_CAN_FOLLOW.has(previousSignificantChar) ||
					(isWordChar(previousSignificantChar) && REGEX_CAN_FOLLOW_KEYWORD.has(previousWord));
				if (canBeRegex) {
					mode = MODE_REGEX;
					regexInCharacterClass = false;
					index += 1;
					continue;
				}
			}
			if (character === "'") {
				mode = MODE_SINGLE_QUOTE;
				index += 1;
				startBuffer();
				continue;
			}
			if (character === '"') {
				mode = MODE_DOUBLE_QUOTE;
				index += 1;
				startBuffer();
				continue;
			}
			if (character === '`') {
				mode = MODE_TEMPLATE;
				index += 1;
				startBuffer();
				continue;
			}
			if (character === '{') {
				braceDepth += 1;
			} else if (character === '}') {
				if (braceDepth === 0 && templateFrames.length > 0) {
					braceDepth = templateFrames.pop() ?? 0;
					mode = MODE_TEMPLATE;
					index += 1;
					startBuffer();
					continue;
				}
				braceDepth = Math.max(0, braceDepth - 1);
			}

			if (!/\s/.test(character)) {
				previousSignificantChar = character;
			}
			index += 1;
			continue;
		}

		if (mode === MODE_LINE_COMMENT) {
			if (character === '\n') {
				flush();
				line += 1;
				mode = MODE_CODE;
				previousSignificantChar = ';';
				index += 1;
				continue;
			}
			buffer += character;
			index += 1;
			continue;
		}

		if (mode === MODE_BLOCK_COMMENT) {
			if (character === '*' && next === '/') {
				flush();
				mode = MODE_CODE;
				previousSignificantChar = ';';
				index += 2;
				continue;
			}
			if (character === '\n') {
				flush();
				line += 1;
				bufferLine = line;
				index += 1;
				continue;
			}
			buffer += character;
			index += 1;
			continue;
		}

		if (mode === MODE_SINGLE_QUOTE || mode === MODE_DOUBLE_QUOTE) {
			const quote = mode === MODE_SINGLE_QUOTE ? "'" : '"';
			if (character === '\\') {
				buffer += character + next;
				if (next === '\n') {
					line += 1;
				}
				index += 2;
				continue;
			}
			if (character === quote) {
				flush();
				mode = MODE_CODE;
				previousSignificantChar = quote;
				index += 1;
				continue;
			}
			if (character === '\n') {
				// Unterminated literal: recover at the newline instead of
				// swallowing the rest of the file.
				flush();
				line += 1;
				mode = MODE_CODE;
				previousSignificantChar = ';';
				index += 1;
				continue;
			}
			buffer += character;
			index += 1;
			continue;
		}

		if (mode === MODE_TEMPLATE) {
			if (character === '\\') {
				buffer += character + next;
				if (next === '\n') {
					line += 1;
				}
				index += 2;
				continue;
			}
			if (character === '`') {
				flush();
				mode = MODE_CODE;
				previousSignificantChar = '`';
				index += 1;
				continue;
			}
			if (character === '$' && next === '{') {
				flush();
				templateFrames.push(braceDepth);
				braceDepth = 0;
				mode = MODE_CODE;
				previousSignificantChar = '{';
				index += 2;
				continue;
			}
			if (character === '\n') {
				flush();
				line += 1;
				bufferLine = line;
				index += 1;
				continue;
			}
			buffer += character;
			index += 1;
			continue;
		}

		if (mode === MODE_REGEX) {
			if (character === '\\') {
				index += 2;
				continue;
			}
			if (character === '\n') {
				// A regular expression literal cannot span lines: this was a
				// division after all. Recover instead of desynchronising.
				line += 1;
				mode = MODE_CODE;
				index += 1;
				continue;
			}
			if (character === '[') {
				regexInCharacterClass = true;
			} else if (character === ']') {
				regexInCharacterClass = false;
			} else if (character === '/' && !regexInCharacterClass) {
				mode = MODE_CODE;
				previousSignificantChar = ')';
				index += 1;
				continue;
			}
			index += 1;
			continue;
		}
	}

	flush();
	return segments;
}

/* -------------------------------------------------------------------------- */
/* Markdown extraction                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Extracts the prose of a Markdown file: every line except code.
 *
 * Fenced blocks (three or more backticks or tildes, closed by a fence of the
 * same character and at least the same length) are dropped whole, and inline
 * code spans are removed from the lines that survive. Indented code blocks are
 * NOT dropped: telling them apart from an indented list item needs a real
 * Markdown parser, which would be a dependency. A snippet that trips the gate
 * goes inside a fence.
 *
 * @param {string} text
 * @returns {Segment[]}
 */
function extractMarkdownSegments(text) {
	const lines = text.split(/\r?\n/);
	/** @type {Segment[]} */
	const segments = [];
	/** @type {{ character: string, length: number } | null} */
	let fence = null;

	for (let index = 0; index < lines.length; index += 1) {
		const rawLine = lines[index] ?? '';
		const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(rawLine);
		const fenceRun = fenceMatch?.[1] ?? '';

		if (fence !== null) {
			if (fenceRun !== '' && fenceRun[0] === fence.character && fenceRun.length >= fence.length) {
				fence = null;
			}
			continue;
		}

		if (fenceRun !== '') {
			fence = { character: fenceRun[0] ?? '`', length: fenceRun.length };
			continue;
		}

		const withoutInlineCode = rawLine.replace(/(`+)[^`]*?\1/g, ' ');
		if (withoutInlineCode.trim() !== '') {
			segments.push({ line: index + 1, text: withoutInlineCode });
		}
	}

	return segments;
}

/* -------------------------------------------------------------------------- */
/* Plain text extraction                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Every non-blank line of a file whose whole content is inspectable.
 *
 * Used for `.json`, `.toml`, `.txt` and `.html`, where configuration and copy
 * sit side by side and nothing cheap tells them apart.
 *
 * @param {string} text
 * @returns {Segment[]}
 */
function extractPlainTextSegments(text) {
	const lines = text.split(/\r?\n/);
	/** @type {Segment[]} */
	const segments = [];

	for (let index = 0; index < lines.length; index += 1) {
		const rawLine = lines[index] ?? '';
		if (rawLine.trim() !== '') {
			segments.push({ line: index + 1, text: rawLine });
		}
	}

	return segments;
}

/* -------------------------------------------------------------------------- */
/* Detection                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Runs the two signals over one segment and names everything that matched.
 *
 * The two signals read two DIFFERENT haystacks built from the same segment:
 * signal (a) sees the text with web addresses intact, signal (b) sees it with
 * them removed. Both are whitened by the allowlist, and for signal (b) the
 * removal happens FIRST, for the reason written on `URL_PATTERN`.
 *
 * @param {string} text  The raw segment.
 * @param {string[]} terms  The flattened allowlist.
 * @returns {string[]}
 */
function findSpanishMarkers(text, terms) {
	/** @type {string[]} */
	const markers = [];
	const seen = new Set();

	/**
	 * @param {RegExp} pattern
	 * @param {string} label
	 * @param {string} haystack
	 */
	const collect = (pattern, label, haystack) => {
		pattern.lastIndex = 0;
		let match;
		while ((match = pattern.exec(haystack)) !== null) {
			const found = match[0];
			const key = `${label}:${found.toLowerCase()}`;
			if (!seen.has(key)) {
				seen.add(key);
				markers.push(`${label} "${found}"`);
			}
			if (found === '') {
				pattern.lastIndex += 1;
			}
		}
	};

	collect(SPANISH_CHARACTER_PATTERN, 'Spanish character', stripAllowlistedTerms(text, terms));
	collect(
		SPANISH_VOCABULARY_PATTERN,
		'Spanish word',
		stripAllowlistedTerms(text.replace(URL_PATTERN, ' '), terms),
	);

	return markers;
}

/** @param {string} text */
function formatReportedString(text) {
	const collapsed = text.replace(/\s+/g, ' ').trim();
	if (collapsed.length <= MAX_REPORTED_STRING_LENGTH) {
		return collapsed;
	}
	return `${collapsed.slice(0, MAX_REPORTED_STRING_LENGTH)}...`;
}

/* -------------------------------------------------------------------------- */
/* Walking                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * @param {string} target
 * @param {{ filePath: string, kind: 'source' | 'markdown' | 'plain' }[]} collected
 * @param {string[]} warnings
 * @param {boolean} named
 *        True when this path was NAMED on the command line, false when the walk
 *        reached it. A named file is always inspected; a walked one has to carry
 *        a known extension. See the note on FILE KINDS in the header.
 */
function collectFiles(target, collected, warnings, named) {
	let stats;
	try {
		stats = statSync(target);
	} catch (error) {
		const code = error instanceof Error ? /** @type {{ code?: string }} */ (error).code : undefined;
		if (code === 'ENOENT') {
			warnings.push(`skipping ${target}: it does not exist yet.`);
			return;
		}
		throw new GateConfigurationError(
			`Cannot inspect ${target}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	if (stats.isDirectory()) {
		let entries;
		try {
			entries = readdirSync(target, { withFileTypes: true });
		} catch (error) {
			throw new GateConfigurationError(
				`Cannot read the directory ${target}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
			// `.git` needs no entry of its own: every dot-directory is skipped,
			// which also covers `.github`, `.cache` and whatever appears next.
			if (entry.isDirectory() && (SKIPPED_DIRECTORIES.has(entry.name) || entry.name.startsWith('.'))) {
				continue;
			}
			collectFiles(path.join(target, entry.name), collected, warnings, false);
		}
		return;
	}

	const extension = path.extname(target).toLowerCase();
	if (SOURCE_EXTENSIONS.has(extension)) {
		collected.push({ filePath: target, kind: 'source' });
		return;
	}
	if (MARKDOWN_EXTENSIONS.has(extension)) {
		collected.push({ filePath: target, kind: 'markdown' });
		return;
	}
	if (PLAIN_TEXT_EXTENSIONS.has(extension)) {
		collected.push({ filePath: target, kind: 'plain' });
		return;
	}

	// A file NAMED on the command line is inspected whatever its extension, as
	// plain text. Dropping it would report "no Spanish found" on a run that never
	// opened it, which is the one outcome the exit codes of this gate exist to
	// make impossible; `.env.example` is exactly that case and was silently
	// unread until this rule existed. A walked file is not treated this way on
	// purpose: the walk cannot ask whether an unknown extension holds prose,
	// while somebody who types the path has already answered that question.
	if (named) {
		collected.push({ filePath: target, kind: 'plain' });
	}
}

/** @param {string} filePath */
function displayPath(filePath) {
	const relative = path.relative(process.cwd(), filePath);
	if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
		return filePath;
	}
	return relative;
}

/* -------------------------------------------------------------------------- */
/* The sweep                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Sweeps `paths` and returns every finding, in file order and then line order.
 *
 * This is the seam the self-check test uses, and the only exported one. `main`
 * is a thin shell around it that turns findings into output and an exit code.
 *
 * A path that does not exist produces a warning on stderr and no finding; a
 * path that exists and cannot be read throws, because "I cannot see it" is not
 * "it is clean".
 *
 * @param {string[]} paths  Files or directories, walked recursively.
 * @param {Record<string, string[]> | string[] | undefined} [allowlist]
 *        The keyed allowlist (reason -> terms), or an already-flat list of
 *        terms. Omitted, the allowlist next to this script is loaded.
 * @returns {Finding[]}
 */
export function scan(paths, allowlist) {
	const terms =
		allowlist === undefined
			? loadAllowlist(DEFAULT_ALLOWLIST_PATH, false)
			: normalizeAllowlist(allowlist, 'the caller');

	/** @type {{ filePath: string, kind: 'source' | 'markdown' | 'plain' }[]} */
	const collected = [];
	/** @type {string[]} */
	const warnings = [];

	for (const target of paths) {
		collectFiles(target, collected, warnings, true);
	}

	for (const warning of warnings) {
		process.stderr.write(`warning: ${warning}\n`);
	}

	/** @type {Finding[]} */
	const findings = [];

	for (const { filePath, kind } of collected) {
		let contents;
		try {
			contents = readFileSync(filePath, 'utf8');
		} catch (error) {
			throw new GateConfigurationError(
				`Cannot read ${displayPath(filePath)}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}

		/** @type {Segment[]} */
		let segments;
		if (kind === 'source') {
			segments = extractSourceSegments(contents);
		} else if (kind === 'markdown') {
			segments = extractMarkdownSegments(contents);
		} else {
			segments = extractPlainTextSegments(contents);
		}

		for (const segment of segments) {
			const markers = findSpanishMarkers(segment.text, terms);
			if (markers.length > 0) {
				findings.push({
					file: displayPath(filePath),
					line: segment.line,
					text: formatReportedString(segment.text),
					markers,
				});
			}
		}
	}

	return findings;
}

/* -------------------------------------------------------------------------- */
/* Entry point                                                                 */
/* -------------------------------------------------------------------------- */

const HELP_TEXT = `English-only gate.

  node check-english-only.mjs <path> [<path>...] [--allowlist <file>]

Fails when a human-visible string is written in Spanish. Inspects the string
literals and comments of .ts/.mts/.mjs/.js sources, the prose of .md documents
and every line of .json/.toml/.txt/.html files. A file NAMED on the command line
is inspected as plain text whatever its extension; inside a directory, only the
extensions above are collected. Paths that do not exist are skipped with a
warning.

Exit codes: 0 clean, 1 findings, 2 the gate could not run as configured.
`;

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function main(argv) {
	/** @type {{ help: boolean, targets: string[], allowlistPath: string, allowlistWasRequested: boolean }} */
	let options;
	try {
		options = parseArguments(argv);
	} catch (error) {
		if (error instanceof GateConfigurationError) {
			process.stderr.write(`english-only gate: ${error.message}\n`);
			return EXIT_MISCONFIGURED;
		}
		throw error;
	}

	if (options.help) {
		process.stdout.write(HELP_TEXT);
		return EXIT_OK;
	}

	/** @type {Finding[]} */
	let findings;
	try {
		const terms = loadAllowlist(options.allowlistPath, options.allowlistWasRequested);
		findings = scan(options.targets, terms);
	} catch (error) {
		if (error instanceof GateConfigurationError) {
			process.stderr.write(`english-only gate: ${error.message}\n`);
			return EXIT_MISCONFIGURED;
		}
		throw error;
	}

	if (findings.length === 0) {
		process.stdout.write('english-only gate: no Spanish found.\n');
		return EXIT_OK;
	}

	for (const finding of findings) {
		process.stdout.write(`${finding.file}:${finding.line}: ${finding.text}\n`);
		process.stdout.write(`    markers: ${finding.markers.join(', ')}\n`);
	}
	process.stdout.write(
		`english-only gate: ${findings.length} finding(s). Rewrite the text in English, or add the term to ${displayPath(options.allowlistPath)} under a written reason if it is a proper noun or a Spanish tax term that has to stay.\n`,
	);
	return EXIT_FINDINGS;
}

/*
 * Run only when this file IS the process entry point.
 *
 * Without the guard, importing the module to test it would run the whole gate
 * with the test runner's own arguments, and the self-check would be measuring
 * the wrong thing while looking green.
 */
const entryPoint = process.argv[1];
if (entryPoint !== undefined && import.meta.url === pathToFileURL(entryPoint).href) {
	process.exitCode = main(process.argv.slice(2));
}
