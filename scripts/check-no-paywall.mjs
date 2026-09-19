#!/usr/bin/env node
/**
 * No-paywall gate: this app is free in the App Store, and this is what keeps it
 * free after the people who decided it have moved on.
 *
 * The commercial boundary of this product is the SERVICE and never the app.
 * Factuarea charges for the invoicing platform on the other end of the link; the
 * app that authorises the store, serves the embedded screen and answers the three
 * compliance notices is free, complete and does everything it can do the moment
 * it is installed. A merchant without a Factuarea account gets an app that works
 * and has nothing to link to — which is a missing SERVICE, not a locked FEATURE.
 *
 * That distinction is the whole submission. The App Store listing declares a
 * price, and a listing that says "free" while the code consults a plan before it
 * agrees to run is a misrepresentation the review is entitled to reject and a
 * merchant is entitled to complain about. It is also the kind of thing that
 * arrives one commit at a time and is never noticed by anybody reading a diff.
 *
 * ## What it checks, in two parts
 *
 * 1. NO PAYWALL IN THE CODE. Every file under `src/` — the publishable code, the
 *    same tree the container image ships — is lexed, and every token that is not
 *    a comment is matched against an enumerated vocabulary of licence checks,
 *    paid tiers, plan gates and Shopify Billing API calls.
 * 2. NOTHING TO PAY FOR IN THE MANIFEST. `shopify.app.toml` is parsed and checked
 *    for a billing or pricing table, for a key that would declare a price, and for
 *    an access scope about charging or subscriptions.
 *
 * ### The surface this gate watches most closely, and why it is the newest one
 *
 * The embedded screen grew a PERMISSION BLOCK when this app started asking for
 * write permissions: a list of what the store has not granted and, beside each
 * entry, what stops happening while it is missing. Every line of that block
 * already says "something you want is not happening", and the shortest way to
 * finish that sentence is "and here is what it costs". It must never be finished
 * that way — a missing permission is a missing CONSENT, the merchant grants it by
 * authorising the store again, and that is free. `test/fixtures/paywall/` carries
 * the two halves of that block, the one that sells it and the one that asks for
 * consent, so the claim that this gate reaches the block is exercised rather than
 * asserted.
 *
 * ### What "the manifest declares free pricing" means here, precisely
 *
 * The Shopify manifest format has NO price field: the App Store price is set in
 * the Partner Dashboard by a person, and no file in this repository can read it.
 * Pretending otherwise would be the phantom guardrail this repository is built to
 * avoid, so the check is stated as what it actually is — the manifest declares
 * nothing to pay for, because every mechanism through which it COULD declare one
 * is enumerated below and absent. Setting the listing price to free is a manual
 * step with a runbook (`docs/SUBMISSION.md`, section 4); this gate is what makes
 * sure the code and the manifest do not quietly contradict it afterwards.
 *
 * ## Why a lexer and not a regular expression over the text
 *
 * Because this repository writes long docblocks, and MEASURED on 2026-09-03
 * against `src/` as it stood, a text sweep for the obvious words produced
 * twenty-one hits and every single one was prose or a legitimate user-facing
 * sentence:
 *
 *   - "its plan does not include the integrations module" and five more
 *     occurrences of `plan` in `src/ui/strings.ts`, which exist to TELL the
 *     merchant that nothing is being withheld;
 *   - "Factuarea is the paid service and it is contracted on its own site";
 *   - "This app never charges you and never asks you to upgrade anything inside
 *     Shopify" — the sentence that proves the rule this gate enforces;
 *   - "the price of that is exactly this file" in a docblock of `src/index.ts`.
 *
 * A gate that is red on a clean repository is a gate somebody switches off. The
 * lexer removes half of that class mechanically — comments are dropped, so prose
 * about a paid service cannot fire, while `isPro`, `'license_key'` and
 * `"upgrade to premium"` all still do, because those are code and string literals
 * rather than commentary.
 *
 * The other half is that the vocabulary is ENUMERATED and anchored, never a loose
 * substring: `isPro` does not match `isProcessing`, and `paid plan` does not match
 * "the paid service", while a bare `pro`, `plan` or `paid` would have matched
 * every line quoted above and the list would have been useless within a week.
 *
 * The direction of the remaining error is chosen on purpose. A phrase inside a
 * string literal is reported even when it is innocent, because a false red is read
 * by a human and dismissed in a minute, while a false green ships to every
 * merchant who installs the app. The allowlist below is where a dismissal gets
 * written down instead of being repeated.
 *
 * ## Usage
 *
 *     node scripts/check-no-paywall.mjs [srcDir] [manifest]
 *
 * `srcDir` defaults to `src` and may be a directory (walked recursively) or a
 * single file; `manifest` defaults to `shopify.app.toml`. Both are arguments so
 * that the self-check tests can aim the gate at one fixture at a time; CI runs it
 * with neither.
 *
 * Exit codes:
 *
 *   - 0 — no findings ("0 findings" is printed, so a run is never silent).
 *   - 1 — at least one finding, each printed with its file and its line. A
 *     manifest that cannot be read is a finding and not a shrug: the manifest is
 *     the subject of half this gate.
 *   - 2 — the gate could not run: a scanned path does not exist, a file cannot be
 *     read, or an enumeration is malformed. "I cannot see it" is never reported as
 *     "it is clean".
 *
 * ## Limitations, stated rather than implied
 *
 *   - The App Store price itself lives in the Partner Dashboard, outside this
 *     repository. See the section above: this gate covers the code and the
 *     manifest, and the runbook covers the person.
 *   - A paywall reached through a name this vocabulary does not enumerate — a
 *     billing helper called `gateFeature()` — is not seen. The enumeration is the
 *     point: the alternative, a loose pattern, is measured above to be red on the
 *     clean repository, and a bypassed gate protects nothing.
 *   - The lexer is copied from `scripts/check-no-buyer-pii.mjs`, which copied its
 *     shape from `scripts/check-legacy-admin-calls.mjs`, and for the reason that
 *     one gives: the dangerous failure of a regex-only scanner is not noise but
 *     SILENCE — one apostrophe in `Shopify's` desynchronises it and the rest of
 *     the file stops being inspected while the gate still reports green. Each gate
 *     carries its own copy so that none of them can be broken by an edit made for
 *     another.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { parseToml } from './check-app-manifest.mjs';

/** The default scan root: the publishable code and nothing else. */
const DEFAULT_SOURCE_ROOT = 'src';

