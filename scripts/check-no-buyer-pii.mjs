#!/usr/bin/env node
/**
 * Buyer personal data gate: this app persists none, and this proves it.
 *
 * The whole of the app's answer to a `customers/data_request` notice is one
 * sentence — "this application stores no personal data about buyers" — and the
 * Protected Customer Data (Level 2) dossier leans on it under both
 * "minimisation" and "retention" (`design.md` D6). A sentence nobody checks is a
 * claim; this gate is what turns it into a fact, by sweeping the two places such
 * data could possibly land:
 *
 *   1. THE PERSISTED RECORD. `STORE_SESSION_FIELDS` in `src/contract/types.ts`
 *      is the closed list of everything kept per store. The gate reads it and
 *      fails unless it still holds EXACTLY the four expected names. The number
 *      four is load-bearing rather than decorative: the dossier cites it, and the
 *      data-request answer is only true while there is nowhere for buyer data to
 *      be.
 *   2. EVERY DURABLE WRITE. Each call that puts bytes on disk, hands a record to
 *      the session store, or writes a line to the activity log has its ARGUMENTS
 *      swept for an enumerated vocabulary of buyer field names.
 *
 * A failure here is not a style problem. If a buyer's email reaches a log file,
 * the app has silently changed category: the data-request answer becomes false,
 * `customers/redact` acquires something it must actually delete, and the Level 2
 * dossier stops matching the code it describes.
 *
 * ## Usage
 *
 *     node scripts/check-no-buyer-pii.mjs [srcDir] [typesFile]
 *
 * `srcDir` defaults to `src` — the publishable code, the same tree the container
 * image ships — and may be a directory (walked recursively) or a single file.
 * `typesFile` defaults to `src/contract/types.ts`. Both are arguments so that the
 * self-check tests can aim the gate at one fixture at a time; CI runs it with
 * neither.
 *
 * The walk is RECURSIVE and the file list is not enumerated anywhere, which is
 * what makes a file added to `src/` swept from the day it exists rather than from
 * the day somebody remembers this gate. It matters most for `src/webhooks/`,
 * where every receiver is handed a body that Shopify composed: the compliance
 * three, the uninstall notice, and `appScopesUpdate.ts`, whose body carries the
 * permission set a store currently grants. That last one is the obvious place for
 * a well-meant `logger.info(body)` to appear, and the obvious place for it to be
 * caught. An enumerated list of files would have gone quiet the moment it was
 * added; that is the trade this recursion is here to avoid.
 *
 * Output is one line per finding, plus indented detail. Exit codes:
 *
 *   - 0 — no findings ("0 findings" is printed, so a run is never silent).
 *   - 1 — at least one finding.
 *   - 2 — the gate could not run: a path does not exist, a file cannot be read,
 *     the session field list cannot be located, or the allowlist is malformed.
 *     "I cannot see it" is never reported as "it is clean"; that is the phantom
 *     guardrail this repository is built to avoid.
 *
 * ## Why the sweep matches WHOLE IDENTIFIERS and never substrings
 *
 * This is the decision that makes the gate usable, and the naive version fails on
 * the code it is meant to protect. Substring matching turns `shopDomain` into a
 * hit for `domain`, `myshopifyDomain` into another, and `read_customers` — the
 * scope this app legitimately requests — into a hit for `customer`. A gate that
 * goes red on the correct code is a gate that gets bypassed, and a bypassed gate
 * protects nothing.
 *
 * So the argument text is broken into identifier tokens (`[A-Za-z_$][\w$]*`) and
 * each token is compared, case-insensitively, against the enumerated vocabulary
 * below. `customer_id` is one token and matches; `read_customers` is one token
 * and does not; `'customer-id'` inside a string yields `customer` and `id`, so
 * the first matches. String CONTENT is swept along with code, because a key
 * written as `{ 'email': value }` persists exactly as much as `{ email: value }`.
 *
 * That decision carries more weight since the permission set grew. It used to be
 * two read permissions; it is seven — `read_orders`, `read_customers`,
 * `write_products`, `write_inventory`,
 * `write_merchant_managed_fulfillment_orders`,
 * `write_third_party_fulfillment_orders`, `write_orders` — and the surfaces that
 * came with them (the permission block on the settings screen, the
 * `app/scopes_update` receiver, the start-up probe) all have a legitimate reason
 * to write down which of the seven are present and which are missing. `_` is a
 * word character, so each of those names is ONE token and is compared whole:
 * `read_customers` never yields `customer`, and the words a substring scanner
 * would trip over next — `products`, `inventory`, `orders`, `fulfillment` — are
 * not in the vocabulary at all, in either spelling. Measured on the set of
 * 2026-09-19: zero of the seven match, and `test/checkNoBuyerPii.test.ts` keeps
 * it that way with a fixture that writes all seven into durable calls and expects
 * no finding. The point is not that today's names happen to be safe; it is that a
 * permission identifier is CONFIGURATION TEXT, and no amount of it says anything
 * about a natural person.
 *
 * ## Why comments are removed before matching
 *
 * Measured on this repository when the gate was written: the twenty-three
 * occurrences of the vocabulary under `src/` were ALL inside comments, and every
 * one of them was there to state that the app does not store the thing it names.
 * The count is a measurement with a date on it rather than an invariant — `src/`
 * has grown since — and what survives the growth is the shape of the finding, not
 * the number. Matching them would
 * put the repository permanently red on the documentation of the very rule the
 * gate enforces. So a small lexer removes comments (and regular expression
 * literals) first, exactly as the sibling legacy-Admin-API gate does, and for the
 * same reason its header gives: the dangerous failure of a regex-only scanner is
 * not noise but SILENCE — one apostrophe in `Shopify's` desynchronises it and
 * the rest of the file stops being inspected while the gate still reports green.
 *
 * ## Limitations, stated rather than implied
 *
 *   - A value persisted through a call this gate does not enumerate — a database
 *     driver, an HTTP client posting a body — is not seen. The enumeration is the
 *     point: this app has one durable store and no logger framework, so the list
 *     is short and complete today, and a second store would be a far more visible
 *     change than a field name.
 *   - A field name assembled at runtime (`record[fieldName] = value`) is not
 *     seen. Detecting it needs an evaluator; what makes the omission acceptable
 *     is `FileSessionStore.put`, which assembles the record field by field from
 *     `STORE_SESSION_FIELDS`, so a fifth key cannot reach the disk regardless.
 *   - `logger?.info(...)` is understood, but a logger reached through a variable
 *     of another name (`const l = logger; l.info(...)`) is not.
 *   - A vocabulary word inside a template hole's nested template is swept; one
 *     hidden behind a unicode escape is not. Deliberate evasion is not the risk
 *     this gate covers; an honest addition by someone who did not read the
 *     dossier is.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** The default scan root: the publishable code and nothing else. */
