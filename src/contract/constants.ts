/**
 * Frozen contract of the Factuarea Shopify app.
 *
 * Every value in this file is consumed by more than one module, and every
 * signature listed below is implemented by exactly one. Nothing here may be
 * re-derived, re-spelled or re-invented somewhere else: two copies of a route
 * path or of a scope list diverge, and the copy that diverges is always the one
 * nobody was looking at.
 *
 * Measured against the Factuarea monorepo on 2026-09-03. Where a value has a
 * counterpart in the backend, the counterpart is named next to it so the two can
 * be compared without guessing.
 *
 *
 * ## 1. ONE Shopify application, TWO authorisation legs
 *
 * This is the decision that governs the whole package (`design.md` D1), and it
 * is the first thing anyone touching OAuth here has to understand.
 *
 * There is exactly ONE Shopify application, so there is exactly one
 * `client_id` / `client_secret` pair. This app reads it from
 * `SHOPIFY_CLIENT_ID` / `SHOPIFY_CLIENT_SECRET`; the Factuarea backend reads the
 * same pair from `services.shopify.client_id` / `client_secret`
 * (`backend/config/services.php`). Two callback URLs are registered on that
 * single application in the Partner Dashboard:
 *
 *   - `<APP_URL>/auth/callback`               — this app's own install leg
 *   - `<FACTUAREA_BASE_URL>/oauth/callback/shopify` — the backend's credential leg
 *     (`services.shopify.redirect_uri`, default `/oauth/callback/shopify`;
 *      route `GET /oauth/callback/{provider}` in `backend/routes/web.php`)
 *
 * WHY TWO, and why the obvious simplification is wrong. The App Store review
 * requires the FIRST response after an install to be the permission screen. The
 * backend's authorisation lane cannot produce it: `GET
 * api/integrations/{provider}/oauth-url` sits behind `RouteMiddleware::PROTECTED`
 * and `feature:integrations`, so it demands a Factuarea session and a plan, and
 * its exchange consumes a PKCE state only that authenticated query can mint
 * (`ConnectIntegrationCommandHandler`). Sending the first request there would put
 * a Factuarea sign-in page in front of Shopify's permission screen, which is the
 * exact rejection the review describes.
 *
 * So the split is:
 *
 *   - INSTALL LEG (this app). Verifies the launch signature, mints a single-use
 *     state, redirects to the store's permission screen, and on the way back
 *     verifies, exchanges and stores an encrypted access token. Its only use of
 *     that token is one presentation query per screen load.
 *   - CREDENTIAL LEG (the backend). Started from the embedded screen by a
 *     top-level navigation, with the merchant already signed in to Factuarea.
 *     `ShopifyOAuthAdapter` mints its own PKCE state, authorises and exchanges.
 *     This is the credential that ends up issuing invoices.
 *
 * Because both legs run against the SAME application and request the SAME
 * permissions, Shopify does not show a second consent screen — the merchant sees
 * a redirect, not a second decision. That is the whole reason `REQUESTED_SCOPES`
 * below must stay equal to `ShopifyOAuthAdapter::REQUIRED_SCOPES`
 * (`backend/app/Integration/Infrastructure/Provider/Adapters/Shopify/ShopifyOAuthAdapter.php`,
 * measured on 2026-09-19: the two read permissions plus `write_products`,
 * `write_inventory`, `write_merchant_managed_fulfillment_orders`,
 * `write_third_party_fulfillment_orders` and `write_orders`, in that ORDER).
 * Widen it on one side only and the second leg starts asking for consent again.
 *
 * The explanation above has not changed with the extension; the set it names has.
 * What the extension did change is the cost of getting it wrong: while the set
 * was read-only, a divergence merely annoyed the merchant with a second consent
 * screen. Now the second leg is the one that obtains the token the outbound lane
 * writes with, so a connector asking for less than this file declares produces a
 * stored credential that cannot publish — and the failure surfaces as a shipment
 * that never appears in the merchant's order, not as a consent screen anybody
 * sees.
 *
 * ONE REFINEMENT, since 2026-12-01 (`BR-INT-249`, DEV-212), measured against
 * `ShopifyLaneAccess::scopesFor()` in the backend on 2026-12-02. The SET both
 * sides declare is unchanged, and so is the equality above; what the backend leg
 * puts in its authorisation address is no longer always the whole set. It asks
 * for the permissions of the lanes the merchant's Factuarea account has: the two
 * reads for an account that only invoices the store's orders, and the write
 * permissions of the ERP modules (warehouses, fulfilment, returns) for an account
 * that has them. It is always a SUBSET of the seven, so Shopify has nothing new
 * to ask and still shows no second consent screen; and for the lanes an account
 * does not have there is nothing to publish, so a credential without those
 * permissions is the intended state and not a short grant. This app cannot tell
 * the two apart — it asks Factuarea nothing — so its own leg keeps asking for
 * all seven, which is what the manifest declares (`docs/RE-AUTHORISATION.md`,
 * section 5).
 *
 * What this app does NOT do, because the backend already does it and duplicating
 * it would produce two owners for one behaviour:
 *
 *   - it does not subscribe to, receive or process ORDER webhooks. The connector
 *     registers and repairs `orders/paid`, `orders/edited`, `refunds/create` and
 *     `orders/cancelled` itself (`ShopifyWebhookSubscriptionReconciler`,
 *     delivered to `{app.url}/api/webhooks/stores/shopify`). Never
 *     `orders/create`. The five webhook routes in `ROUTES` below are the three
 *     mandatory compliance topics plus the uninstall notice and the scope-change
 *     notice, and nothing else. Both of those last two are APPLICATION LIFECYCLE
 *     topics — they say something about this installation, not about a buyer or
 *     an order — which is precisely why they can live here without reopening the
 *     one-owner rule above.
 *   - it does not issue invoices, read orders or resolve the buyer's tax id.
 *   - it does not store a single field of buyer personal data (`design.md` D6).
 *
 *
 * ## 2. Frozen public signatures
 *
 * Each of these is written by exactly one later phase, in the file named next to
 * it. The CLASS or FUNCTION body belongs to that phase; the SIGNATURE is decided
 * here, because several phases are written in parallel against it and a signature
 * invented twice is a merge that compiles and then does the wrong thing.
 *
 * Types referenced below live in `./types.js`; errors in `./errors.js`; the
 * application configuration type in `../config/env.js`.
 *
 *   src/security/browserRequestSignature.ts
 *     verifyBrowserRequestSignature(
 *       query: Readonly<Record<string, string>>,
 *       secret: string,
 *     ): SignatureVerificationResult
 *
 *   src/security/webhookSignature.ts
 *     verifyWebhookSignature(
 *       rawBody: Buffer,
 *       headerValue: string | undefined,
 *       secret: string,
 *     ): SignatureVerificationResult
 *
 *   src/webhooks/rawBody.ts
 *     readRawBody(request: IncomingMessage): Promise<Buffer>
 *
 *   src/security/installState.ts
 *     issueInstallState(shop: string): string
 *     consumeInstallState(value: string, shop: string): void   // throws InstallStateRejected
 *
 *   src/security/shopDomain.ts
 *     normalizeShopDomain(value: string | undefined): string   // throws ShopDomainRejected
 *
 *   src/security/sessionToken.ts
 *     verifySessionToken(
 *       token: string | undefined,
 *       secret: string,
 *       shop: string | undefined,
 *     ): SessionTokenVerificationResult
 *
 *   src/sessions/sessionStore.ts
 *     interface SessionStore {
 *       put(session: StoreSession): Promise<void>
 *       get(shopDomain: string): Promise<StoreSession | null>
 *       delete(shopDomain: string): Promise<void>
 *       purgeExpired(now: Date): Promise<number>
 *     }
 *
 *   src/sessions/encryption.ts
 *     encryptToken(plaintext: string, keyHex: string): string
 *     decryptToken(ciphertext: string, keyHex: string): string
 *
 *   src/admin/apiVersion.ts
 *     resolveApiVersion(): string                              // throws UnknownApiVersion
 *
 *   src/admin/graphqlClient.ts
 *     interface AdminGraphQLClient {
 *       query<T>(
 *         session: StoreSession,
 *         document: string,
 *         variables?: Readonly<Record<string, unknown>>,
 *       ): Promise<T>                                          // throws CredentialRevoked
 *     }
 *
 *   src/oauth/authorizeUrl.ts
 *     buildAuthorizeUrl(shop: string, state: string): string
 *
 *   src/oauth/tokenExchange.ts
 *     exchangeCodeForToken(shop: string, code: string): Promise<string>
 *
 *   src/http/securityHeaders.ts
 *     securityHeadersFor(shop: string): Readonly<Record<string, string>>
 *
 *   src/ui/render.ts
 *     renderSettingsScreen(state: SettingsScreenState): string
 *
 * `SettingsScreenState` is owned by the screen phase and stays inside it: it does
 * not cross a module boundary that anyone else reads.
 *
 * ### Signatures frozen by the write-scope extension
 *
 * Same rule as above, and the same reason: several of the files below are written
 * in parallel against these shapes, so the shapes are decided once, here.
 *
 *   src/security/grantCoverage.ts
 *     coverageOf(granted: readonly string[]): GrantCoverage
 *     parseGrantedScopes(value: string): readonly string[]
 *
 *   src/webhooks/appScopesUpdate.ts
 *     createAppScopesUpdateReceiver(sessions: SessionStore): WebhookHandler
 *
 *   src/ui/reauthorise.ts
 *     buildReauthoriseUrl(
 *       verifiedShopDomain: string,
 *       config?: Pick<AppConfig, 'appUrl'>,
 *     ): string
 *     reauthoriseAnchorAttributes(url: string): Readonly<ReauthoriseAnchorAttributes>
 *
 *   src/oauth/installEntry.ts
 *     type CredentialProbe = 'holds' | 'revoked' | 'unproven' | 'insufficient-grant'
 *
 * `GrantCoverage` lives in `./types.js`, next to the other types more than one
 * module reads, and the reason is written there. `WebhookHandler` and
 * `SessionStore` are the ones the uninstall receiver already uses, unchanged: the
 * fifth receiver is the fourth one's shape, not a new one.
 *
 * TWO NOTES THAT ARE MEASUREMENTS rather than preferences, written here so that
 * the phases writing those files do not each have to rediscover them:
 *
 *   - `buildReauthoriseUrl` carries the configuration as a TRAILING, DEFAULTED
 *     parameter, which is the shape `buildAuthorizeUrl` already uses
 *     (`src/oauth/authorizeUrl.ts`), so that the short call — `buildReauthoriseUrl(shop)`
 *     — is the one that compiles. It needs the configuration at all because the
 *     destination is ABSOLUTE: the merchant presses inside the Shopify admin's
 *     frame, so a relative path would resolve against the admin's origin instead
 *     of this app's. `buildLinkAccountUrl` takes `factuareaBaseUrl` for exactly
 *     the same reason.
 *   - The `app/scopes_update` body carries the currently granted set as a JSON
 *     ARRAY under `current`, next to `previous`, `id`, `shop_id` and `updated_at`
 *     (measured against Shopify's published payload for this pinned version on
 *     2026-09-19). It is NOT the comma-separated string the token exchange
 *     answers with, so the receiver reads `current` as a list and
 *     `parseGrantedScopes` is for the OTHER form. Assuming one shape serves both
 *     is the mistake this note exists to prevent.
 *
 *
 * ## 3. Two signature schemes, never interchangeable
 *
 * Shopify signs two different things two different ways, and confusing them is
 * the expensive mistake (`design.md` D4):
 *
 *   - BROWSER REQUESTS (app launch, authorisation return): HMAC-SHA256 in
 *     LOWERCASE HEX over the sorted query string, excluding the signature
 *     parameter itself (`BROWSER_SIGNATURE_PARAMETER` below).
 *   - WEBHOOK BODIES: HMAC-SHA256 in BASE64 over the RAW BYTES of the body,
 *     carried in the `X-Shopify-Hmac-Sha256` header.
 *
 * They live in two separate modules on purpose. There is no generic
 * `verifyHmac(encoding)` here and there must never be one: the twenty lines it
 * saves buy an error no unit test can see, because both call sites would keep
 * passing their own vectors with the encodings swapped.
 *
 *
 * ## 4. Shop domain form — NOT restated here, and that is deliberate
 *
 * The permanent domain suffix (`.myshopify.com`), the handle alphabet
 * (`^[a-z0-9][a-z0-9-]*$`) and the 60-character handle ceiling are measured from
 * `ShopifyStoreCredentials::normalizeStoreDomain()` in the backend and are
 * implemented ONCE here, in `src/security/shopDomain.ts`. They are not copied
 * into this file: a constant nobody reads is a second truth waiting to drift,
 * and the module that owns the rule is the one the tests exercise.
 *
 *
 * ## 5. Module system
 *
 * `package.json` declares `"type": "module"` and `tsconfig.json` uses
 * `moduleResolution: "nodenext"`, so every relative import in this repository
 * carries the `.js` extension even when the target is a `.ts` file. See the
 * comment at the top of `tsconfig.json`.
 */

