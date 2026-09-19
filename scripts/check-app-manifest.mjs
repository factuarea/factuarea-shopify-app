#!/usr/bin/env node
/**
 * Manifest coherence gate: `shopify.app.toml` and the frozen code constants say
 * the same thing, on the three points Shopify actually acts on.
 *
 * The manifest is not documentation. It is what Shopify reads to decide which
 * permissions the install screen asks for, which Admin API version a webhook
 * body is serialised with, and — the expensive one — which address it delivers
 * each notice it sends to. The code is what answers at those addresses. Nothing
 * in the platform compares the two, so a path renamed on one side and not the
 * other produces an app whose webhooks are called at an address that answers
 * 404. For a compliance notice the App Store review reads that as "does not
 * answer 401", because a 404 is not a 401, and the submission is suspended; for
 * the uninstall notice it means a store that stays half-installed for ever.
 *
 * Three points are compared, and they are the three the review can suspend for:
 *
 *   1. REQUESTED PERMISSIONS — `[access_scopes] scopes` against
 *      `REQUESTED_SCOPES`, PERMISSION BY PERMISSION and in both directions: one
 *      the manifest declares and the code does not request is as wrong as the
 *      reverse, and each is named on its own line rather than dumped as two
 *      lists to diff by eye. Both authorisation legs run against the SAME
 *      Shopify application (`src/contract/constants.ts` §1), so a set that
 *      differs makes the backend's credential leg ask the merchant for consent a
 *      second time. And, once the two sides hold the same permissions, their
 *      ORDER: `shopify.app.toml` says in as many words that the set is written
 *      "in the SAME ORDER as the constant", and the third site below compares
 *      itself by name AND by order, so a manifest carrying the seven shuffled
 *      used to satisfy every check here while breaking a promise two other files
 *      are written against. The order finding names both sequences and is part of
 *      THIS point, not a fourth one — the count the green line prints does not
 *      move, because nothing new is being compared, only more of the same value.
 *   2. ADMIN API VERSION — `[webhooks] api_version` against
 *      `DEFAULT_ADMIN_API_VERSION`. Raising the pin means moving BOTH, together;
 *      this gate is what makes "together" a fact instead of an intention.
 *   3. EVERY DECLARED ADDRESS — the `uri` of each `[[webhooks.subscriptions]]`
 *      against `WEBHOOK_TOPICS`, walked WHOLE and in both directions: a topic
 *      the code serves that the manifest never subscribes, and a topic the
 *      manifest subscribes that the code does not serve, are both findings, and
 *      both name the topic and the two addresses. Subscriptions are read under
 *      BOTH keys the Shopify CLI format uses — `compliance_topics` for the three
 *      mandatory ones, `topics` for the application-lifecycle ones — because
 *      "does the manifest send this notice where the code answers" is the same
 *      question for all of them.
 *
 * Point 3 used to be "the three compliance addresses", and the hole that wording
 * left was real and measured: `app/uninstalled` has always been in
 * `WEBHOOK_TOPICS` and always been in the manifest, and NOTHING compared the two.
 * Rename it on one side only and Shopify would deliver an uninstall to a 404
 * while this gate stayed green. Adding a fifth subscription (`app/scopes_update`)
 * without closing that hole would have doubled it instead.
 * `COMPLIANCE_WEBHOOK_ROUTES` keeps its own meaning in the contract — it is the
 * set the submission promises an exact 401 for, and what
 * `test/complianceWebhooks.test.ts` probes — but it is no longer what this gate
 * iterates, because address coherence was never a compliance-only question.
 *
 * ## The point this gate CANNOT see: the permission set has a THIRD site
 *
 * Point 1 compares two sites. There is a third, and it lives in another
 * repository — the Factuarea monorepo:
 *
 *     backend/app/Integration/Infrastructure/Provider/Adapters/Shopify/
 *         ShopifyOAuthAdapter.php  —  constant `REQUIRED_SCOPES`
 *
 * That is the set the backend's credential leg asks the merchant for. It has to
 * be the SAME permissions in the SAME order, because both legs authorise against
 * this one Shopify application, and a set that differs there makes the merchant
 * consent twice. No gate in THIS repository can read it: the file is not here.
 * Its guard lives on that side — the unit test `ShopifyOAuthAdapterTest` asserts
 * the connector's set is exactly what this package declares, and names
 * `../factuarea-shopify-app/src/contract/constants.ts` in its failure message.
 *
 * So green here means the manifest and the code OF THIS PACKAGE agree. It does
 * not mean the connector agrees, and this gate never claims that it does.
 *
 * ## Usage
 *
 *     node scripts/check-app-manifest.mjs [manifest-path]
 *
 * `manifest-path` defaults to `shopify.app.toml` at the package root. Exit codes:
 *
 *   - 0 — every point agrees. The run prints HOW MANY points it checked, with
 *     the number of webhook addresses broken out of the total, so that a future
 *     narrowing of the comparison is visible in the log instead of silent. The
 *     counts are derived from the constants, never written down here: a gate
 *     that hard-codes what it claims to have checked can claim anything.
 *   - 1 — at least one divergence, OR the manifest does not exist / cannot be
 *     read. See "Why a missing manifest is a FAILURE" below.
 *   - 2 — the gate itself could not run: the compiled constants are not there.
 *
 * ## Why a missing manifest is a FAILURE and not a misconfiguration
 *
 * This is the decision task 17.2 exists for, and it is worth stating because the
 * sibling gate in this repository draws the line elsewhere. The manifest is the
 * SUBJECT of this gate, not its tooling. A gate that cannot see its subject and
 * exits 0 is a phantom guardrail: green means "the manifest agrees with the
 * code", and a missing manifest agrees with nothing. So an absent or unreadable
 * `shopify.app.toml` is reported as a finding and exits 1, in the same channel as
 * a divergence, because the remedy is the same — write the manifest.
 *
 * The compiled constants are the other side of that line. They are the gate's
 * TOOLING: `check:manifest` runs after `build` inside `verify`, so their absence
 * means the runner skipped a step, not that the repository is broken. That exits
 * 2 and names the missing file, so nobody reads "the gate could not run" as
 * "the manifest is fine".
 *
 * ## The TOML reader, and the subset it understands
 *
 * This repository has ZERO runtime dependencies and does not add one for a
 * configuration file with four keys in it. The reader below understands exactly
 * the TOML the Shopify CLI 3.x manifest format uses:
 *
 *     [table]                      table header
 *     [[array.of.tables]]          array-of-tables header
 *     key = "basic string"         basic and literal strings, escapes \" \\ \n \t
 *     key = ["a", "b"]             arrays of strings, on one line or several
 *     # comment                    outside a string
 *
 * Everything else — inline tables, multi-line strings, dates, nested arrays — is
 * kept as raw text and never interpreted. That is a deliberate limit, and its
 * failure mode is the safe one: a value the reader cannot make sense of reads as
 * ABSENT, and an absent value is a finding. The reader can therefore make this
 * gate too red, never too green. If a future manifest needs one of those
 * constructs, the fix is teaching the reader, and the gate will have said so.
 *
 * ## What a `uri` is allowed to look like
 *
 * Both forms Shopify accepts are accepted here, and only the PATH is compared:
 *
 *     uri = "/webhooks/customers/redact"                      relative
 *     uri = "https://app.example.com/webhooks/customers/redact" absolute
 *
 * The host is deliberately not compared: it is the deployment's public address,
 * it differs between the development store and production, and pinning it here
 * would make a correct manifest go red on every environment but one. The path is
 * the part the router has to match, so the path is the part this gate owns.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_MANIFEST = 'shopify.app.toml';

/** Where the frozen constants live once `npm run build` has compiled them. */
const COMPILED_CONSTANTS = '../dist/src/contract/constants.js';