const DEFAULT_SOURCE_ROOT = 'src';

/** The default home of the closed session record. */
const DEFAULT_TYPES_FILE = path.join('src', 'contract', 'types.ts');

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'coverage']);

const EXIT_OK = 0;
const EXIT_FINDINGS = 1;
const EXIT_MISCONFIGURED = 2;

const MAX_REPORTED_CONTEXT_LENGTH = 160;

class GateConfigurationError extends Error {}

/* -------------------------------------------------------------------------- */
/* The closed session record                                                   */
/* -------------------------------------------------------------------------- */

/**
 * The four field names the app is allowed to keep per store, in order.
 *
 * Written here as well as in `src/contract/types.ts` ON PURPOSE. A gate that read
 * the list and then checked the list against itself would pass for any list at
 * all; the check only means something because the expectation lives outside the
 * file being checked, so changing the record requires changing this gate too —
 * which is the moment somebody has to decide whether the dossier and the
 * data-request answer still hold.
 *
 * @type {readonly string[]}
 */
const EXPECTED_SESSION_FIELDS = Object.freeze(['shopDomain', 'encryptedAccessToken', 'installedAt', 'lastAccessedAt']);

/**
 * Four, and the reason it is checked rather than assumed.
 *
 * The Level 2 dossier answers "what personal data do you store?" with this
 * number, and the `customers/data_request` receiver answers a merchant's buyer
 * with the sentence it supports. Both stop being true the moment a fifth field
 * appears, and neither would notice on its own — the dossier is prose and the
 * receiver returns a constant. This is the one place where the number is
 * mechanical.
 *
 * It stayed FOUR through the permission expansion, and that is a decision rather
 * than an omission — the write-scopes change's `design.md`, decision D12, which
 * is a different document from the one D6 above refers to. Asking for seven
 * permissions instead of two
 * makes exactly one new fifth field tempting — the set a store granted, kept so
 * the settings screen can render the permission block without asking — and the
 * answer is that the grant is read inside the one Admin query the app already
 * makes per launch and per screen load, and then discarded. Zero round trips
 * saved; a record the dossier no longer describes, a different answer to a data
 * request and one more thing a redaction notice must erase, spent. So this number
 * is not relaxed here, and nothing about the expansion is a reason to relax it:
 * `test/fixtures/buyer-pii/types-with-persisted-grant.ts` is the fixture that
 * keeps the charge real, and it goes red on `grantedScopes` BY NAME.
 */
const EXPECTED_SESSION_FIELD_COUNT = 4;

/* -------------------------------------------------------------------------- */
/* The vocabulary                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Buyer field names, enumerated and keyed by the REASON each one is a buyer
 * field.
 *
 * The reason is the KEY, so a word cannot be added without someone writing down
 * what it identifies. The list is deliberately a list and not a pattern: a
 * pattern such as "anything containing `name`" would swallow `fileName`,
 * `shopName` and `apiVersionName`, and the first false red is what teaches
 * everybody to pass `--force`.
 *
 * The names are the ones Shopify's own payloads use — `first_name`, `address1`,
 * `default_address` — alongside the camelCase spellings a TypeScript codebase
 * would give them, because a field copied out of a webhook body keeps its snake
 * case and a field written by hand does not.
 *
 * @type {Readonly<Record<string, readonly string[]>>}
 */