/**
 * Every HTTP path this app serves, and the whole set of them.
 *
 * They are frozen because three separate things have to agree on them and only
 * one of the three is code: the router (`src/server.ts`), the application
 * manifest (`shopify.app.toml`, which is what Shopify actually calls) and the
 * manifest coherence gate that compares the two. A path changed in one place and
 * not the others produces an app whose compliance webhooks Shopify calls at an
 * address that answers 404 — which the review reads as "does not respond 401",
 * because a 404 is not a 401.
 *
 * `embeddedScreen` is `/` on purpose: it is the app URL the merchant lands on
 * from the Shopify admin, and it is served ONLY to a valid session token for that
 * store. `installEntry` is the OAuth entry point, and it is the only path that
 * answers without a session token — with a redirect, and with nothing else
 * before it.
 */
export const ROUTES = {
	embeddedScreen: '/',
	installEntry: '/auth',
	oauthCallback: '/auth/callback',
	customersDataRequest: '/webhooks/customers/data_request',
	customersRedact: '/webhooks/customers/redact',
	shopRedact: '/webhooks/shop/redact',
	appUninstalled: '/webhooks/app/uninstalled',
	appScopesUpdate: '/webhooks/app/scopes_update',
} as const;

/**
 * The three mandatory compliance endpoints, as a list.
 *
 * The review hits these three — and only these three — with a deliberately wrong
 * signature and expects exactly 401 from each. Having them enumerated means the
 * guard, the tests and the manifest gate all iterate the same set instead of
 * three hand-written lists that can each forget a different one.
 *
 * THIS LIST STAYS AT THREE, and that is a decision rather than an oversight. The
 * uninstall notice and the scope-change notice are signed the same way, verified
 * by the same guard and answered with the same 401 — but they are not what the
 * review probes. This list is the set the submission promises to answer 401 to,
 * and widening it would quietly change what that promise means: it would claim a
 * guarantee about two endpoints nobody asked us to guarantee, and it would make a
 * future reader believe the review covers five when it covers three. The set that
 * means "signed, and therefore guarded" is `WEBHOOK_ROUTES` below, and that is
 * the one which grows.
 */
