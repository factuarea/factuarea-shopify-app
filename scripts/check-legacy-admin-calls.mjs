#!/usr/bin/env node
/**
 * Legacy Admin API gate: zero REST-style calls in the publishable code.
 *
 * The App Store review checks four things about this app and suspends it for any
 * one of them. This gate owns one of the four: that not a single request to the
 * Shopify Admin API is written in the legacy REST resource style. The only path
 * this app is allowed to build is the single GraphQL endpoint,
 * `/admin/api/<version>/graphql.json`, which `src/admin/graphqlClient.ts`
 * composes; every other `/admin/.../<resource>.json` is a REST call and is a
 * finding.
 *
 * A review rejection costs a submission round with no published timetable. Thirty
 * lines of scanning are cheaper than trusting that nobody adds one.
 *
 * ## Usage
 *
 *     node scripts/check-legacy-admin-calls.mjs [path]
 *
 * `path` defaults to `src`, the publishable code — the same tree the container
 * image ships. `test/`, `scripts/` and `docs/` are deliberately OUT of scope:
 * they are excluded from the image by `.dockerignore`, and they are where the
 * legacy shape is legitimately WRITTEN DOWN (this file writes it three times).
 * A path may be a directory, walked recursively, or a single file; the tests of
 * this gate point it at one fixture file at a time.
 *
 * Output is one `file:line: <match>` line per finding, followed by an indented
 * line quoting the literal it was found in. Exit codes:
 *
 *   - 0 — no findings ("0 findings" is printed, so a run is never silent).
 *   - 1 — at least one finding.
 *   - 2 — the gate could not run: the path does not exist, a file cannot be
 *     read, or the allowlist below is malformed. "I cannot see it" is never
 *     reported as "it is clean"; that is the phantom guardrail this repository
 *     is built to avoid.
 *
 * ## Why the sweep looks at the URL SHAPE and never at a bare word
 *
 * This is the decision that makes the gate usable, and it is written here because
 * the naive version of this script fails on the very files that exist to forbid
 * what it looks for. Searching for the word `REST`, or for `.json`, or for
 * `/admin/api/` on its own, puts this repository permanently red: `docs/` explain
 * the prohibition, `design.md` in the monorepo names the forbidden shape twice,
 * every docblock that says "not the REST style" contains the words, and this
 * file spells the whole path out in prose. A gate that goes red on the document
 * describing the rule is a gate everyone learns to bypass, and a bypassed gate
 * protects nothing.
 *
 * So the sweep answers a narrower and far more useful question: does a STRING
 * this program builds contain the legacy path shape? Two consequences follow, and
 * both are on purpose:
 *
 *   - comments and docblocks are removed before matching, so naming the legacy
 *     style in order to forbid it is free;
 *   - only string and template literals are inspected, so identifiers, type
 *     names and object keys never trip it.
 *
 * Template literals are matched WHOLE, holes included, because the realistic way
 * to write a legacy call is not a hardcoded literal — the version always comes
 * from configuration:
 *
 *     `https://${shop}/admin/api/${apiVersion}/orders.json`   // caught
 *     `https://${shop}/admin/api/${apiVersion}/graphql.json`  // the one allowed path
 *
 * A scanner that split a template at its holes would see `/admin/api/` and
 * `/orders.json` as two harmless fragments and report green on the exact form
 * that gets the app rejected.
 *
 * ## Limitations, stated rather than implied
 *
 *   - A path assembled by CONCATENATION across separate literals
 *     (`'/admin/api/' + version + '/orders.json'`) is not seen. Detecting it
 *     needs a real evaluator; what makes the omission acceptable is that
 *     `src/admin/graphqlClient.ts` is the single outbound emitter of this app,
 *     so any other request is visible in review as a second emitter, which is a
 *     much larger and more obvious thing than a URL shape.
 *   - A character written as a unicode escape inside a literal is not decoded,
 *     so `/admin/...` goes through. Same reasoning: deliberate evasion is
 *     not the risk this gate covers; an honest addition by someone who did not
 *     read the docs is.
 *   - A regular expression literal that DESCRIBES the legacy shape is not a
 *     call, and is skipped along with the rest of the regex syntax.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * The default scan root: the publishable code and nothing else.
 *
 * Resolved against the current working directory, which every npm script runs
 * from the package root.
 */
const DEFAULT_ROOT = 'src';

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'coverage']);