const BUYER_VOCABULARY = Object.freeze({
	'Name of a buyer: it identifies a natural person on its own.': [
		'firstName',
		'first_name',
		'lastName',
		'last_name',
		'customerName',
	],
	'Contact detail of a buyer: it reaches a natural person directly.': ['email', 'phone'],
	'Postal address of a buyer, or one of its parts.': [
		'address1',
		'address2',
		'zip',
		'postalCode',
		'city',
		'province',
		'country',
		'billingAddress',
		'shippingAddress',
		'default_address',
	],
	'Tax identifier of a buyer: the connector resolves it to issue the invoice, and this app never sees or stores it.': [
		'taxId',
		'tax_id',
		'vatNumber',
		'nif',
		'dni',
	],
	'Identity of a buyer: enough to re-identify a natural person even with no name attached.': [
		'customer',
		'customerId',
		'customer_id',
		'buyer',
	],
});

/**
 * Calls whose arguments become durable, enumerated and keyed by the REASON.
 *
 * Two shapes are accepted, and both are matched by the identifier that names the
 * function rather than by the receiver in front of it:
 *
 *   - a bare name (`writeFile`), which matches `writeFile(...)`, `fs.writeFile(...)`
 *     and `this.writeFile(...)` alike — the receiver is irrelevant to what the
 *     call does with its arguments;
 *   - a namespace (`console`), which matches `console.<anything>(...)`, because
 *     enumerating `log`, `info`, `warn`, `error`, `debug`, `trace`, `dir`,
 *     `table` and whatever the next one is would be a list that ages badly in
 *     the silent direction.
 *
 * `put` is here because it is the session store's write operation
 * (`src/sessions/sessionStore.ts`): its argument is precisely the record that
 * ends up on disk, which is the object literal this gate most needs to see.
 *
 * @type {Readonly<Record<string, { readonly names?: readonly string[], readonly namespaces?: readonly string[] }>>}
 */
const PERSISTING_CALLS = Object.freeze({
	'Writes bytes to disk: whatever the arguments hold becomes a file that outlives the process.': {
		names: ['writeFile', 'writeFileSync', 'appendFile', 'appendFileSync'],
	},
	'Writes to the activity log, which is durable, is read by staff and is exactly what the dossier promises holds no buyer data.':
		{
			names: ['log'],
			namespaces: ['console', 'logger'],
		},
	'Hands a record to the session store, which persists it verbatim under the store domain.': {
		names: ['put'],
	},
});

/**
 * Findings suppressed on purpose, keyed by the REASON they are suppressed.
 *
 * The shape is `{ "<reason>": ["<repository-relative path>:<line>", ...] }`. The
 * reason is the KEY, so an entry cannot exist without one being written.
 *
 * It is EMPTY, and that is the expected steady state rather than an oversight:
 * there is no legitimate reason for this app to write a buyer field anywhere,
 * because it never reads one. The list exists so that the day somebody believes
 * they have found one — a shop-level `country`, say, which shares a name with a
 * buyer's — the cheapest way out is writing the reason down here, where a
 * reviewer of the Level 2 submission sees it, instead of trimming the vocabulary,
 * where nobody would.
 *
 * Anchoring an exception to a LINE is deliberately fragile: moving the code
 * expires the exception and forces the decision to be made again, which is the
 * right cost for suppressing this particular gate. An entry that suppressed
 * nothing is reported as a misconfiguration rather than ignored, so a stale
 * exception cannot sit here looking like coverage.
 *
 * @type {Readonly<Record<string, readonly string[]>>}
 */
const ALLOWLIST = Object.freeze({});

/* -------------------------------------------------------------------------- */
/* Enumeration plumbing                                                        */
/* -------------------------------------------------------------------------- */

/**
 * @param {Readonly<Record<string, readonly string[]>>} enumeration
 * @param {string} what
 * @returns {Map<string, string>} lowercased entry -> reason
 */
function indexByReason(enumeration, what) {
	/** @type {Map<string, string>} */
	const index = new Map();

	for (const [reason, values] of Object.entries(enumeration)) {
		if (reason.trim() === '') {
			throw new GateConfigurationError(
				`The ${what} has an entry with an empty reason. The reason is the key: an entry without a written reason is not an entry.`,
			);
		}
		if (!Array.isArray(values)) {
			throw new GateConfigurationError(`The ${what} maps the reason "${reason}" to something that is not a list.`);
		}
		for (const value of values) {
			if (typeof value !== 'string' || value.trim() === '') {
				throw new GateConfigurationError(`The ${what} has an empty or non-string entry under the reason "${reason}".`);
			}
			index.set(value.toLowerCase(), reason);
		}
	}

	return index;
}

/** @returns {Map<string, string>} lowercased buyer field name -> reason it is one */
function buyerVocabulary() {
	return indexByReason(BUYER_VOCABULARY, 'buyer vocabulary');
}