export const COMPLIANCE_WEBHOOK_ROUTES = [
	ROUTES.customersDataRequest,
	ROUTES.customersRedact,
	ROUTES.shopRedact,
] as const;

/**
 * Every path whose body is a signed webhook: compliance, plus the uninstall
 * notice, plus the scope-change notice. All five go through the same signature
 * guard and the same raw-body reader; the two lifecycle notices are not
 * compliance topics but they are signed the same way, and treating them
 * differently would be a second code path for one rule.
 *
 * Composed from `COMPLIANCE_WEBHOOK_ROUTES` rather than re-listing those three,
 * so that the compliance set cannot be edited in one place and forgotten here.
 */
export const WEBHOOK_ROUTES = [
	...COMPLIANCE_WEBHOOK_ROUTES,
	ROUTES.appUninstalled,
	ROUTES.appScopesUpdate,
] as const;

/**
 * Shopify webhook topics, spelled exactly as Shopify sends them in the
 * `X-Shopify-Topic` header, mapped to the path that serves each one.
 *
 * The three compliance topics are mandatory for every public app; the fourth is
 * what makes the reinstall test mean anything (`design.md` D10). ORDER topics are
 * absent on purpose — they belong to the backend connector.
 *
 * The fifth, `app/scopes_update`, is what keeps a store's session honest between
 * launches: a merchant who REMOVES a permission from their admin would otherwise
 * keep a live session, and an app that believes it can publish, until they next
 * open the app. Shopify emits it "whenever the access scopes of any installation
 * are modified" — so it also fires on a widening, which the receiver must treat
 * as a non-event.
 */