const EXIT_OK = 0;
const EXIT_FINDINGS = 1;
const EXIT_MISCONFIGURED = 2;

const MAX_REPORTED_LITERAL_LENGTH = 160;

class GateConfigurationError extends Error {}

/* -------------------------------------------------------------------------- */
/* The pattern                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * An Admin API version as it can appear inside a built URL.
 *
 * Three spellings, and all three are real: the dated form Shopify publishes
 * (`2026-01`), the `unstable` channel, and a template hole — which is how this
 * app writes it, because the version is pinned in configuration and read through
 * `resolveApiVersion()`. Leaving the hole out would blind the gate to the only
 * form anybody actually writes.
 */
const API_VERSION = '(?:\\d{4}-\\d{2}|unstable|\\$\\{[^}]*\\})';

/**
 * The rest of a path, up to but not including the delimiter that ends the
 * literal. `\x60` is the backtick, spelled as an escape so that this class can
 * live inside any kind of quoting without a second layer of escaping. Lazy on
 * purpose: `.json` has to be the FIRST one found, so that a literal holding two
 * paths reports two findings instead of one that spans both.
 */
const PATH_TAIL = '[^\'"\\x60\\s]*?';

/**
 * The legacy REST resource shape, in its two spellings, minus the one endpoint
 * that is allowed.
 *
 * Alternative 1 — versioned: `/admin/api/<version>/<resource>.json`, which is
 * every REST call written this decade. `graphql.json` is excluded right after
 * the version, because that exact path IS the permitted single endpoint.
 *
 * Alternative 2 — unversioned: `/admin/<resource>.json`, the older form that
 * still resolves. Its lookahead has to exclude `api/<version>/` explicitly, and
 * that exclusion is not decoration: without it the permitted GraphQL path
 * matches this alternative. Measured — for `/admin/api/2026-01/graphql.json`,
 * alternative 2 would read `api` as the resource, swallow `/2026-01/graphql`
 * as the tail and land on `.json`, turning the one endpoint this app is built
 * around into a permanent red. The `.json` suffix is required by both, which is
 * what keeps `/admin/apps/<handle>` — the address this app redirects a merchant
 * back to after authorisation — out of the findings.
 *
 * Case-insensitive by choice: a real Shopify path is lowercase, so matching
 * loosely can only add findings, and the cost of a false negative here is a
 * failed review while the cost of a false positive is one allowlist entry with a
 * written reason.
 */
const LEGACY_ADMIN_PATH_PATTERN = new RegExp(
	`\\/admin\\/api\\/${API_VERSION}\\/(?!graphql\\.json)${PATH_TAIL}\\.json` +
		'|' +
		`\\/admin\\/(?!api\\/${API_VERSION}\\/)(?!graphql\\.json)[a-z_][a-z0-9_-]*(?:\\/${PATH_TAIL})?\\.json`,
	'gi',
);

/**
 * Files exempted from the sweep, keyed by the REASON they are exempt.
 *
 * The shape is `{ "<reason>": ["<repository-relative path>", ...] }` — the
 * reason is the KEY, so an entry cannot exist without someone writing down why.
 *
 * It is EMPTY, and that is the expected steady state rather than an oversight:
 * there is no legitimate reason for the publishable code of this app to build a
 * REST path, because the single GraphQL endpoint is the only address it is
 * allowed to call. The list exists so that the day somebody believes they have
 * found one, the cheapest way out is writing the reason down here — where a
 * reviewer sees it — instead of loosening the pattern, where nobody would.
 *
 * @type {Readonly<Record<string, readonly string[]>>}
 */
const ALLOWLIST = Object.freeze({});

/**
 * Flattens the allowlist into a set of paths, validating its shape on the way.
 *
 * A malformed allowlist is a misconfiguration and never a silent fallback to
 * "no exceptions": a typo would otherwise decide policy.
 *
 * @returns {Set<string>}
 */
function allowlistedPaths() {
	/** @type {Set<string>} */
	const paths = new Set();

	for (const [reason, value] of Object.entries(ALLOWLIST)) {
		if (reason.trim() === '') {
			throw new GateConfigurationError(
				'The allowlist has an entry with an empty reason. The reason is the key: an exception without a written reason is not an exception.',
			);
		}
		if (!Array.isArray(value)) {
			throw new GateConfigurationError(`The allowlist maps the reason "${reason}" to something that is not a list of paths.`);
		}
		for (const entry of value) {
			if (typeof entry !== 'string' || entry.trim() === '') {
				throw new GateConfigurationError(`The allowlist has an empty or non-string path under the reason "${reason}".`);
			}
			paths.add(path.normalize(entry));
		}
	}

	return paths;
}

