/**
 * Self-check fixture: the file the no-paywall gate MUST report.
 *
 * It is the app this repository promises never to become — one that consults a
 * licence, splits itself into a free and a paid half, and charges the merchant
 * through Shopify's own billing. Every one of the five findings below is a
 * different half of the vocabulary, so a gate that has quietly lost one of its
 * groups fails this file with the wrong count instead of passing it.
 *
 * Nothing here is imported by anything: it exists to be scanned.
 */

/** A licence credential, which is the thing a paywall consults. */
const LICENSE_KEY = 'FCT-0000-0000-0000';

/** The GraphQL mutation that puts a merchant on a recurring charge. */
const BILLING_MUTATION = `
	mutation appSubscriptionCreate($name: String!) {
		appSubscriptionCreate(name: $name, returnUrl: "https://example.test") {
			userErrors { field message }
		}
	}
`;

/** The sentence a merchant reads when a feature is being withheld. */
const UPSELL_COPY = 'Upgrade to premium to unlock this feature.';

/** The flag a gated feature is written around. */
export function isPro(licence: string): boolean {
	return licence === LICENSE_KEY;
}

/** The gate itself: the feature exists and refuses to run. */
export function exportInvoices(licence: string): string {
	if (!isPro(licence)) {
		return UPSELL_COPY;
	}
	return BILLING_MUTATION;
}