export const WEBHOOK_TOPICS = {
	'customers/data_request': ROUTES.customersDataRequest,
	'customers/redact': ROUTES.customersRedact,
	'shop/redact': ROUTES.shopRedact,
	'app/uninstalled': ROUTES.appUninstalled,
	'app/scopes_update': ROUTES.appScopesUpdate,
} as const;

/**
 * Shopify header names this app READS, lowercased.
 *
 * Lowercase because Node lowercases every incoming header name in
 * `IncomingMessage.headers`, so this is the form a lookup actually needs. The one
 * header this app WRITES keeps its canonical casing and lives in
 * `SHOPIFY_REQUEST_HEADERS` below.
 */
export const SHOPIFY_HEADERS = {
	/** Base64 HMAC-SHA256 of the RAW body. The only thing that authorises a webhook. */
	webhookHmac: 'x-shopify-hmac-sha256',
	/** Permanent `<store>.myshopify.com` domain of the sending store. */
	shopDomain: 'x-shopify-shop-domain',
	/** Topic of the notice, e.g. `customers/redact`. */
	topic: 'x-shopify-topic',
	/** Stable id of the notice across retries. */
	webhookId: 'x-shopify-webhook-id',
	/** Admin API version the notice was serialised with. */
	apiVersion: 'x-shopify-api-version',
	/** `Bearer <session token>` from the embedded screen. */
	authorization: 'authorization',
} as const;

