import type { SessionTokenRejectionReason } from './types.js';

/**
 * The complete catalogue of typed failures this app raises.
 *
 * Every message names the CAUSE and the NEXT STEP. A message that only says what
 * failed leaves whoever reads it — an operator in a log, a merchant on a screen,
 * a reviewer running a probe — with a broken app and no idea what to do, which is
 * worth exactly as much as no message at all.
 *
 * All messages are in English. That is the declared, bounded exception to the
 * project rule of writing user-facing text in Spanish, and its reason is that the
 * Shopify App Store requires it. The exception stops at this repository and its
 * sibling packages; the monorepo keeps Spanish with three-locale parity, and the
 * `check:english` gate enforces the English side here.
 *
 *
 * ## PROHIBITED IN EVERY MESSAGE, WITHOUT EXCEPTION
 *
 * No message in this file — and no message any other module builds — may contain:
 *
 *   - the Shopify application secret, in whole or in part;
 *   - a store's access token, in whole or in part, encrypted or in the clear;
 *   - the session-store encryption key, in whole or in part;
 *   - any HMAC digest or session token this app computed or received;
 *   - any buyer personal data, which this app does not hold and must never start
 *     holding by way of an error message.
 *
 * The reason is not style. These messages reach application logs, support
 * tickets and screenshots, all of which have different readers than the values
 * themselves do. A message that echoes an expected signature hands over the one
 * value the comparison exists to protect and turns a rejected notice into a
 * forgery recipe; a message that echoes a token hands over a store.
 *
 * When a message needs to point at what failed, it names the FIELD, the
 * CONFIGURATION KEY or the OPERATION — never the value. The one exception is the
 * shop domain, which is not a secret, is chosen by the merchant, already travels
 * in a header on every notice, and without which an operator cannot tell which
 * store an error is about.
 */

/** Stable, machine-readable identity of each failure. */
export type ShopifyAppErrorCode =
	| 'invalid_signature'
	| 'install_state_rejected'
	| 'shop_domain_rejected'
	| 'session_token_rejected'
	| 'credential_revoked'
	| 'unknown_api_version'
	| 'configuration_incomplete';

/**
 * Base of every failure this app raises on purpose.
 *
 * It exists so a caller can tell "a rule of this app said no" from "something
 * unexpected broke", which are answered differently: the first is a status code
 * this app chose, the second is a 500. `code` is what callers branch on; the
 * message is for the human.
 */
export class ShopifyAppError extends Error {
	public readonly code: ShopifyAppErrorCode;

	public constructor(code: ShopifyAppErrorCode, message: string) {
		super(message);
		this.code = code;
		this.name = new.target.name;
	}
}

/**
 * A signature did not verify, was absent, or was computed over material this app
 * could not read.
 *
 * Raised by both schemes and answered the same way in both: a rejection, with no
 * side effect of any kind. It never carries the received value or the expected
 * one — see the prohibition above.
 */
export class InvalidSignature extends ShopifyAppError {
	public constructor(message: string) {
		super('invalid_signature', message);
	}

	/** Webhook body whose signature header is missing, malformed or wrong. */
	public static webhookBody(): InvalidSignature {
		return new InvalidSignature(
			'The signature of this webhook notice does not verify against the Shopify application secret, so the ' +
				'notice was rejected and nothing was read, written or deleted. Shopify signs every notice with the ' +
				'application secret; a mismatch means either the secret configured in SHOPIFY_CLIENT_SECRET is not the ' +
				'one the application currently uses, or the request did not come from Shopify. Check the secret in the ' +
				'Partner Dashboard against SHOPIFY_CLIENT_SECRET, and if it was rotated recently, redeploy with the ' +
				'new value.',
		);
	}

	/** Browser request (app launch or authorisation return) that does not verify. */
	public static browserRequest(): InvalidSignature {
		return new InvalidSignature(
			'The signature of this request does not verify against the Shopify application secret, so no ' +
				'authorisation was started and no token was exchanged. Open the app from the Shopify admin or from ' +
				'the App Store listing instead of from a saved or edited link: the signature covers the whole query ' +
				'string, so a parameter added, removed or reordered by hand invalidates it.',
		);
	}
}

/**
 * The single-use state that ties an authorisation to the store that started it
 * was unknown, already spent, expired, or belongs to a different store.
 *
 * This is the check that stops an authorisation return assembled by a third party
 * from becoming a stored credential, so it fails closed and never falls back to
 * "carry on without a state".
 */
export class InstallStateRejected extends ShopifyAppError {
	public constructor(message: string) {
		super('install_state_rejected', message);
	}

	public static unknownOrAlreadyUsed(shopDomain: string): InstallStateRejected {
		return new InstallStateRejected(
			`The authorisation return for ${shopDomain} carried a state value this app does not recognise or has ` +
				'already spent, so no code was exchanged and no session was stored. Each authorisation may only be ' +
				'completed once and within a few minutes of starting. Open the app again from the Shopify admin to ' +
				'start a fresh authorisation.',
		);
	}