/* -------------------------------------------------------------------------- */
/* Lexer                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * A string or template literal, as a half-open range of the source text that
 * covers its CONTENT and not its delimiters.
 *
 * @typedef {{ start: number, end: number }} LiteralSpan
 */

const REGEX_CAN_FOLLOW = new Set([
	'(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^',
]);
const REGEX_CAN_FOLLOW_KEYWORD = new Set([
	'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'do', 'else', 'yield', 'await', 'case',
]);

/**
 * Finds every string and template literal of a source file.
 *
 * This is a small lexer rather than a set of regular expressions, and the reason
 * is the same one the sibling English-only gate gives: the dangerous failure of
 * a regex-based scanner is not noise, it is SILENCE. An apostrophe inside a
 * comment — `Shopify's` — desynchronises a naive matcher, and from there the
 * rest of the file stops being inspected while the gate still reports green. The
 * self-check fixture in `test/fixtures/legacy-admin-calls/` contains exactly that
 * apostrophe for this reason.
 *
 * What is skipped, and why:
 *   - line and block comments, because naming the legacy style in order to
 *     forbid it must stay free;
 *   - regular expression literals, because a pattern that describes the shape is
 *     not a request that uses it — and because a `'` or a `/` inside a character
 *     class would otherwise desynchronise everything after it.
 *
 * A template literal is returned WHOLE, `${...}` holes included: see the header
 * of this file for why splitting it at the holes would hide the realistic form
 * of a legacy call.
 *
 * @param {string} text
 * @returns {LiteralSpan[]}
 */