/**
 * Header names this app WRITES on outgoing requests, canonically cased.
 */
export const SHOPIFY_REQUEST_HEADERS = {
	/** The store's access token, on every Admin API call. Never logged. */
	adminAccessToken: 'X-Shopify-Access-Token',
} as const;

/** Scheme of the `Authorization` header the embedded screen sends. */
export const SESSION_TOKEN_AUTHORIZATION_SCHEME = 'Bearer';

/**
 * Query-string parameter carrying the signature of a browser request.
 *
 * It is excluded from the signed material — the digest is computed over every
 * OTHER parameter, sorted — which is why the name has to be a shared constant and
 * not a literal repeated in two modules.
 */
export const BROWSER_SIGNATURE_PARAMETER = 'hmac';

/**
 * Permissions requested when the merchant authorises the store.
 *
 * Two to READ, which is what an invoice is made of, and five to WRITE, which is
 * what the outbound lane publishes back into the merchant's store. Measured equal
 * to `ShopifyOAuthAdapter::REQUIRED_SCOPES` in the Factuarea backend on
 * 2026-09-19, and that equality is load-bearing BY NAME AND BY ORDER: both
 * authorisation legs run against the same Shopify application, so a set that
 * differs on one side makes the second leg ask the merchant for consent again
 * (see section 1 above). `SHOPIFY_SCOPES` in the environment is validated against
 * this list at startup, and the manifest gate compares it against
 * `shopify.app.toml`.
 *
 * Every permission is here because a NAMED mutation requires it, never "just in
 * case" — `SCOPE_JUSTIFICATIONS` below carries the reason and the consumer for
 * each one, and a gate fails when the two lists stop matching.
 *
 * WHO EXERCISES THEM, because the App Store review asks and the answer is not
 * obvious: all five write permissions are exercised by the Factuarea BACKEND
 * CONNECTOR, using the token this app obtains. This app itself mutates nothing in
 * the store and is not going to. That is legitimate — one Shopify application,
 * two authorisation legs, which is why the sets must match — but it is exactly
 * the kind of thing a reviewer flags when nobody explains it.
 *
 * THREE PERMISSIONS DELIBERATELY NOT REQUESTED, so that nobody adds them back
 * thinking they were forgotten:
 *
 *   - `write_assigned_fulfillment_orders` — the permission of apps that ARE the
 *     fulfilment service assigned to a fulfilment order. Factuarea is not one: it
 *     publishes the shipment of orders the merchant serves from their own
 *     locations, or their external operator from theirs.
 *   - `read_products` — writing products already carries the read the catalogue
 *     push needs, so asking for it separately would be asking for more than is
 *     used, which delays a public app's review and frightens the merchant on the
 *     install screen.
 *   - `read_locations` — the backend lists the store's locations so the merchant
 *     can match each Factuarea warehouse to one (`ShopifyRemoteLocationReader`),
 *     and Shopify accepts `read_locations`, `read_inventory` or
 *     `read_markets_home` for that query; a write permission carries its read, so
 *     `write_inventory` already covers it. That is the backend adapter's reading of
 *     Shopify's documentation (2026-10-19) and has not been observed against a
 *     real store. Asking for it separately would be asking for more than is used.
 */
