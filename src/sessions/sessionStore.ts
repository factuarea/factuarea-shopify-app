import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AppConfig } from '../config/env.js';
import { STORE_SESSION_FIELDS, type StoreSession } from '../contract/types.js';
import { isExpired } from './retention.js';

/**
 * Everything this app keeps, and the only place it keeps it.
 *
 *
 * ## THE FIELD LIST IS CLOSED. FOUR FIELDS, AND NOT A FIFTH.
 *
 * A record is `STORE_SESSION_FIELDS` and nothing else: the shop domain, the
 * ENCRYPTED access token, the instant the store authorised the app, and the
 * instant the session was last used. The list is enumerated in
 * `../contract/types.ts` and its closedness is asserted BY THE COMPILER there
 * (`STORE_SESSION_KEYS_ARE_CLOSED`), not by this comment; what this comment adds
 * is why anybody should care.
 *
 * The reason is that it is the whole of the app's answer to a
 * `customers/data_request` notice. That answer is "this application stores no
 * personal data about buyers", and it is TRUE — not diplomatic, not
 * a technicality — for exactly one reason: there is nowhere for such data to be.
 * No buyer name, no address, no email, no phone number, no tax identifier, and no
 * order. The app never reads an order; the connector does, in another deployment,
 * with its own dossier (`design.md` D6).
 *
 * That single sentence is also what keeps the Protected Customer Data (Level 2)
 * dossier short and what keeps `customers/redact` honest: a notice asking the app
 * to delete a buyer's data succeeds because there is nothing to delete, and the
 * receiver says so rather than pretending to have swept something.
 *
 * So adding a fifth field is not a small edit. It changes what a data request has
 * to return, what a redaction notice has to delete, what the dossier has to
 * defend, and what the `check:no-buyer-pii` gate reads. If a fifth field is ever
 * genuinely needed, those four things move in the same commit — and this
 * paragraph is what tells the person doing it that the cost is not the field.
 *
 *
 * ## Why files, and why written the way they are
 *
 * One JSON file per store under `SESSION_STORE_DIR`, named after the already
 * normalised shop domain. There is no database because there is nothing
 * relational here: the whole access pattern is get, put and delete by shop
 * domain, plus one sweep. A database would add a dependency, a migration story
 * and a second thing to separate between test and production, and would buy
 * nothing this cannot do.
 *
 * Writes go to a temporary file in the same directory and are moved into place
 * with `rename`, which is atomic within a filesystem. A crash therefore leaves
 * either the previous record or the new one, never half of either — and a
 * half-written session file is a store that cannot open the app and cannot be
 * told why. The temporary name ends in `.tmp` so the sweep never mistakes one for
 * a record.
 *
 * The directory is created `0o700` and the files `0o600`: the encrypted token is
 * only useless without the key, and the key sits in the environment of the same
 * process, so a second account able to read both has everything.
 *
 *
 * ## What this module does NOT do
 *
 * It does not renew `lastAccessedAt`. `get` reads; it does not write. Two reasons,
 * and the second is the one that matters: a `get` that also wrote would turn the
 * retention sweep — which reads every record — into an operation that refreshes
 * everything it inspects, so nothing would ever expire and nothing would report
 * it. The caller decides when a use is a use, and records it with `put`.
 *
 * It does not decrypt. The record holds `encryptedAccessToken` and hands it back
 * exactly as stored; `decryptToken` is called by whoever is about to USE the
 * token, at the moment of use (`./encryption.ts`).
 */

/** The four operations, frozen in `../contract/constants.ts` by phase 1. */
export interface SessionStore {
	/** Writes a store's session, replacing any previous one atomically. */
	put(session: StoreSession): Promise<void>;

	/** Reads a store's session, or `null` when there is none this app can use. */
	get(shopDomain: string): Promise<StoreSession | null>;

	/** Removes a store's session. Succeeds whether or not one was there. */
	delete(shopDomain: string): Promise<void>;

	/** Deletes every session past the declared retention period and returns how many. */
	purgeExpired(now: Date): Promise<number>;
}

/** Permissions of the session directory: readable only by the account that runs the app. */
export const SESSION_DIRECTORY_MODE = 0o700;

/** Permissions of each session file, for the same reason. */
export const SESSION_FILE_MODE = 0o600;

/** Suffix of a stored record. A file without it is not a session and is never read as one. */
export const SESSION_FILE_SUFFIX = '.json';