/** The default manifest, which is the file Shopify reads. */
const DEFAULT_MANIFEST = 'shopify.app.toml';

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
const SKIPPED_DIRECTORIES = new Set(['node_modules', 'dist', 'coverage']);

const EXIT_OK = 0;
const EXIT_FINDINGS = 1;
const EXIT_MISCONFIGURED = 2;

const MAX_REPORTED_CONTEXT_LENGTH = 160;

class GateConfigurationError extends Error {}

/* -------------------------------------------------------------------------- */
/* The vocabulary                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Opening boundary of every pattern below: letters and digits are word, and the
 * underscore deliberately is NOT.
 *
 * `\b` would treat `_` as a word character, so `license_key` written as
 * `_license_key` — a private field, which is exactly how somebody would write it —
 * would stop matching `licen[cs]e[_-]?key`. Excluding letters and digits and
 * nothing else says what is meant, symmetrically at both ends: `isPro` matches,
 * `isProcessing` does not, and `_isPro` matches too.
 */
const WORD_START = '(?<![A-Za-z0-9])';

/** Closing boundary, symmetric with the one above. */
const WORD_END = '(?![A-Za-z0-9])';

/**
 * The vocabulary, keyed by the REASON a match is a problem.
 *
 * The reason is the KEY, so a pattern cannot be added without someone writing
 * down what it would mean. Read the note at the top of this file before adding a
 * loose one: a bare `pro`, `plan` or `paid` matches this repository's own prose
 * and the user-facing sentences that exist to promise the opposite, and turns the
 * gate into the kind of noise somebody switches off.
 *
 * Each entry is the middle of a regular expression; the two boundaries above are
 * wrapped around it and the whole is matched case-insensitively.
 *
 * MANAGED PRICING, added on 2026-09-19 with the permission block. The Billing API
 * group below enumerates MUTATIONS, and it was written when calling one was the
 * only way an app could charge inside Shopify. It is not any more: an app on
 * Managed Pricing charges without a single one of those names in its code, by
 * sending the merchant to the page Shopify serves for it. The two entries that
 * close that gap are spelled with the word that FOLLOWS — `managed pricing`,
 * `pricing plans` — because the word on its own belongs to this repository:
 * `write_merchant_managed_fulfillment_orders` is a permission this app asks for
 * and carries `managed`, and the permission block says that a catalogue "and its
 * prices" is not being published. A sweep for the bare word would report the set
 * of permissions as a paywall, which is the false red the note above says gets a
 * gate switched off. `charges` is absent for the same measured reason: the screen
 * promises that "this app never charges you".
 *
 * @type {Readonly<Record<string, readonly string[]>>}
 */