export const REQUESTED_SCOPES = [
	'read_orders',
	'read_customers',
	'write_products',
	'write_inventory',
	'write_merchant_managed_fulfillment_orders',
	'write_third_party_fulfillment_orders',
	'write_orders',
] as const;

/** Why one permission is requested, and which deployment actually uses it. */
export interface ScopeJustification {
	/** What the permission buys, in terms of what the platform publishes or reads. */
	readonly reason: string;
	/** The deployment that exercises it. Not necessarily this app. */
	readonly exercisedBy: string;
}

/**
 * One written justification per requested permission, and not one more.
 *
 * This is the constant that replaced an invariant rather than deleting it. The
 * repository used to assert that every requested permission began with `read_`,
 * which was a real defence and which this extension makes impossible to keep. The
 * rule that replaces it is stronger, because it keeps protecting the merchant
 * after the set stops being read-only: not "never ask for write", but NEVER ASK
 * FOR ANYTHING YOU CANNOT JUSTIFY.
 *
 * Two readers, on purpose, and that is what stops it from decaying into a
 * checkbox: whoever writes code reads it here, next to the set itself, and
 * whoever reviews the app reads it in `docs/PROTECTED-CUSTOMER-DATA.md`. The
 * scope-justification gate fails when a requested permission has no entry here,
 * when an entry names a permission that is no longer requested, or when the
 * dossier and this table disagree — an orphan justification is how a document
 * ends up describing an app that no longer exists.
 *
 * The compiler already enforces the first half: the key type is exactly the
 * members of `REQUESTED_SCOPES`, so a permission added there without an entry
 * here fails to compile, and an entry for a permission that is not requested
 * fails too. The gate exists for the half the compiler cannot see, which is the
 * dossier.
 */