/** The file the constants are WRITTEN in, named in every finding. */
const CONSTANTS_SOURCE = 'src/contract/constants.ts';

const EXIT_OK = 0;
const EXIT_FINDINGS = 1;
const EXIT_MISCONFIGURED = 2;

/** Printed where a value the other side declares has no counterpart at all. */
const ABSENT = '(absent)';

/** The gate could not run — as opposed to the manifest being wrong. */
class GateConfigurationError extends Error {}

/* -------------------------------------------------------------------------- */
/* A very small TOML reader                                                    */
/* -------------------------------------------------------------------------- */

/**
 * A parsed TOML document, reduced to the two shapes this gate reads.
 *
 * @typedef {Object} TomlDocument
 * @property {Map<string, Map<string, string | string[]>>} tables
 *   Singular tables, keyed by their dotted name (`access_scopes`, `webhooks`).
 * @property {Map<string, Array<Map<string, string | string[]>>>} arrayTables
 *   Array-of-tables, keyed by dotted name (`webhooks.subscriptions`), in the
 *   order they appear.
 */

/**
 * Removes a trailing `#` comment from a line, without cutting inside a string.
 *
 * Written as a scan rather than a regular expression on purpose: a `#` inside a
 * quoted value is legal TOML and cutting there would silently truncate a URI.
 *
 * @param {string} line
 * @returns {string}
 */