/**
 * @returns {{ names: Map<string, string>, namespaces: Map<string, string> }}
 */
function persistingCalls() {
	/** @type {Record<string, string[]>} */
	const names = {};
	/** @type {Record<string, string[]>} */
	const namespaces = {};

	for (const [reason, entry] of Object.entries(PERSISTING_CALLS)) {
		names[reason] = [...(entry.names ?? [])];
		namespaces[reason] = [...(entry.namespaces ?? [])];
	}

	return {
		names: indexByReason(names, 'persisting call list'),
		namespaces: indexByReason(namespaces, 'persisting call list'),
	};
}

/** @returns {Map<string, string>} "path:line" -> reason */
function allowlistIndex() {
	return indexByReason(ALLOWLIST, 'allowlist');
}

/* -------------------------------------------------------------------------- */
/* Lexer                                                                       */
/* -------------------------------------------------------------------------- */

/** Ordinary code: identifiers, punctuation, the delimiters that matter. */
const CODE = 0;
/** Inside a string or template literal. Swept for words, never for punctuation. */
const LITERAL = 1;
/** A comment or a regular expression literal. Invisible to everything below. */
const IGNORED = 2;

const REGEX_CAN_FOLLOW = new Set([
	'(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^',
]);
const REGEX_CAN_FOLLOW_KEYWORD = new Set([
	'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'do', 'else', 'yield', 'await', 'case',
]);

/**
 * Classifies every character of a source file as code, literal content or
 * ignorable.
 *
 * A small lexer rather than a set of regular expressions, for the reason the
 * header gives. What each class buys downstream:
 *
 *   - `CODE` is the only class in which a call is recognised and in which a
 *     parenthesis counts, so a `(` inside a string cannot unbalance an argument
 *     list and a `console.log(` written inside a string cannot be mistaken for a
 *     call — both occur in this repository today (`src/config/env.ts` tells an
 *     operator how to mint a key with a one-liner that contains exactly that).
 *   - `LITERAL` is swept for words but not for punctuation, so `{ 'email': x }`
 *     is caught while `'(('` stays harmless.
 *   - `IGNORED` is invisible, which is what lets every docblock in this
 *     repository name the fields the app refuses to store.
 *
 * A template literal's `${...}` holes are classified as CODE, so a call inside a
 * hole is recognised like any other; the surrounding text is LITERAL.
 *
 * @param {string} text
 * @returns {Uint8Array} one class per character
 */
function classify(text) {
	const mask = new Uint8Array(text.length);

	const MODE_CODE = 0;
	const MODE_LINE_COMMENT = 1;
	const MODE_BLOCK_COMMENT = 2;
	const MODE_SINGLE_QUOTE = 3;
	const MODE_DOUBLE_QUOTE = 4;
	const MODE_TEMPLATE = 5;
	const MODE_REGEX = 6;

	let mode = MODE_CODE;
	let index = 0;

	/** Brace depth saved on entering each `${ ... }` hole. @type {number[]} */
	const holeDepths = [];
	let braceDepth = 0;

	let previousSignificantChar = '';
	let previousWord = '';
	let currentWord = '';
	let regexInCharacterClass = false;

	/** @param {string} character */
	const isWordChar = (character) => /[A-Za-z0-9_$]/.test(character);

	/**
	 * @param {number} from
	 * @param {number} to
	 * @param {number} value
	 */
	const mark = (from, to, value) => {
		for (let cursor = from; cursor < to && cursor < mask.length; cursor += 1) {
			mask[cursor] = value;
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
				mark(index, index + 2, IGNORED);
				mode = MODE_LINE_COMMENT;
				index += 2;
				continue;
			}
			if (character === '/' && next === '*') {
				mark(index, index + 2, IGNORED);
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
					mask[index] = IGNORED;
					mode = MODE_REGEX;
					regexInCharacterClass = false;
					index += 1;
					continue;
				}
			}
			if (character === "'" || character === '"') {
				mask[index] = LITERAL;
				mode = character === "'" ? MODE_SINGLE_QUOTE : MODE_DOUBLE_QUOTE;
				index += 1;
				continue;
			}
			if (character === '`') {
				mask[index] = LITERAL;
				mode = MODE_TEMPLATE;
				index += 1;
				continue;
			}
			if (character === '{') {
				braceDepth += 1;
			} else if (character === '}') {
				if (braceDepth === 0 && holeDepths.length > 0) {
					braceDepth = holeDepths.pop() ?? 0;
					mask[index] = LITERAL;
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
				index += 1;
				continue;
			}
			mask[index] = IGNORED;
			index += 1;
			continue;
		}

		if (mode === MODE_BLOCK_COMMENT) {
			if (character === '*' && next === '/') {
				mark(index, index + 2, IGNORED);
				mode = MODE_CODE;
				previousSignificantChar = ';';
				index += 2;
				continue;
			}
			if (character !== '\n') {
				mask[index] = IGNORED;
			}
			index += 1;
			continue;
		}

		if (mode === MODE_SINGLE_QUOTE || mode === MODE_DOUBLE_QUOTE) {
			const quote = mode === MODE_SINGLE_QUOTE ? "'" : '"';
			if (character === '\\') {
				mark(index, index + 2, LITERAL);
				index += 2;
				continue;
			}
			if (character === quote) {
				mask[index] = LITERAL;
				mode = MODE_CODE;
				previousSignificantChar = quote;
				index += 1;
				continue;
			}
			if (character === '\n') {
				// An unterminated literal: recover at the newline instead of
				// swallowing the rest of the file into one span.
				mode = MODE_CODE;
				previousSignificantChar = ';';
				index += 1;
				continue;
			}
			mask[index] = LITERAL;
			index += 1;
			continue;
		}

		if (mode === MODE_TEMPLATE) {
			if (character === '\\') {
				mark(index, index + 2, LITERAL);
				index += 2;
				continue;
			}
			if (character === '`') {
				mask[index] = LITERAL;
				mode = MODE_CODE;
				previousSignificantChar = '`';
				index += 1;
				continue;
			}
			if (character === '$' && next === '{') {
				// Into the hole, which is code and is classified as such.
				mark(index, index + 2, LITERAL);
				holeDepths.push(braceDepth);
				braceDepth = 0;
				mode = MODE_CODE;
				previousSignificantChar = '{';
				index += 2;
				continue;
			}
			if (character !== '\n') {
				mask[index] = LITERAL;
			}
			index += 1;
			continue;
		}

		if (mode === MODE_REGEX) {
			if (character === '\\') {
				mark(index, index + 2, IGNORED);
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
				mask[index] = IGNORED;
				mode = MODE_CODE;
				previousSignificantChar = ')';
				index += 1;
				continue;
			}
			mask[index] = IGNORED;
			index += 1;
			continue;
		}
	}

	return mask;
}

