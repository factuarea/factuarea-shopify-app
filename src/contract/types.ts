/**
 * Types that cross module boundaries.
 *
 * Only types more than one module reads live here. A type used inside a single
 * module stays inside it — moving it here would suggest a coupling that does not
 * exist and would invite someone to widen it for a caller that has none.
 */

/**
 * The field names of a stored store session, enumerated.
 *
 * This list is CLOSED, and the number four is load-bearing. It is what makes the
 * answer to a `customers/data_request` notice — "this application stores no
 * personal data about buyers" — true rather than merely convenient, and it is
 * what the Protected Customer Data dossier points at under "data minimisation"
 * (`design.md` D6).
 *
 * The `check:no-buyer-pii` gate reads this list and fails if it ever holds
 * anything else, so adding a fifth field is not a small edit: it changes what the
 * app has to answer to a data request, what the dossier has to defend, and what a
 * `customers/redact` notice has to delete. If a fifth field is genuinely needed,
 * all three move together.
 *
 * THE GRANTED SCOPES ARE NOT STORED HERE, AND THAT IS THE DECISION — not a
 * consequence of one. Now that the app requests write permissions, the obvious
 * next thought is to keep the set a store granted so the screen can render it
 * without asking. It is the wrong thought, and this is the file where someone is
 * going to have it, so the answer lives here: the grant is READ when it is needed
 * — inside the one Admin query the app already makes per launch and per screen
 * load, so it costs no extra round trip — and then discarded. Persisting it would
 * buy nothing and cost a fifth field in a list the compiler declares closed
 * (`STORE_SESSION_FIELD_COUNT` below), a red `check:no-buyer-pii` gate, a
 * different answer to a buyer's data request, one more section for the Level 2
 * dossier to defend, and one more thing a redaction notice has to erase. Zero
 * round trips saved, five obligations added.
 */
export const STORE_SESSION_FIELDS = [
	'shopDomain',
	'encryptedAccessToken',
	'installedAt',
	'lastAccessedAt',
] as const;

/** One of the four field names above. */
export type StoreSessionField = (typeof STORE_SESSION_FIELDS)[number];

/**
 * Everything this app keeps about a store. Four fields, and no buyer data of any
 * kind — not a name, not an address, not an email, not a tax identifier.
 */
export interface StoreSession {
	/** Permanent `<store>.myshopify.com` domain. The identity and the store key. */
	readonly shopDomain: string;
	/** Access token, encrypted at rest. Never held or logged in the clear. */
	readonly encryptedAccessToken: string;
	/** ISO-8601 instant the store authorised the app. */
	readonly installedAt: string;
	/** ISO-8601 instant of the last time the session was used. Drives retention. */
	readonly lastAccessedAt: string;
}

/**
 * The closed-ness of the record, asserted by the compiler rather than by a
 * comment. A fifth field on `StoreSession`, or a name that drifts from the list,
 * fails to compile here instead of failing silently in the dossier.
 */
export const STORE_SESSION_FIELD_COUNT: 4 = STORE_SESSION_FIELDS.length;

type StoreSessionKeysAreClosed = [
	Exclude<keyof StoreSession, StoreSessionField>,
	Exclude<StoreSessionField, keyof StoreSession>,
] extends [never, never]
	? true
	: false;

/** `true` only while the interface and the enumerated list name the same fields. */
export const STORE_SESSION_KEYS_ARE_CLOSED: StoreSessionKeysAreClosed = true;

/**
 * Outcome of verifying a signature, either scheme.
 *
 * Four outcomes and no boolean, because the three failures are not the same
 * event and the guard has to distinguish them to log honestly — even though all
 * three answer the same 401 to the caller. `unreadable` is the case where the raw
 * body could not be read at all: it is a rejection, never a pass, and never an
 * exception that escapes into a 500.
 */
export type SignatureVerificationResult =
	| { readonly outcome: 'valid' }
	| { readonly outcome: 'invalid' }
	| { readonly outcome: 'absent' }
	| { readonly outcome: 'unreadable' };

/** Why a session token was refused. */
export type SessionTokenRejectionReason =
	/** No `Authorization` header, or no bearer value in it. */
	| 'absent'
	/** Not three base64url segments, or the payload is not an object. */
	| 'malformed'
	/** The signature does not verify against the application secret. */
	| 'signature'
	/** `iss` does not belong to the store the token claims. */
	| 'issuer'
	/** `aud` is not this application's client id — a token minted for another app. */
	| 'audience'
	/** `dest` is not a shop domain, or not the one the request claims. */
	| 'destination'
	/** `exp` is in the past, beyond the declared clock tolerance. */
	| 'expired'
	/** `nbf` is in the future, beyond the declared clock tolerance. */
	| 'not-yet-valid'
	/** The token verifies, but no session is stored for that store. */
	| 'unknown-shop';

/**
 * Outcome of verifying an embedded session token.
 *
 * On success it carries the shop domain EXTRACTED FROM THE TOKEN. Callers use
 * that value and never the one that arrived as a query parameter: the parameter
 * is client data, the token is what Shopify asserts. On failure it carries only a
 * reason — never the token, never any part of the signature.
 */
export type SessionTokenVerificationResult =
	| {
			readonly outcome: 'valid';
			/** Shop domain asserted by the token, already normalised. */
			readonly shopDomain: string;
			/** ISO-8601 instant the token stops being valid. */
			readonly expiresAt: string;
	  }
	| {
			readonly outcome: 'rejected';
			readonly reason: SessionTokenRejectionReason;
	  };

/**
 * The uniform answer of a webhook receiver.
 *
 * Every receiver returns this and none of them writes to the response stream
 * itself, so the router is the single place a response is emitted and the tests
 * can assert on a value rather than on a mock. A rejection is
 * `{ status: 401, headers: {}, body: '' }` — the empty body is deliberate: a
 * rejected notice must not tell an unauthenticated caller anything, including
 * whether the store exists.
 */
export interface WebhookReceiverResponse {
	readonly status: number;
	readonly headers: Readonly<Record<string, string>>;
	readonly body: string;
}

/**
 * Whether a store's granted permissions cover what this app declares, and what is
 * missing when they do not.
 *
 * It lives in this file, and not inside `src/security/grantCoverage.ts` where it
 * is produced, because FOUR modules read it and none of them should have to
 * import the other's internals to name the answer: the install probe
 * (`src/oauth/installEntry.ts`) turns it into a redirect, the embedded screen
 * (`src/ui/embedded.ts`) turns it into screen state, the renderer
 * (`src/ui/render.ts`) turns it into the words a merchant reads, and the
 * scope-change receiver (`src/webhooks/appScopesUpdate.ts`) turns it into a
 * decision about whether the session survives. That is the rule this file states
 * at the top — only types more than one module reads live here — and this one
 * clears it four times over.
 *
 * `missing` is empty exactly when `covered` is true. It is kept rather than
 * derived because the message a merchant sees names the specific permissions that
 * are absent, and it arrives in the order the declared set enumerates them, so
 * that two runs produce the same sentence.
 */
export interface GrantCoverage {
	/** `true` when every declared permission is present in the grant. */
	readonly covered: boolean;
	/** The declared permissions absent from the grant, in declared order. */
	readonly missing: readonly string[];
}