	public static shopMismatch(shopDomain: string): InstallStateRejected {
		return new InstallStateRejected(
			`The authorisation return for ${shopDomain} carried a state value issued for a different store, so no ` +
				'code was exchanged and no session was stored. Open the app again from the admin of the store you ' +
				'want to connect.',
		);
	}
}

/**
 * The value offered as a shop domain is not the permanent domain of a Shopify
 * store.
 *
 * Rejected rather than trimmed until it looks valid: reshaping a foreign domain
 * would authorise against a store that is not the merchant's, and the failure
 * would be invisible because the authorisation would work.
 */
export class ShopDomainRejected extends ShopifyAppError {
	public constructor(message: string) {
		super('shop_domain_rejected', message);
	}

	public static missing(): ShopDomainRejected {
		return new ShopDomainRejected(
			'This request did not carry a store domain, so there is no store to authorise or to serve. Open the app ' +
				'from the Shopify admin of the store you want to connect, which adds the store domain for you.',
		);
	}

	public static malformed(): ShopDomainRejected {
		return new ShopDomainRejected(
			'The store domain in this request is not the permanent domain of a Shopify store, so the request was ' +
				'rejected. Use the permanent domain, which ends in .myshopify.com and which you can read in your ' +
				'Shopify admin under Settings, Domains — not the custom domain you sell under, which Shopify does not ' +
				'authorise against.',
		);
	}
}

/**
 * The embedded session token was absent, did not verify, or asserts a store this
 * app is not serving.
 *
 * The reason is carried as a code so the caller can log which check failed; the
 * message stays the same for every reason on purpose, because telling an
 * unauthenticated caller which of eight checks it failed is a map of the checks.
 */
export class SessionTokenRejected extends ShopifyAppError {
	public readonly reason: SessionTokenRejectionReason;

	public constructor(reason: SessionTokenRejectionReason) {
		super(
			'session_token_rejected',
			'This request did not present a valid Shopify session token for this store, so nothing was served. The ' +
				'settings screen only answers requests made from inside the Shopify admin, where the App Bridge ' +
				'supplies that token. Open the app from your Shopify admin; if it was already open, reload it, ' +
				'because session tokens are short-lived by design.',
		);
		this.reason = reason;
	}
}

/**
 * Shopify refused a store's access token: the merchant uninstalled the app, or
 * the store reauthorised and the token this app holds is no longer the live one.
 *
 * It is not a generic failure and must never be reported as one: it is the signal
 * that triggers a fresh authorisation, and swallowing it into a 500 turns a
 * self-healing case into an app the merchant cannot open again.
 */
export class CredentialRevoked extends ShopifyAppError {
	public constructor(shopDomain: string) {
		super(
			'credential_revoked',
			`Shopify refused the stored access token for ${shopDomain}, so this app cannot read that store until it ` +
				'is authorised again. This happens after the app is uninstalled and reinstalled, or after the store ' +
				'authorises the application again. Open the app from the Shopify admin: it starts a fresh ' +
				'authorisation on its own, and no action is needed in Factuarea.',
		);
	}
}

/**
 * The pinned Admin API version is not listed in the version calendar.
 *
 * Startup fails on it rather than continuing, because a version with no known
 * end-of-support date is a version whose expiry nobody can see coming — and an
 * expired version does not error: Shopify falls forward to the oldest supported
 * one and answers HTTP 200 with another version's fields.
 */
export class UnknownApiVersion extends ShopifyAppError {
	public constructor(version: string) {
		super(
			'unknown_api_version',
			`The pinned Shopify Admin API version "${version}" is not listed in the version calendar, so this app ` +
				'refuses to start rather than call an API version whose end-of-support date it does not know. Add the ' +
				'version to src/admin/versionCalendar.ts with its published and supported-until dates taken from ' +
				"Shopify's API versioning page — written, never calculated — or pin a version already listed there in " +
				'SHOPIFY_ADMIN_API_VERSION.',
		);
	}
}

/**
 * The environment does not describe a runnable app.
 *
 * Always names the KEY, never the value: half the keys are secrets, and the other
 * half are useless to see echoed back. Raised for a missing key, a malformed one,
 * a placeholder left from `.env.example`, and for a configuration that mixes a
 * test environment with production credentials.
 */
export class ConfigurationIncomplete extends ShopifyAppError {
	public readonly key: string;

	public constructor(key: string, problem: string) {
		super(
			'configuration_incomplete',
			`This app cannot start: the environment variable ${key} ${problem} Fix it in the environment of this ` +
				'deployment — .env.example documents every key, what it is for and what shape it takes — and start ' +
				'the app again.',
		);
		this.key = key;
	}
}