/**
 * The text with every ignorable character blanked, offsets preserved.
 *
 * Offsets are preserved so that a line number computed on this string is the line
 * number of the original file. Blanking rather than deleting is what makes the
 * two interchangeable.
 *
 * @param {string} text
 * @param {Uint8Array} mask
 * @returns {string}
 */
function withoutIgnorable(text, mask) {
	let out = '';
	for (let index = 0; index < text.length; index += 1) {
		const character = text[index] ?? '';
		out += (mask[index] ?? CODE) === IGNORED && character !== '\n' ? ' ' : character;
	}
	return out;
}

/* -------------------------------------------------------------------------- */
/* Offsets and formatting                                                      */
/* -------------------------------------------------------------------------- */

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
	return collapsed.length <= MAX_REPORTED_CONTEXT_LENGTH
		? collapsed
		: `${collapsed.slice(0, MAX_REPORTED_CONTEXT_LENGTH)}…`;
}

/**
 * @param {string} filePath
 * @returns {string}
 */
function displayPath(filePath) {
	const relative = path.relative(process.cwd(), filePath);
	return relative === '' || relative.startsWith('..') || path.isAbsolute(relative) ? filePath : relative;
}

/* -------------------------------------------------------------------------- */
/* Walking                                                                     */
/* -------------------------------------------------------------------------- */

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
function read(filePath) {
	try {
		return readFileSync(filePath, 'utf8');
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new GateConfigurationError(`Cannot read ${displayPath(filePath)}: ${reason}`);
	}
}

/* -------------------------------------------------------------------------- */
/* Findings                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * One finding, located precisely enough to fix without searching.
 *
 * `kind` is `'buyer-field'` for a buyer field name inside a durable write, and
 * `'session-record'` for the closed list of session fields having drifted.
 *
 * @typedef {{
 *   kind: 'buyer-field' | 'session-record',
 *   file: string,
 *   line: number,
 *   match: string,
 *   reason: string,
 *   context: string,
 * }} Finding
 */

/* -------------------------------------------------------------------------- */
/* Sweep 1 — buyer fields inside durable writes                                */
/* -------------------------------------------------------------------------- */

const IDENTIFIER_ANYWHERE = /[A-Za-z_$][A-Za-z0-9_$]*/g;
const IDENTIFIER_AT_START = /^[A-Za-z_$][A-Za-z0-9_$]*/;

/**
 * @param {string} text
 * @param {number} start
 * @returns {string}
 */
function identifierAt(text, start) {
	return IDENTIFIER_AT_START.exec(text.slice(start, start + 128))?.[0] ?? '';
}

/**
 * Advances past whitespace and anything the lexer classified as ignorable, so
 * that `console /* here *\/ .info(` is still recognised as one call.
 *
 * @param {string} text
 * @param {Uint8Array} mask
 * @param {number} from
 * @returns {number}
 */
function skipInsignificant(text, mask, from) {
	let index = from;
	while (index < text.length) {
		const character = text[index] ?? '';
		if (/\s/.test(character) || (mask[index] ?? CODE) === IGNORED) {
			index += 1;
			continue;
		}
		break;
	}
	return index;
}