function stripComment(line) {
	let quote = '';
	for (let index = 0; index < line.length; index += 1) {
		const character = line[index];
		if (quote !== '') {
			if (character === '\\' && quote === '"') {
				index += 1;
			} else if (character === quote) {
				quote = '';
			}
			continue;
		}
		if (character === '"' || character === "'") {
			quote = character;
			continue;
		}
		if (character === '#') {
			return line.slice(0, index);
		}
	}
	return line;
}

/**
 * Decodes a TOML basic or literal string, or returns `null` when the text is
 * not a quoted string at all.
 *
 * @param {string} text already trimmed
 * @returns {string | null}
 */
function decodeString(text) {
	if (text.length < 2) {
		return null;
	}
	if (text.startsWith("'") && text.endsWith("'")) {
		// Literal string: no escape processing, by definition.
		return text.slice(1, -1);
	}
	if (!text.startsWith('"') || !text.endsWith('"')) {
		return null;
	}

	let decoded = '';
	for (let index = 1; index < text.length - 1; index += 1) {
		const character = text[index];
		if (character !== '\\') {
			decoded += character;
			continue;
		}
		index += 1;
		const escaped = text[index];
		if (escaped === 'n') {
			decoded += '\n';
		} else if (escaped === 't') {
			decoded += '\t';
		} else if (escaped === undefined) {
			return null;
		} else {
			decoded += escaped;
		}
	}
	return decoded;
}

/**
 * Splits the inside of a TOML array into its top-level elements.
 *
 * @param {string} inside text between `[` and `]`
 * @returns {string[]} raw element texts, trimmed, empties dropped
 */
function splitArrayElements(inside) {
	/** @type {string[]} */
	const elements = [];
	let current = '';
	let quote = '';
	let depth = 0;

	for (let index = 0; index < inside.length; index += 1) {
		const character = inside[index];
		if (quote !== '') {
			current += character;
			if (character === '\\' && quote === '"') {
				const next = inside[index + 1];
				if (next !== undefined) {
					current += next;
					index += 1;
				}
			} else if (character === quote) {
				quote = '';
			}
			continue;
		}
		if (character === '"' || character === "'") {
			quote = character;
			current += character;
			continue;
		}
		if (character === '[') {
			depth += 1;
		} else if (character === ']') {
			depth -= 1;
		}
		if (character === ',' && depth === 0) {
			elements.push(current.trim());
			current = '';
			continue;
		}
		current += character;
	}
	elements.push(current.trim());

	return elements.filter((element) => element !== '');
}

/**
 * Parses a value that may be a string, an array of strings, or something this
 * reader keeps as raw text.
 *
 * @param {string} text
 * @returns {string | string[]}
 */
function parseValue(text) {
	const trimmed = text.trim();
	if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
		return splitArrayElements(trimmed.slice(1, -1)).map((element) => decodeString(element) ?? element);
	}
	return decodeString(trimmed) ?? trimmed;
}

/**
 * Reads the TOML subset described in this file's header.
 *
 * @param {string} text
 * @returns {TomlDocument}
 */