const PAYWALL_PATTERNS = Object.freeze({
	'names a Shopify Billing API operation, which is the only way an app can charge a merchant through Shopify — and this app charges nothing through Shopify':
		[
			'app[_-]?subscription[_-]?create',
			'app[_-]?subscription[_-]?cancel',
			'app[_-]?subscription[_-]?line[_-]?item[_-]?update',
			'app[_-]?subscription[_-]?trial[_-]?extend',
			'app[_-]?purchase[_-]?one[_-]?time[_-]?create',
			'app[_-]?usage[_-]?record[_-]?create',
			'active[_-]?subscriptions',
			'recurring[_-]?application[_-]?charge',
			'application[_-]?charge',
			'usage[_-]?charge',
			'application[_-]?credit',
		],
	'names Shopify Managed Pricing, which is the SECOND way an app charges a merchant inside Shopify and the one that leaves no Billing API call in the code to find': [
		'managed[_-]?pricing',
		'pricing[_-]?plans?',
	],
	'names a licence key or a licence check, which is the credential a paywall consults before it unlocks anything': [
		'licen[cs]e[_-]?key',
		'licen[cs]e[_-]?status',
		'api[_-]?licen[cs]e',
		'is[_-]?licen[cs]ed',
		'has[_-]?licen[cs]e',
		'check[_-]?licen[cs]e',
		'validate[_-]?licen[cs]e',
		'activate[_-]?licen[cs]e',
		'licen[cs]e[_-]?activation',
		'activation[_-]?key',
	],
	'names a paid tier of this app, and a paid tier can only exist by withholding something from whoever has not paid': [
		'is[_-]?premium',
		'is[_-]?pro',
		'pro[_-]?version',
		'premium[_-]?version',
		'premium[_-]?only',
		'pro[_-]?only',
		'go[_-]?pro',
		'paid[_-]?tier',
		'upgrade[_-]?url',
		'upsell\\w*',
		'paywall',
	],
	'names a plan or a subscription the app would consult before it agrees to run a feature': [
		'plan[_-]?required',
		'required[_-]?plan',
		'plan[_-]?level',
		'billing[_-]?required',
		'subscription[_-]?required',
		'requires[_-]?subscription',
		'has[_-]?active[_-]?subscription',
		'is[_-]?subscribed',
		'trial[_-]?(?:expired|expires|days|ends?)',
	],
	'is a sentence that tells the merchant a feature is being withheld until they pay': [
		'upgrade\\s+to\\s+(?:the\\s+)?(?:a\\s+)?(?:pro|premium|paid)',
		'upgrade\\s+your\\s+plan',
		'requires?\\s+(?:an?\\s+)?(?:paid|premium|pro)',
		'requires?\\s+(?:a\\s+)?(?:valid\\s+)?licen[cs]e',
		'purchase\\s+(?:a\\s+)?licen[cs]e',
		'paid\\s+plan',
		'pro\\s+plan',
		'premium\\s+(?:feature|plan|version)',
		'unlock\\s+(?:this|the|all|more|full)',
		'available\\s+(?:only\\s+)?(?:in|with)\\s+(?:the\\s+)?(?:pro|premium|paid)',
		'start\\s+(?:your\\s+)?free\\s+trial',
	],
});