/**
 * The offset of the `)` closing the `(` at `open`, counting only parentheses the
 * lexer classified as code.
 *
 * An unclosed list means the lexer lost synchronisation, and reporting a partial
 * sweep as clean is the one outcome this gate may not produce — so it is a
 * misconfiguration, not a silent truncation.
 *
 * @param {string} text
 * @param {Uint8Array} mask
 * @param {number} open
 * @param {string} shown
 * @param {number[]} offsets
 * @returns {number}
 */
function matchingParenthesis(text, mask, open, shown, offsets) {
	let depth = 0;
	for (let index = open; index < text.length; index += 1) {
		if ((mask[index] ?? CODE) !== CODE) {
			continue;
		}
		const character = text[index];
		if (character === '(') {
			depth += 1;
		} else if (character === ')') {
			depth -= 1;
			if (depth === 0) {
				return index;
			}
		}
	}
	throw new GateConfigurationError(
		`${shown}:${lineAt(offsets, open)}: an argument list is never closed. The gate cannot tell what this call persists, and refuses to report the file as clean.`,
	);
}

/**
 * Sweeps one file for buyer field names inside the arguments of a durable write.
 *
 * @param {string} filePath
 * @param {string} shown
 * @param {Map<string, string>} vocabulary
 * @param {{ names: Map<string, string>, namespaces: Map<string, string> }} calls
 * @returns {Finding[]}
 */
function sweepFile(filePath, shown, vocabulary, calls) {
	const contents = read(filePath);
	const mask = classify(contents);
	const offsets = lineStartOffsets(contents);

	/** @type {Finding[]} */
	const findings = [];
	/** @type {Set<string>} */
	const seen = new Set();

	IDENTIFIER_ANYWHERE.lastIndex = 0;
	let token;
	while ((token = IDENTIFIER_ANYWHERE.exec(contents)) !== null) {
		const start = token.index;
		const name = token[0];
		if ((mask[start] ?? CODE) !== CODE) {
			continue;
		}

		let cursor = start + name.length;
		let callee = name;
		let reason = calls.names.get(name.toLowerCase());

		const namespaceReason = calls.namespaces.get(name.toLowerCase());
		if (namespaceReason !== undefined) {
			let dot = skipInsignificant(contents, mask, cursor);
			if (contents[dot] === '?' && contents[dot + 1] === '.') {
				dot += 1;
			}
			if (contents[dot] === '.' && (mask[dot] ?? CODE) === CODE) {
				const memberStart = skipInsignificant(contents, mask, dot + 1);
				const member = identifierAt(contents, memberStart);
				if (member !== '') {
					callee = `${name}.${member}`;
					cursor = memberStart + member.length;
					reason = namespaceReason;
				}
			}
		}

		if (reason === undefined) {
			continue;
		}

		const open = skipInsignificant(contents, mask, cursor);
		if (contents[open] !== '(' || (mask[open] ?? CODE) !== CODE) {
			continue;
		}
		const close = matchingParenthesis(contents, mask, open, shown, offsets);

		const context = truncate(`${callee}${contents.slice(open, Math.min(close + 1, open + 400))}`);

		IDENTIFIER_ANYWHERE.lastIndex = open + 1;
		let word;
		while ((word = IDENTIFIER_ANYWHERE.exec(contents)) !== null && word.index < close) {
			if ((mask[word.index] ?? CODE) === IGNORED) {
				continue;
			}
			const fieldReason = vocabulary.get(word[0].toLowerCase());
			if (fieldReason === undefined) {
				continue;
			}
			const line = lineAt(offsets, word.index);
			// `console.log(x)` is reached twice — once through the `console`
			// namespace and once through the bare `log` — and both see the same
			// argument list. One call, one finding.
			const key = `${line}:${word[0].toLowerCase()}:${open}:${close}`;
			if (seen.has(key)) {
				continue;
			}
			seen.add(key);
			findings.push({
				kind: 'buyer-field',
				file: shown,
				line,
				match: word[0],
				reason: `${fieldReason} ${reason}`,
				context,
			});
		}

		// Resume after the callee rather than after the whole call, so a nested
		// durable write inside another one is still reached.
		IDENTIFIER_ANYWHERE.lastIndex = cursor;
	}

	return findings;
}

/* -------------------------------------------------------------------------- */
/* Sweep 2 — the closed session record                                         */
/* -------------------------------------------------------------------------- */

/**
 * The array literal, anchored on the name that declares it.
 *
 * Anchored rather than searched: the alternative — collecting every array of
 * strings in the file and guessing which one is the record — would go quiet the
 * day a second array appears. The optional `: T` covers a future type annotation,
 * and the lazy body stops at the first `]`, which is correct because the list
 * holds string literals and nothing nested.
 */
const SESSION_FIELDS_PATTERN = /STORE_SESSION_FIELDS\s*(?::[^=;]*)?=\s*\[([^\]]*)\]/;