export const SCOPE_JUSTIFICATIONS: Readonly<
	Record<(typeof REQUESTED_SCOPES)[number], ScopeJustification>
> = {
	read_orders: {
		reason: 'orders, lines, taxes and refunds: the material an invoice is made of',
		exercisedBy: 'the Factuarea backend connector',
	},
	read_customers: {
		reason: "the buyer's name, billing address and tax identifier, which a complete invoice requires",
		exercisedBy: 'the Factuarea backend connector',
	},
	write_products: {
		reason: 'publishing the catalogue and its prices into the store',
		exercisedBy: 'the Factuarea backend connector',
	},
	write_inventory: {
		reason:
			"publishing available stock into the store, and reading the store's locations so that each Factuarea warehouse can be matched to one",
		exercisedBy: 'the Factuarea backend connector',
	},
	write_merchant_managed_fulfillment_orders: {
		reason:
			'publishing preparation and shipment with its tracking for orders the merchant serves from their own locations',
		exercisedBy: 'the Factuarea backend connector',
	},
	write_third_party_fulfillment_orders: {
		reason:
			'the same, for orders assigned to the locations of an external logistics operator',
		exercisedBy: 'the Factuarea backend connector',
	},
	write_orders: {
		reason: 'publishing the refund of an accepted return',
		exercisedBy: 'the Factuarea backend connector',
	},
};

/**
 * Default pinned Admin API version, in `YYYY-MM` form.
 *
 * The environment may override it with `SHOPIFY_ADMIN_API_VERSION`, but this is
 * the value the manifest gate compares `shopify.app.toml` against and the value a
 * deployment gets when it declares nothing. It matches the backend pin
 * (`integrations.shopify.admin_api_version`, measured `2026-07` on 2026-12-02;
 * the backend moved from `2026-01` on 2026-10-04), so the two deployments do not
 * silently drift onto different versions of the same API.
 *
 * Whatever the value, it must exist in `src/admin/versionCalendar.ts` or the app
 * refuses to start: emitting against a version with no known end-of-support date
 * is how a fall-forward becomes an HTTP 200 with another version's fields.
 */
export const DEFAULT_ADMIN_API_VERSION = '2026-07';

/** Shape a pinned Admin API version has to have. */
export const ADMIN_API_VERSION_PATTERN = /^\d{4}-\d{2}$/;

/**
 * How many days before a pinned version's end of support the freshness check
 * turns red.
 *
 * The red is the point, not a side effect, and it arrives with a quarter's
 * notice. Its repair is raising the pinned version — never moving the date.
 */
export const API_VERSION_FRESHNESS_WARNING_DAYS = 90;

/**
 * The exact status code each surface answers with.
 *
 * `complianceWebhookRejected` is the one the App Store review measures, and it is
 * 401 — not 403, not 404, not 422. It is written here, and produced by this app's
 * own guard, precisely so that it is never a decision made by a framework or by a
 * generic authentication layer whose rejection code changes with an upgrade
 * (`design.md` D5).
 *
 * `installEntryRejected` is 400 and NOT 401 on purpose: a launch whose signature
 * does not verify is a malformed request, there is nothing to authenticate, and
 * answering 401 there would invite a client to retry with credentials that do not
 * exist.
 */
export const STATUS = {
	/** Successful webhook processing, all five receivers. */
	webhookAccepted: 200,
	/** Absent, invalid or unreadable webhook signature. Body empty. */
	complianceWebhookRejected: 401,
	/** Redirect to the store's permission screen, and to the admin afterwards. */
	redirect: 302,
	/** Launch or callback whose signature, state or shop domain does not hold. */
	installEntryRejected: 400,
	/** Embedded screen served. */
	embeddedScreenServed: 200,
	/** Embedded screen requested without a valid session token for that store. */
	embeddedScreenRejected: 401,
	/** A path this app does not serve. */
	notFound: 404,
} as const;