/**
 * Findings suppressed on purpose, keyed by the REASON they are suppressed.
 *
 * The shape is `{ "<reason>": ["<repository-relative path>:<line> [<matched text>]", ...] }`.
 * The reason is the KEY, so an entry cannot exist without one being written, and
 * the matched text is inside the key because one line can carry more than one
 * match and without it two of them would collapse into one exception.
 *
 * EMPTY TODAY, and that is a measured state rather than an empty stub: the
 * vocabulary was run against every file under `src/` on 2026-09-03 and matched
 * nothing, and again on 2026-09-19 — with the permission block's strings in
 * `src/ui/strings.ts` and the managed-pricing entries in the vocabulary — with
 * the same result. That is exactly what the boundaries and the lexer were chosen
 * for.
 * The occurrences that WOULD have needed an entry under a looser design — six
 * spellings of `plan` in the embedded screen's strings, "the paid service", "never
 * asks you to upgrade anything inside Shopify" — are not findings at all here.
 *
 * The list is enforced in BOTH directions. A finding that is not listed fails the
 * gate; an entry that no longer matches anything fails it too, naming the entry,
 * so an exception cannot quietly outlive the thing it excused. Moving a real
 * paywall in here is the exact move this gate exists to prevent: the commercial
 * boundary is the service, so there is no legitimate reason for this app to
 * consult a licence, a tier or a plan before it works.
 *
 * @type {Readonly<Record<string, readonly string[]>>}
 */
const ALLOWLIST = Object.freeze({});

/* -------------------------------------------------------------------------- */
/* The manifest                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Manifest tables that would declare a price, keyed by the REASON.
 *
 * Matched against the whole table name and against any table nested UNDER it, so
 * `[billing.plans]` is caught by the entry for `billing`. Nesting is checked in
 * that direction only, and the reason is measured: the manifest's own
 * `[[webhooks.subscriptions]]` is where the three compliance receivers are
 * declared, and a rule that matched the last segment of a table name would report
 * the mandatory part of this app as a charge. That is the false red the header of
 * this file says turns a gate into something somebody switches off, and it fired
 * on the first run.
 *
 * `subscription` is deliberately NOT here for the same reason: in a Shopify
 * manifest that word belongs to webhooks. A billing arrangement declared in this
 * file would live under `billing` or `pricing`, which are the names enumerated.
 *
 * @type {Readonly<Record<string, readonly string[]>>}
 */
const FORBIDDEN_MANIFEST_TABLES = Object.freeze({
	'declares a price or a billing arrangement for the app, and this app is free': [
		'billing',
		'pricing',
		'app_pricing',
		'plans',
	],
});

/**
 * Manifest keys that would declare a price, keyed by the REASON. Compared
 * case-insensitively against every key of every table.
 *
 * @type {Readonly<Record<string, readonly string[]>>}
 */
const FORBIDDEN_MANIFEST_KEYS = Object.freeze({
	'names an amount the merchant would be charged': ['price', 'pricing', 'amount', 'billing'],
	'names a tier or a trial, both of which only exist where something is withheld until a payment': [
		'plan',
		'plans',
		'tier',
		'trial_days',
		'trial',
	],
});

/**
 * Access scopes about charging or subscriptions, keyed by the REASON.
 *
 * This app requests SEVEN permissions — `read_orders` and `read_customers` to
 * read, and `write_products`, `write_inventory`,
 * `write_merchant_managed_fulfillment_orders`,
 * `write_third_party_fulfillment_orders` and `write_orders` to write — and
 * `scripts/check-app-manifest.mjs` is what holds that set equal to the frozen
 * constants, while `scripts/check-scope-justification.mjs` is what holds each one
 * to a written reason. This list is the narrower question neither sibling asks:
 * whether the permission asked for is one that only makes sense if money is going
 * to move.
 *
 * None of the five write permissions is. They write a catalogue, a stock level, a
 * fulfilment order and a refund, and the refund is the one worth naming: it is
 * money the MERCHANT returns to their own buyer for a return they accepted, which
 * is the merchant's commerce and not a payment to this app. The permissions
 * enumerated below are the other thing — an app reading its own subscription
 * contracts, its purchase options or its payment terms has one reason to do so,
 * and this app does not have it.
 *
 * @type {Readonly<Record<string, readonly string[]>>}
 */