/**
 * Shape a value must have to become a file name in the session directory.
 *
 * THIS IS NOT THE SHOP DOMAIN RULE, and reading it as one is the mistake to
 * avoid. What a permanent Shopify domain looks like — the `.myshopify.com`
 * suffix, the handle alphabet, the length ceiling — is implemented ONCE, in
 * `src/security/shopDomain.ts`, and deliberately not restated anywhere else
 * (`../contract/constants.ts`, section 4). Callers normalise there before they
 * reach this module.
 *
 * What this pattern is, is a filesystem guard: it exists so that a value which
 * skipped normalisation cannot become a path. `..` would climb out of the
 * directory, a `/` would write into another one, a leading `.` would produce a
 * file the sweep does not list. It should never fire in production, and if it
 * does, the caller forgot to normalise — which is what `UnsafeSessionKey` says.
 */
const SAFE_SESSION_KEY_PATTERN = /^[a-z0-9][a-z0-9.-]{0,126}$/;

/**
 * A shop domain that cannot safely become a file name.
 *
 * A plain `Error` and not one of the typed failures of `../contract/errors.ts`:
 * that catalogue is closed, and every code in it maps to an answer this app gives
 * an HTTP caller. This is not one of those. It is an assertion that a caller
 * skipped `normalizeShopDomain`, and it is a bug in the caller, not a rejection
 * of the merchant.
 */
export class UnsafeSessionKey extends Error {
	public constructor() {
		super(
			'A session was addressed by a value that cannot safely become a file name, so nothing was read, written ' +
				'or deleted. Shop domains reach the session store already normalised, by way of normalizeShopDomain in ' +
				'src/security/shopDomain.ts; a caller that skips it can reach here with a path segment instead of a ' +
				'domain. Normalise before calling.',
		);
		this.name = 'UnsafeSessionKey';
	}
}

/** The session store this app runs on, built from the validated configuration. */
export function createSessionStore(config: Pick<AppConfig, 'sessionStoreDir'>): SessionStore {
	return new FileSessionStore(config.sessionStoreDir);
}

/** One JSON file per store, under a directory only this app can read. */
export class FileSessionStore implements SessionStore {
	private readonly directory: string;

	/**
	 * @param directory Absolute path of the session directory, i.e. `SESSION_STORE_DIR`. Created on first write.
	 */
	public constructor(directory: string) {
		this.directory = directory;
	}

	/**
	 * Writes the session, replacing any previous one.
	 *
	 * The payload is assembled field by field from `STORE_SESSION_FIELDS` rather
	 * than by serialising the argument. TypeScript stops a fifth field at compile
	 * time for callers it compiles; this stops one at runtime for a value that
	 * arrived as `unknown` and was cast, or that came back widened from a
	 * boundary. It is what makes "four fields, and not a fifth" a property of the
	 * FILE rather than of the caller.
	 *
	 * @throws UnsafeSessionKey when the shop domain did not come from `normalizeShopDomain`.
	 */
	public async put(session: StoreSession): Promise<void> {
		const fileName = this.requireFileName(session.shopDomain);

		const record: Record<string, string> = {};

		for (const field of STORE_SESSION_FIELDS) {
			record[field] = session[field];
		}

		await this.ensureDirectory();

		const target = join(this.directory, fileName);
		const temporary = `${target}.${randomBytes(8).toString('hex')}.tmp`;

		try {
			await writeFile(temporary, `${JSON.stringify(record, null, '\t')}\n`, {
				encoding: 'utf8',
				mode: SESSION_FILE_MODE,
			});

			// `mode` on creation is masked by the process umask, so it is a request
			// and not a guarantee. This file was just created by this call, so
			// tightening it is unambiguous — nobody else's permissions are being
			// overwritten — and it happens before the rename, so the record is never
			// readable by anyone else, not even for an instant.
			await chmod(temporary, SESSION_FILE_MODE);
			await rename(temporary, target);
		} catch (error) {
			await rm(temporary, { force: true });

			throw error;
		}
	}

	/**
	 * Reads the session of one store.
	 *
	 * Returns `null` — never a partial record and never a throw — when the file is
	 * absent, unparseable, or does not hold exactly the four fields. A record this
	 * app cannot read is a record it cannot use, and the caller's answer to both is
	 * the same: authorise again (`design.md` D10). The file is left in place rather
	 * than deleted, so an operator can look at what went wrong; the next `put`
	 * replaces it.
	 *
	 * @throws UnsafeSessionKey when the shop domain did not come from `normalizeShopDomain`.
	 */
	public async get(shopDomain: string): Promise<StoreSession | null> {
		const fileName = this.requireFileName(shopDomain);

		let raw: string;

		try {
			raw = await readFile(join(this.directory, fileName), 'utf8');
		} catch (error) {
			if (isNotFound(error)) {
				return null;
			}

			throw error;
		}

		return parseSession(raw, shopDomain);
	}