function extractLiteralSpans(text) {
	const MODE_CODE = 0;
	const MODE_LINE_COMMENT = 1;
	const MODE_BLOCK_COMMENT = 2;
	const MODE_SINGLE_QUOTE = 3;
	const MODE_DOUBLE_QUOTE = 4;
	const MODE_TEMPLATE = 5;
	const MODE_REGEX = 6;

	/** @type {LiteralSpan[]} */
	const spans = [];
	let mode = MODE_CODE;
	let index = 0;
	let spanStart = 0;

	/** Start offset of the content of every template literal we are inside of. */
	/** @type {number[]} */
	const templateStarts = [];
	/** Brace depth saved on entering each `${ ... }` hole. */
	/** @type {number[]} */
	const holeDepths = [];
	let braceDepth = 0;

	let previousSignificantChar = '';
	let previousWord = '';
	let currentWord = '';
	let regexInCharacterClass = false;

	/** @param {string} character */
	const isWordChar = (character) => /[A-Za-z0-9_$]/.test(character);

	/** @param {number} end */
	const emit = (end) => {
		if (end > spanStart) {
			spans.push({ start: spanStart, end });
		}
	};

	while (index < text.length) {
		const character = text[index] ?? '';
		const next = text[index + 1] ?? '';

		if (mode === MODE_CODE) {
			if (isWordChar(character)) {
				currentWord += character;
			} else if (currentWord !== '') {
				previousWord = currentWord;
				currentWord = '';
			}

			if (character === '/' && next === '/') {
				mode = MODE_LINE_COMMENT;
				index += 2;
				continue;
			}
			if (character === '/' && next === '*') {
				mode = MODE_BLOCK_COMMENT;
				index += 2;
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
				spanStart = index + 1;
				index += 1;
				continue;
			}
			if (character === '"') {
				mode = MODE_DOUBLE_QUOTE;
				spanStart = index + 1;
				index += 1;
				continue;
			}
			if (character === '`') {
				mode = MODE_TEMPLATE;
				templateStarts.push(index + 1);
				index += 1;
				continue;
			}
			if (character === '{') {
				braceDepth += 1;
			} else if (character === '}') {
				if (braceDepth === 0 && holeDepths.length > 0) {
					braceDepth = holeDepths.pop() ?? 0;
					mode = MODE_TEMPLATE;
					index += 1;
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
				mode = MODE_CODE;
				previousSignificantChar = ';';
			}
			index += 1;
			continue;
		}

		if (mode === MODE_BLOCK_COMMENT) {
			if (character === '*' && next === '/') {
				mode = MODE_CODE;
				previousSignificantChar = ';';
				index += 2;
				continue;
			}
			index += 1;
			continue;
		}

		if (mode === MODE_SINGLE_QUOTE || mode === MODE_DOUBLE_QUOTE) {
			const quote = mode === MODE_SINGLE_QUOTE ? "'" : '"';
			if (character === '\\') {
				index += 2;
				continue;
			}
			if (character === quote) {
				emit(index);
				mode = MODE_CODE;
				previousSignificantChar = quote;
				index += 1;
				continue;
			}
			if (character === '\n') {
				// An unterminated literal: recover at the newline instead of
				// swallowing the rest of the file into one span.
				emit(index);
				mode = MODE_CODE;
				previousSignificantChar = ';';
				index += 1;
				continue;
			}
			index += 1;
			continue;
		}

		if (mode === MODE_TEMPLATE) {
			if (character === '\\') {
				index += 2;
				continue;
			}
			if (character === '`') {
				spanStart = templateStarts.pop() ?? index;
				emit(index);
				mode = MODE_CODE;
				previousSignificantChar = '`';
				index += 1;
				continue;
			}
			if (character === '$' && next === '{') {
				// Into the hole, which is code — but the template's span keeps
				// running, so its content is reported whole.
				holeDepths.push(braceDepth);
				braceDepth = 0;
				mode = MODE_CODE;
				previousSignificantChar = '{';
				index += 2;
				continue;
			}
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

	// A literal left open at end of file: report what it held rather than lose
	// it. It cannot happen in a file that compiles, and losing it silently is
	// the one outcome this gate may not produce.
	if (mode === MODE_SINGLE_QUOTE || mode === MODE_DOUBLE_QUOTE) {
		emit(text.length);
	} else if (mode === MODE_TEMPLATE) {
		spanStart = templateStarts.pop() ?? text.length;
		emit(text.length);
	}

	return spans;
}

/* -------------------------------------------------------------------------- */
/* Scanning                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * One legacy call, located precisely enough to fix without searching.
 *
 * @typedef {{ file: string, line: number, match: string, literal: string }} Finding
 */

/**
 * @param {string} text
 * @returns {number[]} offset of the first character of every line
 */
function lineStartOffsets(text) {
	const offsets = [0];
	for (let index = 0; index < text.length; index += 1) {
		if (text[index] === '\n') {
			offsets.push(index + 1);
		}
	}
	return offsets;
}

/**
 * @param {number[]} offsets
 * @param {number} offset
 * @returns {number} 1-based line number of `offset`
 */
function lineAt(offsets, offset) {
	let low = 0;
	let high = offsets.length - 1;
	while (low < high) {
		const middle = Math.ceil((low + high) / 2);
		if ((offsets[middle] ?? 0) <= offset) {
			low = middle;
		} else {
			high = middle - 1;
		}
	}
	return low + 1;
}

/**
 * @param {string} value
 * @returns {string}
 */
function truncate(value) {
	const collapsed = value.replace(/\s+/g, ' ').trim();
	return collapsed.length <= MAX_REPORTED_LITERAL_LENGTH
		? collapsed
		: `${collapsed.slice(0, MAX_REPORTED_LITERAL_LENGTH)}…`;
}

/**
 * @param {string} target
 * @param {string[]} collected
 * @returns {void}
 */
function collectFiles(target, collected) {
	let stats;
	try {
		stats = statSync(target);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new GateConfigurationError(`Cannot inspect ${target}: ${reason}`);
	}

	if (!stats.isDirectory()) {
		// An explicitly named file is inspected whatever its extension: the
		// caller pointed at it on purpose. Only directory WALKS filter, so that
		// a tree of assets does not become a tree of read errors.
		collected.push(target);
		return;
	}

	let entries;
	try {
		entries = readdirSync(target, { withFileTypes: true });
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new GateConfigurationError(`Cannot read the directory ${target}: ${reason}`);
	}

	for (const entry of [...entries].sort((left, right) => left.name.localeCompare(right.name))) {
		const entryPath = path.join(target, entry.name);
		if (entry.isDirectory()) {
			if (SKIPPED_DIRECTORIES.has(entry.name) || entry.name.startsWith('.')) {
				continue;
			}
			collectFiles(entryPath, collected);
			continue;
		}
		if (SOURCE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
			collected.push(entryPath);
		}
	}
}

/**
 * @param {string} filePath
 * @returns {string}
 */
function displayPath(filePath) {
	const relative = path.relative(process.cwd(), filePath);
	return relative === '' || relative.startsWith('..') || path.isAbsolute(relative) ? filePath : relative;
}

/**
 * Scans a file or a directory tree and returns every legacy Admin API call it
 * finds, in file and then line order.
 *
 * Exported so that the self-check tests can assert on the FINDINGS — file, line
 * and matched text — without parsing stdout, while the command line above keeps
 * being what CI runs. The tests exercise both: the shape of the findings through
 * this function, and the exit codes through a child process, because a gate is
 * only useful if the exit code is right and the message says where to look.
 *
 * @param {string} [rootDir] file or directory to scan; defaults to `src`
 * @returns {Finding[]}
 * @throws {GateConfigurationError} when the path cannot be seen or read
 */
export function scan(rootDir = DEFAULT_ROOT) {
	const exempt = allowlistedPaths();
	/** @type {string[]} */
	const files = [];
	collectFiles(rootDir, files);

	/** @type {Finding[]} */
	const findings = [];

	for (const filePath of files) {
		const shown = displayPath(filePath);
		if (exempt.has(path.normalize(shown))) {
			continue;
		}

		let contents;
		try {
			contents = readFileSync(filePath, 'utf8');
		} catch (error) {
			const reason = error instanceof Error ? error.message : String(error);
			throw new GateConfigurationError(`Cannot read ${shown}: ${reason}`);
		}

		const offsets = lineStartOffsets(contents);
		for (const span of extractLiteralSpans(contents)) {
			const literal = contents.slice(span.start, span.end);
			LEGACY_ADMIN_PATH_PATTERN.lastIndex = 0;
			let match;
			while ((match = LEGACY_ADMIN_PATH_PATTERN.exec(literal)) !== null) {
				findings.push({
					file: shown,
					line: lineAt(offsets, span.start + match.index),
					match: match[0],
					literal: truncate(literal),
				});
				if (match[0] === '') {
					LEGACY_ADMIN_PATH_PATTERN.lastIndex += 1;
				}
			}
		}
	}

	return findings;
}

/* -------------------------------------------------------------------------- */
/* Entry point                                                                 */
/* -------------------------------------------------------------------------- */

const HELP_TEXT = `Legacy Admin API gate.

  node check-legacy-admin-calls.mjs [path]

Fails when the publishable code builds a legacy REST path
(/admin/api/<version>/<resource>.json or /admin/<resource>.json). The single
GraphQL endpoint /admin/api/<version>/graphql.json is the one allowed address.
Only string and template literals are inspected; comments are not, because the
documentation of this repository names the legacy style in order to forbid it.

'path' defaults to src. Exit codes: 0 clean, 1 findings, 2 the gate could not run.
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
	if (positional.length > 1) {
		process.stderr.write('legacy-admin-calls gate: expected at most one path.\n');
		return EXIT_MISCONFIGURED;
	}
	const root = positional[0] ?? DEFAULT_ROOT;

	/** @type {Finding[]} */
	let findings;
	try {
		findings = scan(root);
	} catch (error) {
		if (error instanceof GateConfigurationError) {
			process.stderr.write(`legacy-admin-calls gate: ${error.message}\n`);
			return EXIT_MISCONFIGURED;
		}
		throw error;
	}

	if (findings.length === 0) {
		process.stdout.write(`legacy-admin-calls gate: 0 findings under ${displayPath(path.resolve(root))}.\n`);
		return EXIT_OK;
	}

	for (const finding of findings) {
		process.stdout.write(`${finding.file}:${finding.line}: ${finding.match}\n`);
		process.stdout.write(`    in literal: ${finding.literal}\n`);
	}
	process.stdout.write(
		`legacy-admin-calls gate: ${findings.length} finding(s). The Admin API is reached through the single GraphQL endpoint only; move the call to a document in src/admin/documents.ts and issue it with the client in src/admin/graphqlClient.ts.\n`,
	);
	return EXIT_FINDINGS;
}

const invokedPath = process.argv[1];
const isEntryPoint = invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href;
if (isEntryPoint) {
	process.exitCode = main(process.argv.slice(2));
}
