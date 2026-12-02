/**
 * Every GraphQL document this app sends to the Shopify Admin API, as constants.
 *
 *
 * ## A NEW DOCUMENT IS ADDED HERE. Never inline in a caller
 *
 * This is a rule, not a preference, and it has three separate reasons — any one of
 * which would be enough:
 *
 *  1. IT IS THE ONLY WAY TO SEE WHAT THIS APP READS. The Protected Customer Data
 *     (Level 2) dossier has to answer "what data does the app access, and why"
 *     with something checkable. When every document is in one file, the answer is
 *     read off the file; when documents live inline at their call sites, the
 *     answer becomes a search whose completeness nobody can demonstrate. The
 *     current answer is one query, three fields, and no buyer data of any kind:
 *     the store's own name, the store's permanent domain, and the identifiers of
 *     the permissions this installation was granted. A store is not a natural
 *     person and a permission identifier is configuration, so none of the three
 *     is personal data of a buyer — which is the sentence the dossier quotes, and
 *     `test/documents.test.ts` is what keeps it true.
 *  2. IT KEEPS THE MINIMISATION CLAIM HONEST. Adding a field to a query here is a
 *     visible edit in a file whose whole purpose is to be read. Adding it inside a
 *     screen handler is invisible, and the first field somebody adds that way will
 *     be a buyer's name — because that is the field a screen always wants next.
 *  3. THE APP STORE REVIEW ASKS FOR THE SCOPES TO MATCH THE USE. `REQUESTED_SCOPES`
 *     is seven permissions — two to read and five to write — and this file is
 *     where a reviewer sees what THIS deployment does with them: it reads three
 *     fields and writes nothing. The five write permissions are exercised by the
 *     Factuarea backend with the token this app obtains, which is the answer
 *     `docs/SUBMISSION.md` scripts and `SCOPE_JUSTIFICATIONS` names consumer by
 *     consumer. The comparison a reviewer can make in one sitting is still the
 *     same one: that list against this file.
 *
 *
 * ## Why this app queries so little
 *
 * It reads the store's own name to put it on the settings screen, the permanent
 * domain to echo which store is being served, and the granted permissions to know
 * whether it may serve that screen at all — and nothing else. It does not read
 * orders, customers, addresses or tax identifiers: that is the backend
 * connector's work, in a different deployment with its own dossier
 * (`design.md` D6). The four fields this app stores per shop are enumerated in
 * `STORE_SESSION_FIELDS` and none of them comes from here — the shop name is
 * rendered and discarded, and the granted set is compared and discarded, never
 * persisted (`design.md` D12).
 */

/**
 * Shape returned by {@link SHOP_AND_GRANT_DOCUMENT}.
 *
 * Declared next to the document rather than in `src/contract/types.ts` on purpose:
 * a response type and the document that produces it are one thing, and separating
 * them is how a query gains a field that its type does not have.
 */
export interface ShopAndGrantResult {
	readonly shop: {
		/** Store name as the merchant set it, for the screen heading. */
		readonly name: string;
		/** Permanent `<store>.myshopify.com` domain, echoed so the screen can show which store it is serving. */
		readonly myshopifyDomain: string;
	};
	/**
	 * The permissions this installation currently holds, as Shopify reports them.
	 *
	 * A LIST OF IDENTIFIERS AND NOTHING ELSE. `AccessScope` also exposes a
	 * `description`, which is prose meant for a human; it is not asked for,
	 * because the only question this app puts to the answer is whether every name
	 * in `REQUESTED_SCOPES` is present (`src/security/grantCoverage.ts`), and a
	 * containment check reads names. Keeping the shape this narrow is also what
	 * lets the dossier say the query returns three fields and mean it.
	 */
	readonly currentAppInstallation: {
		readonly accessScopes: readonly { readonly handle: string }[];
	};
}

/**
 * The store's name, its permanent domain and the permissions it granted — the
 * three fields the settings screen and the install probe need, in ONE query.
 *
 * It doubles as the credential probe: the second reinstall path in
 * `src/oauth/installEntry.ts` runs exactly this query against a stored session
 * before serving anything, and a `CredentialRevoked` from it means the token is
 * dead and the store has to authorise again (`design.md` D10). That is why it is
 * the cheapest query that still needs a valid token — a probe that reads nothing
 * would not prove the token works, and one that read more would cost the merchant
 * data this app has no business holding.
 *
 * WHY THE GRANT TRAVELS IN THIS DOCUMENT instead of one of its own (`design.md`
 * D3). A live token is no longer proof that the app may serve its screen: a store
 * installed before the write permissions were requested passes the probe with a
 * read-only grant forever, and the outbound lane it believes is running would
 * stay silent. So the probe has to ask what was granted — and asking it HERE
 * costs nothing, because the screen and the probe were already paying for this
 * round trip. A second document would be a second round trip on every screen
 * load, inside a merchant's admin, to learn something the first answer could have
 * carried.
 *
 * `currentAppInstallation { accessScopes { handle } }` was measured against the
 * Admin API version this app pinned when the field was added (`2026-01`) on
 * 2026-09-19: the field exists, returns `[AccessScope!]!`, and this exact query is
 * the published example. It was measured again against the version pinned today
 * (`DEFAULT_ADMIN_API_VERSION`, `2026-07`) on 2026-12-02: the query and
 * `AppInstallation.accessScopes` (`[AccessScope!]!`) are both still listed and
 * neither carries a deprecation
 * (https://shopify.dev/docs/api/admin-graphql/2026-07/queries/currentAppInstallation).
 * It reads nothing about any buyer, so the answer this app owes a data request
 * does not change by a letter.
 */
export const SHOP_AND_GRANT_DOCUMENT =
	'query ShopAndGrant { shop { name myshopifyDomain } currentAppInstallation { accessScopes { handle } } }';

/**
 * Every document above, as one list.
 *
 * Enumerated so a reader — or a later gate — can iterate the whole set instead of
 * trusting that a search found all of them. It still has ONE element after the
 * write-permission extension, and that is the point twice over: it is the
 * strongest claim the Level 2 dossier can make about what this app sends — the
 * whole set fits in a sentence a reviewer can verify — and a second document
 * would be a second round trip per screen load. The grant was added as a field of
 * the document that already existed precisely so this number would not move.
 */
export const ADMIN_GRAPHQL_DOCUMENTS = [SHOP_AND_GRANT_DOCUMENT] as const;