const FORBIDDEN_MANIFEST_SCOPES = Object.freeze({
	'is a permission about subscriptions or payments, and an app that charges nothing has no use for one': [
		'read_own_subscription_contracts',
		'write_own_subscription_contracts',
		'read_purchase_options',
		'write_purchase_options',
		'read_payment_terms',
		'write_payment_terms',
		'write_payment_gateways',
		'write_payment_sessions',
	],
});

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

/**
 * The vocabulary, compiled once.
 *
 * @returns {{ pattern: RegExp, reason: string }[]}
 */
function compiledVocabulary() {
	/** @type {{ pattern: RegExp, reason: string }[]} */
	const compiled = [];

	for (const [reason, patterns] of Object.entries(PAYWALL_PATTERNS)) {
		if (reason.trim() === '') {
			throw new GateConfigurationError(
				'The paywall vocabulary has an entry with an empty reason. The reason is the key: an entry without a written reason is not an entry.',
			);
		}
		if (!Array.isArray(patterns)) {
			throw new GateConfigurationError(`The paywall vocabulary maps "${reason}" to something that is not a list.`);
		}
		for (const middle of patterns) {
			if (typeof middle !== 'string' || middle.trim() === '') {
				throw new GateConfigurationError(`The paywall vocabulary has an empty entry under the reason "${reason}".`);
			}
			try {
				compiled.push({ pattern: new RegExp(`${WORD_START}${middle}${WORD_END}`, 'gi'), reason });
			} catch (error) {
				const detail = error instanceof Error ? error.message : String(error);
				throw new GateConfigurationError(`The paywall vocabulary entry "${middle}" is not a valid pattern: ${detail}`);
			}
		}
	}

	return compiled;
}

/** @returns {Map<string, string>} "path:line [match]" -> reason */
function allowlistIndex() {
	return indexByReason(ALLOWLIST, 'allowlist');
}

/* -------------------------------------------------------------------------- */
/* Lexer                                                                       */
/* -------------------------------------------------------------------------- */

/** Ordinary code: identifiers, punctuation, the delimiters that matter. */
const CODE = 0;
/** Inside a string or template literal. Swept, because a sentence shown to a merchant is a promise. */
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
 *   - `CODE` carries the identifiers a paywall would be built out of.
 *   - `LITERAL` carries the sentences a merchant reads, which is where "upgrade
 *     to premium" would appear, so it is swept exactly like code.
 *   - `IGNORED` is invisible, which is what lets `src/ui/strings.ts` explain in a
 *     docblock that this app charges nothing.
 *
 * A template literal's `${...}` holes are classified as CODE; the surrounding text
 * is LITERAL.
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
 * number of the original file. Blanking rather than deleting is what makes the two
 * interchangeable.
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
		// An explicitly named file is inspected whatever its extension: the caller
		// pointed at it on purpose. Only directory WALKS filter.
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
 * `kind` is `'paywall'` for a vocabulary match in the code, `'manifest'` for a
 * price the manifest declares, and `'manifest-unreadable'` for a manifest that
 * could not be read at all — which is a finding rather than a skip, because half
 * of this gate is about that file.
 *
 * @typedef {{
 *   kind: 'paywall' | 'manifest' | 'manifest-unreadable',
 *   file: string,
 *   line: number,
 *   match: string,
 *   reason: string,
 *   context: string,
 * }} Finding
 */

/* -------------------------------------------------------------------------- */
/* Sweep 1 — the publishable code                                              */
/* -------------------------------------------------------------------------- */

/**
 * @param {string} filePath
 * @param {string} shown repository-relative path used in findings
 * @param {{ pattern: RegExp, reason: string }[]} vocabulary
 * @returns {Finding[]}
 */
function sweepFile(filePath, shown, vocabulary) {
	const text = read(filePath);
	const visible = withoutIgnorable(text, classify(text));
	const offsets = lineStartOffsets(text);
	const lines = text.split('\n');

	/** @type {Finding[]} */
	const findings = [];

	for (const { pattern, reason } of vocabulary) {
		pattern.lastIndex = 0;
		let match;
		while ((match = pattern.exec(visible)) !== null) {
			if (match[0] === '') {
				pattern.lastIndex += 1;
				continue;
			}
			const line = lineAt(offsets, match.index);
			findings.push({
				kind: 'paywall',
				file: shown,
				line,
				match: truncate(match[0]),
				reason,
				context: truncate(lines[line - 1] ?? ''),
			});
		}
	}

	return findings.sort((left, right) => left.line - right.line || left.match.localeCompare(right.match));
}

