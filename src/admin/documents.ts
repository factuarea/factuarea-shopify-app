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
 *     current answer is one query, two fields, and no buyer data of any kind.
 *  2. IT KEEPS THE MINIMISATION CLAIM HONEST. Adding a field to a query here is a
 *     visible edit in a file whose whole purpose is to be read. Adding it inside a
 *     screen handler is invisible, and the first field somebody adds that way will
 *     be a buyer's name — because that is the field a screen always wants next.
 *  3. THE APP STORE REVIEW ASKS FOR THE SCOPES TO MATCH THE USE. `REQUESTED_SCOPES`
 *     is two read permissions; the documents below are what justifies them, and a
 *     reviewer can compare the two lists in one sitting.
 *
 *
 * ## Why this app queries so little
 *
 * It reads the store's own name to put it on the settings screen and nothing else.
 * It does not read orders, customers, addresses or tax identifiers: that is the
 * backend connector's work, in a different deployment with its own dossier
 * (`design.md` D6). The four fields this app stores per shop are enumerated in
 * `STORE_SESSION_FIELDS` and none of them comes from here — the shop name is
 * rendered and discarded, never persisted.
 */

/**
 * Shape returned by {@link SHOP_SETTINGS_DOCUMENT}.
 *
 * Declared next to the document rather than in `src/contract/types.ts` on purpose:
 * a response type and the document that produces it are one thing, and separating
 * them is how a query gains a field that its type does not have.
 */
export interface ShopSettingsResult {
	readonly shop: {
		/** Store name as the merchant set it, for the screen heading. */
		readonly name: string;
		/** Permanent `<store>.myshopify.com` domain, echoed so the screen can show which store it is serving. */
		readonly myshopifyDomain: string;
	};
}

/**
 * The store's name and permanent domain — the only two fields the settings screen
 * paints, and the only two this app ever asks Shopify for.
 *
 * It doubles as the credential probe: the second reinstall path in
 * `src/oauth/installEntry.ts` runs exactly this query against a stored session
 * before serving anything, and a `CredentialRevoked` from it means the token is
 * dead and the store has to authorise again (`design.md` D10). That is why it is
 * the cheapest query that still needs a valid token — a probe that reads nothing
 * would not prove the token works, and one that read more would cost the merchant
 * data this app has no business holding.
 */
export const SHOP_SETTINGS_DOCUMENT = 'query ShopSettings { shop { name myshopifyDomain } }';

/**
 * Every document above, as one list.
 *
 * Enumerated so a reader — or a later gate — can iterate the whole set instead of
 * trusting that a search found all of them. Today it has one element, and that is
 * the point: the shorter this list stays, the shorter the Level 2 dossier is and
 * the more honest its answer to a data request.
 */
export const ADMIN_GRAPHQL_DOCUMENTS = [SHOP_SETTINGS_DOCUMENT] as const;