export function parseToml(text) {
	/** @type {TomlDocument} */
	const document = { tables: new Map(), arrayTables: new Map() };

	/** @type {Map<string, string | string[]>} */
	let current = new Map();
	document.tables.set('', current);

	const lines = text.split(/\r?\n/);
	for (let index = 0; index < lines.length; index += 1) {
		const raw = lines[index];
		if (raw === undefined) {
			continue;
		}
		let line = stripComment(raw).trim();
		if (line === '') {
			continue;
		}

		if (line.startsWith('[[') && line.endsWith(']]')) {
			const name = line.slice(2, -2).trim();
			const entries = document.arrayTables.get(name) ?? [];
			current = new Map();
			entries.push(current);
			document.arrayTables.set(name, entries);
			continue;
		}

		if (line.startsWith('[') && line.endsWith(']')) {
			const name = line.slice(1, -1).trim();
			current = document.tables.get(name) ?? new Map();
			document.tables.set(name, current);
			continue;
		}

		const separator = line.indexOf('=');
		if (separator === -1) {
			continue;
		}
		const key = line.slice(0, separator).trim().replace(/^["']|["']$/g, '');
		let value = line.slice(separator + 1).trim();

		// An array may span several lines. Keep pulling them in until the
		// brackets balance, or until the file ends — in which case the value
		// stays unbalanced and reads as raw text, i.e. as absent, which is the
		// safe direction described in the header.
		if (value.startsWith('[')) {
			let depth = 0;
			let quote = '';
			const consume = (/** @type {string} */ chunk) => {
				for (let position = 0; position < chunk.length; position += 1) {
					const character = chunk[position];
					if (quote !== '') {
						if (character === '\\' && quote === '"') {
							position += 1;
						} else if (character === quote) {
							quote = '';
						}
						continue;
					}
					if (character === '"' || character === "'") {
						quote = character;
					} else if (character === '[') {
						depth += 1;
					} else if (character === ']') {
						depth -= 1;
					}
				}
			};
			consume(value);
			while (depth > 0 && index + 1 < lines.length) {
				index += 1;
				const next = lines[index];
				if (next === undefined) {
					break;
				}
				const stripped = stripComment(next).trim();
				value += ` ${stripped}`;
				consume(stripped);
			}
		}

		if (key !== '') {
			current.set(key, parseValue(value));
		}
	}

	return document;
}

/**
 * Reads a key as a list of strings, accepting the two spellings the Shopify CLI
 * uses for `scopes`: a real array, and one comma-separated string.
 *
 * @param {Map<string, string | string[]> | undefined} table
 * @param {string} key
 * @returns {string[] | null} `null` when the key is absent or unreadable
 */
function readStringList(table, key) {
	const value = table?.get(key);
	if (value === undefined) {
		return null;
	}
	if (Array.isArray(value)) {
		return value.map((entry) => entry.trim()).filter((entry) => entry !== '');
	}
	return value
		.split(',')
		.map((entry) => entry.trim())
		.filter((entry) => entry !== '');
}

/**
 * Reads a key as a single string.
 *
 * @param {Map<string, string | string[]> | undefined} table
 * @param {string} key
 * @returns {string | null}
 */
function readString(table, key) {
	const value = table?.get(key);
	if (typeof value !== 'string' || value.trim() === '') {
		return null;
	}
	return value.trim();
}

/**
 * Extracts the path of a webhook `uri`, in either of the two accepted forms.
 *
 * @param {string} value
 * @returns {string | null} `null` when it is neither a path nor an absolute URL
 */
function uriPath(value) {
	if (value.startsWith('/')) {
		return value;
	}
	try {
		return new URL(value).pathname;
	} catch {
		return null;
	}
}

/* -------------------------------------------------------------------------- */
/* The comparison                                                              */
/* -------------------------------------------------------------------------- */

/**
 * One reason the gate is red.
 *
 * Two kinds, because two things can be wrong and they read differently. A
 * `divergence` names the point and both sides; an `unreadable` says the subject
 * of the comparison is not there, which is a failure of the manifest and not of
 * the gate (see the header).
 *
 * @typedef {{ kind: 'divergence', point: string, manifest: string, code: string }} Divergence
 * @typedef {{ kind: 'unreadable', reason: string }} Unreadable
 * @typedef {Divergence | Unreadable} Finding
 */

/**
 * The three frozen values this gate compares the manifest against.
 *
 * Passed IN rather than imported inside, so that the comparison is a pure
 * function the tests can drive with reference manifests, and the one place that
 * reaches for the compiled build is `main`.
 *
 * @typedef {Object} FrozenConstants
 * @property {readonly string[]} requestedScopes
 * @property {string} adminApiVersion
 * @property {Readonly<Record<string, string>>} webhookPaths
 *   EVERY topic this app serves, mapped to the path that serves it — the whole
 *   of `WEBHOOK_TOPICS`, not the compliance subset. The count of entries here is
 *   what the green line reports as "webhook addresses".
 */

/**
 * @param {string} point
 * @param {string} manifest
 * @param {string} code
 * @returns {Divergence}
 */
function divergence(point, manifest, code) {
	return { kind: 'divergence', point, manifest, code };
}

/**
 * The two keys a `[[webhooks.subscriptions]]` block may list its topics under.
 *
 * `compliance_topics` is what the Shopify CLI format requires for the three
 * mandatory privacy notices; `topics` is what every other subscription uses.
 * Both are read, in this order, because a subscription is a subscription: the
 * question this gate asks — is the notice sent where the code answers — does not
 * change with the key it was written under. The key a topic WAS declared under is
 * kept, so that a finding names the line the reader has to go and edit.
 *
 * @type {readonly string[]}
 */
const SUBSCRIPTION_TOPIC_KEYS = ['compliance_topics', 'topics'];

/**
 * Every address the manifest declares, as topic -> what was found.
 *
 * @typedef {Object} DeclaredAddress
 * @property {string[]} paths every path declared for the topic, in file order.
 *   More than one is itself a finding: two subscriptions for one topic means
 *   Shopify picks, and the code answers at only one of them.
 * @property {Set<string>} keys the subscription key(s) the topic appeared under.
 */

/**
 * Compares a manifest against the frozen constants on the three points.
 *
 * @param {string} manifestPath file to read
 * @param {FrozenConstants} constants
 * @returns {Finding[]} empty when the three points agree
 */
export function checkManifest(manifestPath, constants) {
	let text;
	try {
		text = readFileSync(manifestPath, 'utf8');
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		// Task 17.2: the manifest is the subject, so not seeing it is a red, not
		// a shrug. Reported and returned as the ONLY finding, because every
		// other comparison would be a comparison against nothing.
		return [{ kind: 'unreadable', reason }];
	}

	const document = parseToml(text);
	/** @type {Finding[]} */
	const findings = [];

	/* 1. Requested permissions ------------------------------------------- */

	const manifestScopes = readStringList(document.tables.get('access_scopes'), 'scopes');
	const codeScopes = [...constants.requestedScopes];
	if (manifestScopes === null) {
		findings.push(divergence('access_scopes.scopes', ABSENT, codeScopes.join(',')));
	} else {
		const declared = new Set(manifestScopes);
		const expected = new Set(codeScopes);
		let membershipAgrees = true;
		for (const scope of manifestScopes) {
			if (!expected.has(scope)) {
				findings.push(divergence(`access_scopes.scopes["${scope}"]`, scope, ABSENT));
				membershipAgrees = false;
			}
		}
		for (const scope of codeScopes) {
			if (!declared.has(scope)) {
				findings.push(divergence(`access_scopes.scopes["${scope}"]`, ABSENT, scope));
				membershipAgrees = false;
			}
		}

		// ORDER, and only once the two sides hold the same permissions. See the
		// header: the manifest promises the set is written in the order of the
		// constant, and the THIRD site compares itself by name AND by order, so a
		// manifest holding the seven shuffled keeps a promise nobody checks while
		// breaking one two other files are written against.
		//
		// Guarded by `membershipAgrees` because a sequence cannot match while an
		// element is missing or extra: the lines above already name every permission
		// that differs, and a second line about the order would be noise on top of
		// the finding that explains it. It is NOT a fourth point — the count the
		// green line prints does not move — it is the rest of point 1.
		if (membershipAgrees && manifestScopes.join(',') !== codeScopes.join(',')) {
			findings.push(divergence('access_scopes.scopes (order)', manifestScopes.join(','), codeScopes.join(',')));
		}
	}

	/* 2. Admin API version ------------------------------------------------ */

	const manifestVersion = readString(document.tables.get('webhooks'), 'api_version');
	if (manifestVersion === null) {
		findings.push(divergence('webhooks.api_version', ABSENT, constants.adminApiVersion));
	} else if (manifestVersion !== constants.adminApiVersion) {
		findings.push(divergence('webhooks.api_version', manifestVersion, constants.adminApiVersion));
	}

	/* 3. Every declared address ------------------------------------------- */

	/** @type {Map<string, DeclaredAddress>} */
	const declaredAddresses = new Map();
	const singular = document.tables.get('webhooks.subscriptions');
	const subscriptions = [...(document.arrayTables.get('webhooks.subscriptions') ?? [])];
	if (singular !== undefined) {
		// `[webhooks.subscriptions]` written singular. Accepted so that the gate
		// reports the real problem — an address that disagrees — instead of
		// "topic absent" on a manifest a human reads as correct.
		subscriptions.push(singular);
	}

	for (const subscription of subscriptions) {
		const rawUri = readString(subscription, 'uri');
		const resolved = rawUri === null ? '(no uri)' : (uriPath(rawUri) ?? `(unreadable uri: ${rawUri})`);
		for (const key of SUBSCRIPTION_TOPIC_KEYS) {
			const topics = readStringList(subscription, key);
			if (topics === null) {
				continue;
			}
			for (const topic of topics) {
				const entry = declaredAddresses.get(topic) ?? { paths: [], keys: new Set() };
				entry.paths.push(resolved);
				entry.keys.add(key);
				declaredAddresses.set(topic, entry);
			}
		}
	}

	// Direction A: everything the CODE serves has to be subscribed, at the same
	// address. A topic the manifest never subscribes is the costliest failure of
	// the three, because Shopify simply never calls — nothing anywhere errors.
	for (const [topic, expectedPath] of Object.entries(constants.webhookPaths)) {
		const point = `webhooks.subscriptions.uri["${topic}"]`;
		const declared = declaredAddresses.get(topic);
		if (declared === undefined) {
			findings.push(divergence(point, ABSENT, expectedPath));
			continue;
		}
		if (declared.paths.length !== 1 || declared.paths[0] !== expectedPath) {
			findings.push(divergence(point, declared.paths.join(' + '), expectedPath));
		}
	}

	// Direction B: everything the MANIFEST subscribes has to be served. A topic
	// declared here that the code does not serve points Shopify at an address
	// that answers 404 — and for an order topic it would also be a second owner
	// for a behaviour the backend connector already owns.
	for (const [topic, declared] of declaredAddresses) {
		if (Object.hasOwn(constants.webhookPaths, topic)) {
			continue;
		}
		const key = [...declared.keys].join(' + ');
		findings.push(divergence(`webhooks.subscriptions.${key}["${topic}"]`, topic, ABSENT));
	}

	return findings;
}

/**
 * Renders a finding as the one line a reader has to act on.
 *
 * @param {Finding} finding
 * @param {string} manifestSite path shown as the manifest side
 * @returns {string}
 */
export function formatFinding(finding, manifestSite) {
	if (finding.kind === 'unreadable') {
		return (
			`cannot read ${manifestSite}: ${finding.reason}. The manifest is what this gate compares the ` +
			'code against, so a gate that cannot see it fails; it never reports a clean run.'
		);
	}
	return `${finding.point}: ${finding.manifest} ≠ ${finding.code} (${manifestSite} ↔ ${CONSTANTS_SOURCE})`;
}

/* -------------------------------------------------------------------------- */
/* Entry point                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Loads the frozen constants from the COMPILED build.
 *
 * `check:manifest` is the sixth link of `verify`, which starts with `build`, so
 * the compiled tree is there by the time this runs. When it is not, that is a
 * runner problem and it exits 2 saying so — never 0, because "I could not read
 * the code" is not "the manifest matches the code".
 *
 * @returns {Promise<FrozenConstants>}
 */
async function loadConstants() {
	const compiled = new URL(COMPILED_CONSTANTS, import.meta.url);
	let module;
	try {
		module = await import(compiled.href);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new GateConfigurationError(
			`cannot load the compiled constants at ${path.relative(process.cwd(), fileURLToPath(compiled))}: ` +
				`${reason}. Run \`npm run build\` first; \`verify\` does that for you.`,
		);
	}

	const scopes = module.REQUESTED_SCOPES;
	const version = module.DEFAULT_ADMIN_API_VERSION;
	const topics = module.WEBHOOK_TOPICS;
	if (!Array.isArray(scopes) || typeof version !== 'string' || typeof topics !== 'object' || topics === null) {
		throw new GateConfigurationError(
			`the compiled constants do not export the shape this gate reads (REQUESTED_SCOPES, ` +
				`DEFAULT_ADMIN_API_VERSION, WEBHOOK_TOPICS). Check ${CONSTANTS_SOURCE}.`,
		);
	}

	// The WHOLE topic map, deliberately unfiltered. It used to be narrowed to the
	// routes of `COMPLIANCE_WEBHOOK_ROUTES`, and that narrowing is the hole this
	// gate had: a topic outside the compliance set was compared by nobody.
	/** @type {Record<string, string>} */
	const webhookPaths = {};
	for (const [topic, route] of Object.entries(topics)) {
		webhookPaths[topic] = String(route);
	}

	return {
		requestedScopes: scopes.map((scope) => String(scope)),
		adminApiVersion: version,
		webhookPaths,
	};
}

const HELP_TEXT = `App manifest coherence gate.

  node check-app-manifest.mjs [manifest-path]

Compares shopify.app.toml against the frozen constants of ${CONSTANTS_SOURCE} on
three points: requested permissions — membership in both directions, and their
order once the two sides hold the same ones — Admin API version and the address of
EVERY webhook topic the code declares, compliance and application-lifecycle alike,
in both directions. A relative uri and an absolute one are both accepted; only the
path is compared.

The permission set has a third site this gate cannot see: REQUIRED_SCOPES in
ShopifyOAuthAdapter.php, in the Factuarea monorepo. Its own unit test guards it.

'manifest-path' defaults to ${DEFAULT_MANIFEST}. Exit codes: 0 coherent,
1 divergences or manifest missing, 2 the gate could not run (no compiled build).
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
	if (positional.length > 1) {
		process.stderr.write('app-manifest gate: expected at most one manifest path.\n');
		return EXIT_MISCONFIGURED;
	}
	const manifestPath = positional[0] ?? DEFAULT_MANIFEST;

	/** @type {FrozenConstants} */
	let constants;
	try {
		constants = await loadConstants();
	} catch (error) {
		if (error instanceof GateConfigurationError) {
			process.stderr.write(`app-manifest gate: ${error.message}\n`);
			return EXIT_MISCONFIGURED;
		}
		throw error;
	}

	const site = path.relative(process.cwd(), path.resolve(manifestPath)) || manifestPath;
	const findings = checkManifest(manifestPath, constants);

	if (findings.length === 0) {
		// Both numbers are DERIVED, so that narrowing the comparison narrows the
		// claim with it. A gate that printed "3 points checked" while comparing
		// one would be the phantom guardrail this repository exists to avoid, and
		// the address count is broken out because that is the number that moved.
		const addressCount = Object.keys(constants.webhookPaths).length;
		const pointCount = 2 + addressCount;
		process.stdout.write(
			`app-manifest gate: ${pointCount} points checked (requested permissions, Admin API version, ` +
				`${addressCount} webhook addresses), 0 divergences between ${site} and ${CONSTANTS_SOURCE}.\n`,
		);
		return EXIT_OK;
	}

	for (const finding of findings) {
		process.stdout.write(`${formatFinding(finding, site)}\n`);
	}
	process.stdout.write(
		`app-manifest gate: ${findings.length} finding(s). Fix the side that is wrong — raising the pinned ` +
			`API version, for one, means moving DEFAULT_ADMIN_API_VERSION and ${site} together.\n`,
	);
	return EXIT_FINDINGS;
}

const invokedPath = process.argv[1];
const isEntryPoint = invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href;
if (isEntryPoint) {
	process.exitCode = await main(process.argv.slice(2));
}