/* -------------------------------------------------------------------------- */
/* Sweep 2 — the manifest                                                      */
/* -------------------------------------------------------------------------- */

/**
 * The 1-based line on which `needle` first appears outside a comment, or 0.
 *
 * The decision is taken on the PARSED manifest, which has no comments in it; this
 * only locates the line so that a finding says where to look. A miss is reported
 * as line 0 rather than guessed, because a wrong line number is worse than none.
 *
 * @param {string[]} lines
 * @param {string} needle
 * @returns {number}
 */
function locateLine(lines, needle) {
	const wanted = needle.toLowerCase();
	for (let index = 0; index < lines.length; index += 1) {
		const raw = lines[index] ?? '';
		const commentAt = raw.indexOf('#');
		const code = commentAt === -1 ? raw : raw.slice(0, commentAt);
		if (code.toLowerCase().includes(wanted)) {
			return index + 1;
		}
	}
	return 0;
}

/**
 * Reads the manifest and reports every way it could declare something to pay for.
 *
 * @param {string} manifestPath
 * @returns {Finding[]}
 */
function sweepManifest(manifestPath) {
	const shown = displayPath(path.resolve(manifestPath));

	let text;
	try {
		text = readFileSync(manifestPath, 'utf8');
	} catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		// The manifest is the subject of half this gate, so not seeing it is a
		// red and never a shrug: a gate that cannot read its reference and
		// reports success is a guardrail that only looks like one.
		return [
			{
				kind: 'manifest-unreadable',
				file: shown,
				line: 0,
				match: manifestPath,
				reason: 'the manifest is half of what this gate checks, and it could not be read',
				context: detail,
			},
		];
	}

	const document = parseToml(text);
	const lines = text.split(/\r?\n/);
	const forbiddenTables = indexByReason(FORBIDDEN_MANIFEST_TABLES, 'forbidden manifest table list');
	const forbiddenKeys = indexByReason(FORBIDDEN_MANIFEST_KEYS, 'forbidden manifest key list');
	const forbiddenScopes = indexByReason(FORBIDDEN_MANIFEST_SCOPES, 'forbidden manifest scope list');

	/** @type {Finding[]} */
	const findings = [];

	/** @type {string[]} */
	const tableNames = [...document.tables.keys(), ...document.arrayTables.keys()];

	for (const name of tableNames) {
		if (name === '') {
			continue;
		}
		const lowered = name.toLowerCase();
		for (const [forbidden, reason] of forbiddenTables) {
			if (lowered === forbidden || lowered.startsWith(`${forbidden}.`)) {
				findings.push({
					kind: 'manifest',
					file: shown,
					line: locateLine(lines, `[${name}]`),
					match: `[${name}]`,
					reason,
					context: `table [${name}]`,
				});
			}
		}
	}

	/** @type {[string, Map<string, string | string[]>][]} */
	const everyTable = [];
	for (const [name, table] of document.tables) {
		everyTable.push([name, table]);
	}
	for (const [name, entries] of document.arrayTables) {
		for (const table of entries) {
			everyTable.push([name, table]);
		}
	}

	for (const [name, table] of everyTable) {
		for (const key of table.keys()) {
			const reason = forbiddenKeys.get(key.toLowerCase());
			if (reason !== undefined) {
				const where = name === '' ? 'the top level' : `[${name}]`;
				findings.push({
					kind: 'manifest',
					file: shown,
					line: locateLine(lines, `${key} =`),
					match: key,
					reason,
					context: `key "${key}" in ${where}`,
				});
			}
		}
	}

	const scopesValue = document.tables.get('access_scopes')?.get('scopes');
	/** @type {string[]} */
	const scopes = Array.isArray(scopesValue)
		? scopesValue
		: typeof scopesValue === 'string'
			? scopesValue.split(',')
			: [];
	for (const scope of scopes.map((entry) => entry.trim()).filter((entry) => entry !== '')) {
		const reason = forbiddenScopes.get(scope.toLowerCase());
		if (reason !== undefined) {
			findings.push({
				kind: 'manifest',
				file: shown,
				line: locateLine(lines, scope),
				match: scope,
				reason,
				context: `access scope "${scope}"`,
			});
		}
	}

	return findings;
}