	/**
	 * Removes a store's session.
	 *
	 * Idempotent on purpose: this runs from the uninstall notice and from the shop
	 * redaction notice, both of which Shopify retries, and a second delivery must
	 * answer success rather than fail on a record that is already gone.
	 *
	 * @throws UnsafeSessionKey when the shop domain did not come from `normalizeShopDomain`.
	 */
	public async delete(shopDomain: string): Promise<void> {
		const fileName = this.requireFileName(shopDomain);

		await rm(join(this.directory, fileName), { force: true });
	}

	/**
	 * Deletes every session past the retention period declared in `./retention.ts`.
	 *
	 * Records this store cannot read are LEFT ALONE and not counted, which is a
	 * choice with a reason on both sides. Deleting a file the app cannot identify
	 * as its own is a power the retention rule does not need; and an unreadable
	 * record is already inert, because `get` refuses it, so no store is using it
	 * and no live credential is being kept. What is NOT left alone is a readable
	 * record with an unreadable timestamp: that one counts as expired, in
	 * `isExpired`, precisely so that corrupting a date is not a way to outlive the
	 * retention promise.
	 *
	 * @param now The reference instant.
	 *
	 * @returns How many sessions were deleted.
	 */
	public async purgeExpired(now: Date): Promise<number> {
		let entries: readonly string[];

		try {
			entries = await readdir(this.directory);
		} catch (error) {
			if (isNotFound(error)) {
				return 0;
			}

			throw error;
		}

		let removed = 0;

		for (const entry of entries) {
			if (!entry.endsWith(SESSION_FILE_SUFFIX)) {
				continue;
			}

			const shopDomain = entry.slice(0, -SESSION_FILE_SUFFIX.length);

			// A name that is not a safe key is not something this store wrote, so it
			// is skipped rather than allowed to abort the sweep. One stray file must
			// not stop every expired credential in the directory from being deleted.
			if (fileNameFor(shopDomain) === null) {
				continue;
			}

			const session = await this.get(shopDomain);

			if (session === null || !isExpired(session, now)) {
				continue;
			}

			await this.delete(shopDomain);
			removed += 1;
		}

		return removed;
	}

	/** Creates the session directory if it is not there, and tightens what it created. */
	private async ensureDirectory(): Promise<void> {
		const created = await mkdir(this.directory, { recursive: true, mode: SESSION_DIRECTORY_MODE });

		// `mkdir` returns the first path it created, or `undefined` when everything
		// already existed. Tightening only in the first case is deliberate: the mode
		// above is masked by the umask and needs the chmod to be exact, but an
		// existing directory belongs to whoever provisioned it and silently changing
		// its permissions on every write is not this module's call.
		if (created !== undefined) {
			await chmod(this.directory, SESSION_DIRECTORY_MODE);
		}
	}

	/** The file name of a store, or refuse. */
	private requireFileName(shopDomain: string): string {
		const fileName = fileNameFor(shopDomain);

		if (fileName === null) {
			throw new UnsafeSessionKey();
		}

		return fileName;
	}
}

/** The file name a shop domain maps to, or `null` when it cannot safely map to one. */
function fileNameFor(shopDomain: string): string | null {
	if (!SAFE_SESSION_KEY_PATTERN.test(shopDomain) || shopDomain.includes('..')) {
		return null;
	}

	return `${shopDomain}${SESSION_FILE_SUFFIX}`;
}

/**
 * Turns stored text into a session, or `null`.
 *
 * The key set has to match `STORE_SESSION_FIELDS` EXACTLY — no missing field and
 * no extra one. Rejecting an extra field is the read side of the closed list: a
 * record that grew a fifth field was not written by this version of the app, and
 * reading it would let something the dossier does not describe back into memory.
 *
 * The stored `shopDomain` also has to be the one being asked for. The file name
 * already guarantees that, so this is belt and braces — but it is the cheap half
 * of "a session stored for store A is never returned when store B asks", and the
 * expensive half would be discovering otherwise in production.
 */
function parseSession(raw: string, shopDomain: string): StoreSession | null {
	let parsed: unknown;

	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}

	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		return null;
	}

	const record = parsed as Record<string, unknown>;
	const keys = Object.keys(record);

	if (keys.length !== STORE_SESSION_FIELDS.length) {
		return null;
	}

	for (const field of STORE_SESSION_FIELDS) {
		if (typeof record[field] !== 'string') {
			return null;
		}
	}

	const session: StoreSession = {
		shopDomain: record['shopDomain'] as string,
		encryptedAccessToken: record['encryptedAccessToken'] as string,
		installedAt: record['installedAt'] as string,
		lastAccessedAt: record['lastAccessedAt'] as string,
	};

	return session.shopDomain === shopDomain ? session : null;
}

/** Whether a filesystem error means "there is nothing there". */
function isNotFound(error: unknown): boolean {
	return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT';
}