/** The compiler-checked count, which only exists in the TypeScript source. */
const SESSION_FIELD_COUNT_PATTERN = /STORE_SESSION_FIELD_COUNT\s*:\s*(\d+)\s*=/;

const STRING_LITERAL_PATTERN = /'([^']*)'|"([^"]*)"/g;

/**
 * The compiled twin of a source file, per `tsconfig.json` (`rootDir: "."`,
 * `outDir: "dist"`).
 *
 * Reading both is what keeps the gate honest about WHICH artefact ships: the
 * container image runs `dist/`, so a `dist/` that disagrees with `src/` means the
 * shipped record is not the reviewed one. Absent is fine — a checkout that has
 * not been built yet is not a finding — but present and different is.
 *
 * @param {string} typesFile
 * @returns {string | null}
 */
function compiledTwinOf(typesFile) {
	const relative = path.relative(process.cwd(), path.resolve(typesFile));
	if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative) || !relative.endsWith('.ts')) {
		return null;
	}
	if (relative.split(path.sep)[0] === 'dist') {
		return null;
	}
	return path.join('dist', `${relative.slice(0, -'.ts'.length)}.js`);
}

/**
 * @param {string} filePath
 * @param {string} shown
 * @returns {{ fields: string[], line: number }}
 */
function readSessionFields(filePath, shown) {
	const contents = read(filePath);
	const visible = withoutIgnorable(contents, classify(contents));
	const offsets = lineStartOffsets(contents);

	const declaration = SESSION_FIELDS_PATTERN.exec(visible);
	if (declaration === null) {
		throw new GateConfigurationError(
			`Cannot find the STORE_SESSION_FIELDS array in ${shown}. The closed record is what this gate checks; a gate that cannot find it must not report the app clean.`,
		);
	}

	/** @type {string[]} */
	const fields = [];
	const body = declaration[1] ?? '';
	STRING_LITERAL_PATTERN.lastIndex = 0;
	let literal;
	while ((literal = STRING_LITERAL_PATTERN.exec(body)) !== null) {
		fields.push(literal[1] ?? literal[2] ?? '');
	}

	return { fields, line: lineAt(offsets, declaration.index) };
}

/**
 * Checks the closed session record: four fields, the four expected ones, the
 * compiler-checked count that agrees with them, and a compiled twin that says the
 * same thing.
 *
 * @param {string} typesFile
 * @returns {Finding[]}
 */
function sweepSessionRecord(typesFile) {
	const shown = displayPath(path.resolve(typesFile));
	const { fields, line } = readSessionFields(typesFile, shown);

	/** @type {Finding[]} */
	const findings = [];

	/**
	 * @param {string} match
	 * @param {string} reason
	 */
	const report = (match, reason) => {
		findings.push({ kind: 'session-record', file: shown, line, match, reason, context: `[${fields.join(', ')}]` });
	};

	if (fields.length !== EXPECTED_SESSION_FIELD_COUNT) {
		report(
			`STORE_SESSION_FIELDS has ${fields.length} fields, expected ${EXPECTED_SESSION_FIELD_COUNT}`,
			'The dossier answers "what personal data do you store?" with this number and the customers/data_request receiver answers a buyer with the sentence it supports. A fifth field moves all three, or none of them is true any more.',
		);
	}

	const unexpected = fields.filter((field) => !EXPECTED_SESSION_FIELDS.includes(field));
	const missing = EXPECTED_SESSION_FIELDS.filter((field) => !fields.includes(field));
	for (const field of unexpected) {
		report(
			`STORE_SESSION_FIELDS names "${field}", which is outside the closed record`,
			'Only shopDomain, encryptedAccessToken, installedAt and lastAccessedAt may be kept per store.',
		);
	}
	for (const field of missing) {
		report(
			`STORE_SESSION_FIELDS no longer names "${field}"`,
			'The four expected names are enumerated in this gate on purpose, so that changing the record has to change the gate too.',
		);
	}

	const contents = read(typesFile);
	const declaredCount = SESSION_FIELD_COUNT_PATTERN.exec(withoutIgnorable(contents, classify(contents)));
	if (declaredCount !== null && Number(declaredCount[1]) !== EXPECTED_SESSION_FIELD_COUNT) {
		report(
			`STORE_SESSION_FIELD_COUNT is declared ${declaredCount[1] ?? '?'}, expected ${EXPECTED_SESSION_FIELD_COUNT}`,
			'That annotation is what makes the compiler reject a fifth field; widening it is how the closed record would stop being closed without a single test failing.',
		);
	}

	const twin = compiledTwinOf(typesFile);
	if (twin !== null && existsSync(twin)) {
		const compiled = readSessionFields(twin, displayPath(path.resolve(twin)));
		if (compiled.fields.join(',') !== fields.join(',')) {
			report(
				`STORE_SESSION_FIELDS differs between the source and the compiled ${displayPath(path.resolve(twin))}`,
				`The image runs the compiled tree, so a stale build ships a record nobody reviewed. Source says [${fields.join(', ')}]; compiled says [${compiled.fields.join(', ')}]. Rebuild.`,
			);
		}
	}

	return findings;
}