/* -------------------------------------------------------------------------- */
/* The gate                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Sweeps the publishable code and the manifest, and returns every finding.
 *
 * Exported so that the self-check tests can assert on the FINDINGS — file, line
 * and matched text — without parsing stdout, while the command line below keeps
 * being what CI runs.
 *
 * @param {string} [srcDir] file or directory to sweep; defaults to `src`
 * @param {string} [manifestPath] manifest to read; defaults to `shopify.app.toml`
 * @returns {Finding[]}
 * @throws {GateConfigurationError} when a path cannot be seen, read or understood
 */
export function scan(srcDir = DEFAULT_SOURCE_ROOT, manifestPath = DEFAULT_MANIFEST) {
	const vocabulary = compiledVocabulary();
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
		for (const finding of sweepFile(filePath, shown, vocabulary)) {
			const key = `${finding.file}:${finding.line} [${finding.match}]`;
			if (allowlist.has(key.toLowerCase())) {
				suppressed.add(key.toLowerCase());
				continue;
			}
			findings.push(finding);
		}
	}

	for (const [key] of allowlist) {
		const file = key.slice(0, key.lastIndexOf(':'));
		if (sweptFiles.has(file) && !suppressed.has(key)) {
			throw new GateConfigurationError(
				`The allowlist entry "${key}" suppressed nothing. The file was swept and the finding is gone: remove the entry, so a stale exception cannot sit here looking like coverage.`,
			);
		}
	}

	findings.push(...sweepManifest(manifestPath));

	return findings;
}

/* -------------------------------------------------------------------------- */
/* Entry point                                                                 */
/* -------------------------------------------------------------------------- */

const HELP_TEXT = `No-paywall gate.

  node check-no-paywall.mjs [srcDir] [manifest]

Fails when the publishable code names a licence check, a paid tier, a plan gate or
a Shopify Billing API call, and when the app manifest declares a price, a billing
table or a permission about charging. Comments are not inspected: the
documentation of this repository explains the rule in order to keep it.

srcDir defaults to src, manifest to shopify.app.toml.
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
		process.stderr.write('no-paywall gate: expected at most two paths (srcDir, manifest).\n');
		return EXIT_MISCONFIGURED;
	}
	const srcDir = positional[0] ?? DEFAULT_SOURCE_ROOT;
	const manifestPath = positional[1] ?? DEFAULT_MANIFEST;

	/** @type {Finding[]} */
	let findings;
	try {
		findings = scan(srcDir, manifestPath);
	} catch (error) {
		if (error instanceof GateConfigurationError) {
			process.stderr.write(`no-paywall gate: ${error.message}\n`);
			return EXIT_MISCONFIGURED;
		}
		throw error;
	}

	if (findings.length === 0) {
		process.stdout.write(
			`no-paywall gate: 0 findings under ${displayPath(path.resolve(srcDir))}; ${displayPath(path.resolve(manifestPath))} declares nothing to pay for.\n`,
		);
		return EXIT_OK;
	}

	for (const finding of findings) {
		process.stdout.write(`${finding.file}:${finding.line}: ${finding.match}\n`);
		process.stdout.write(`    in: ${finding.context}\n`);
		process.stdout.write(`    reason: ${finding.reason}\n`);
	}
	process.stdout.write(
		`no-paywall gate: ${findings.length} finding(s). This app is free in the App Store and gates nothing behind a payment made inside Shopify; the commercial boundary is Factuarea, on its own site (docs/SUBMISSION.md, section 4).\n`,
	);
	return EXIT_FINDINGS;
}

const invokedPath = process.argv[1];
const isEntryPoint = invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href;
if (isEntryPoint) {
	process.exitCode = main(process.argv.slice(2));
}
