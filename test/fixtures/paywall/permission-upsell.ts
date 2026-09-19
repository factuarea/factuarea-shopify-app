/**
 * Self-check fixture: the permission block the no-paywall gate MUST report.
 *
 * The surface this app grew when it started asking for write permissions is a
 * permission block on the embedded screen: a list of what this store has NOT
 * granted and, next to each entry, what stops happening while it is missing. That
 * block is the most fertile ground in the repository for a paywall, because every
 * line of it already says "something you want is not happening" and the shortest
 * way to finish that sentence is "and here is what it costs".
 *
 * It must never be finished that way. A missing permission is a missing CONSENT,
 * and consent is free: the merchant authorises the store again and accepts what
 * Shopify shows them. Presenting it as a purchase would be a paywall inside
 * Shopify on a listing that says the app is free, which is the misrepresentation
 * the gate exists to make impossible to ship one commit at a time.
 *
 * Each finding below is a different mechanism, so a gate that has quietly lost one
 * of its groups fails this file with the wrong count instead of passing it:
 *
 *   1. the sentence that sells the permission as a plan upgrade, which is the
 *      vocabulary this gate has had since it was written;
 *   2. the link to Shopify's MANAGED PRICING page, which is the other way an app
 *      charges through Shopify and which leaves no Billing API call behind to
 *      find — measured on 2026-09-19 as a gap in the enumeration and closed then.
 *
 * Nothing here is imported by anything: it exists to be scanned.
 */

/** The block a merchant would read, written as an offer instead of as a consent. */
export const PERMISSION_STRINGS = {
	missing: {
		status: 'Some permissions are missing',
		explanation:
			'Publishing your catalogue, your stock and your shipments into this store is part of Factuarea Advanced. Upgrade your plan in the Shopify App Store to publish your stock.',
	},
} as const;

/** Where the offer sends the merchant: the page Shopify serves for managed pricing. */
const MANAGED_PRICING_URL = '/charges/factuarea/pricing_plans';

/** The gate itself: the consequence of a missing permission is answered with a price. */
export function destinationForMissingPermissions(missing: readonly string[]): string {
	return missing.length === 0 ? '' : MANAGED_PRICING_URL;
}