/* -------------------------------------------------------------------------- */
/* Scanning                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Sweeps the publishable code and the closed session record, and returns every
 * finding in file and then line order.
 *
 * Exported so that the self-check tests can assert on the FINDINGS — file, line
 * and matched field — without parsing stdout, while the command line below keeps
 * being what CI runs. The tests exercise both: the shape of the findings through
 * this function, and the exit codes through a child process, because a gate is
 * only useful if the exit code is right and the message says where to look.
 *
 * @param {string} [srcDir] file or directory to sweep; defaults to `src`
 * @param {string} [typesFile] file holding the closed record; defaults to `src/contract/types.ts`
 * @returns {Finding[]}
 * @throws {GateConfigurationError} when a path cannot be seen, read or understood
 */
export function scan(srcDir = DEFAULT_SOURCE_ROOT, typesFile = DEFAULT_TYPES_FILE) {
	const vocabulary = buyerVocabulary();
	const calls = persistingCalls();
	const allowlist = allowlistIndex();

	/** @type {string[]} */
	const files = [];
	collectFiles(srcDir, files);

	/** @type {Finding[]} */
	const findings = [];
	/** @type {Set<string>} */
	const suppressed = new Set();
	/** @type {Set<string>} */
	const sweptFiles = new Set();

	for (const filePath of files) {
		const shown = displayPath(path.resolve(filePath));
		sweptFiles.add(shown);
		for (const finding of sweepFile(filePath, shown, vocabulary, calls)) {
			const key = `${finding.file}:${finding.line}`;
			if (allowlist.has(key)) {
				suppressed.add(key);
				continue;
			}
			findings.push(finding);
		}
	}

	for (const [key] of allowlist) {
		const [file] = key.split(':');
		if (file !== undefined && sweptFiles.has(file) && !suppressed.has(key)) {
			throw new GateConfigurationError(
				`The allowlist entry "${key}" suppressed nothing. The file was swept and the finding is gone: remove the entry, so a stale exception cannot sit here looking like coverage.`,
			);
		}
	}

	findings.push(...sweepSessionRecord(typesFile));

	return findings;
}

/* -------------------------------------------------------------------------- */
/* Entry point                                                                 */
/* -------------------------------------------------------------------------- */

const HELP_TEXT = `Buyer personal data gate.

  node check-no-buyer-pii.mjs [srcDir] [typesFile]

Fails when a durable write (writeFile*, appendFile*, console.*, logger.*, log(),
the session store's put()) carries a buyer field name in its arguments, or when
the closed session record in src/contract/types.ts stops holding exactly four
fields. Whole identifiers are matched, never substrings, and comments are not
inspected: the documentation of this repository names the fields in order to
forbid them.

srcDir defaults to src, typesFile to src/contract/types.ts.
Exit codes: 0 clean, 1 findings, 2 the gate could not run.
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
		process.stderr.write('no-buyer-pii gate: expected at most two paths (srcDir, typesFile).\n');
		return EXIT_MISCONFIGURED;
	}
	const srcDir = positional[0] ?? DEFAULT_SOURCE_ROOT;
	const typesFile = positional[1] ?? DEFAULT_TYPES_FILE;

	/** @type {Finding[]} */
	let findings;
	try {
		findings = scan(srcDir, typesFile);
	} catch (error) {
		if (error instanceof GateConfigurationError) {
			process.stderr.write(`no-buyer-pii gate: ${error.message}\n`);
			return EXIT_MISCONFIGURED;
		}
		throw error;
	}

	if (findings.length === 0) {
		process.stdout.write(
			`no-buyer-pii gate: 0 findings under ${displayPath(path.resolve(srcDir))}; ${displayPath(path.resolve(typesFile))} still holds exactly ${EXPECTED_SESSION_FIELD_COUNT} session fields.\n`,
		);
		return EXIT_OK;
	}

	for (const finding of findings) {
		if (finding.kind === 'session-record') {
			process.stdout.write(`types: ${finding.match}\n`);
			process.stdout.write(`    in ${finding.file}:${finding.line}: ${finding.context}\n`);
		} else {
			process.stdout.write(`${finding.file}:${finding.line}: ${finding.match}\n`);
			process.stdout.write(`    in: ${finding.context}\n`);
		}
		process.stdout.write(`    reason: ${finding.reason}\n`);
	}
	process.stdout.write(
		`no-buyer-pii gate: ${findings.length} finding(s). This app stores no buyer personal data and answers customers/data_request by saying so; either the write is wrong, or the dossier (docs/PROTECTED-CUSTOMER-DATA.md) and the receiver have to change with it.\n`,
	);
	return EXIT_FINDINGS;
}

const invokedPath = process.argv[1];
const isEntryPoint = invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href;
if (isEntryPoint) {
	process.exitCode = main(process.argv.slice(2));
}
