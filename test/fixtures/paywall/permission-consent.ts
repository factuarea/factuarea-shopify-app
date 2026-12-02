/**
 * Self-check fixture: the permission block the no-paywall gate must NOT report.
 *
 * It is the same block as `permission-upsell.ts`, written the way this app writes
 * it: a missing permission is a missing CONSENT, so what the merchant is offered
 * is to authorise the store again — free, inside their own admin, with nothing to
 * buy and nothing to move up to. Every sentence here is copied in shape from
 * `src/ui/strings.ts`, and every one of them has to go through green.
 *
 * This is the half of the gate that is easy to get wrong, and this file is where
 * the three ways to get it wrong are measured rather than assumed:
 *
 *   1. THE WORD `plan` IS LEGITIMATE HERE. The connection block tells the merchant
 *      that the Factuarea account linked to this store is on a plan without the
 *      integrations module. That sentence exists to say that nothing is being
 *      withheld by THIS app, and a vocabulary loose enough to match it would make
 *      the promise impossible to write down.
 *   2. THE WORD `free` IS LEGITIMATE HERE, and it arrived with the permission
 *      block: "authorising the store again is free" is the sentence that tells a
 *      merchant they are not about to be charged. Only `start your free trial`
 *      is a finding, and it is a finding as the whole phrase.
 *   3. `write_merchant_managed_fulfillment_orders` CONTAINS `managed`, and the
 *      permission identifiers contain `products`, `inventory` and `orders`. The
 *      managed-pricing entries of the vocabulary are anchored at both ends and
 *      spelled with the word that follows, so a permission identifier cannot
 *      collide with them. A substring sweep would report the set of permissions
 *      this app asks for as a paywall, which is the false red that gets a gate
 *      switched off.
 *
 * Nothing here is imported by anything: it exists to be scanned.
 */

/** What stops happening while one permission is missing, one sentence per permission. */
export const MISSING_PERMISSION_CONSEQUENCES = {
	read_orders: 'Your orders are not being read, so none of them can become an invoice in Factuarea.',
	write_products: 'Your catalogue and its prices are not being published into this store.',
	write_inventory: 'Your available stock is not being published into this store.',
	write_merchant_managed_fulfillment_orders:
		'For the orders you serve from your own locations, the preparation and the shipment with its tracking are not being published into the order in this store.',
	write_orders: 'The refund of a return you have accepted is not being published into the order in this store.',
} as const;

/** The permission block, and the sentences around it that name money on purpose. */
export const SCREEN_STRINGS = {
	permissionsLabel: 'Permissions',
	reauthoriseAction: 'Authorise this store again',
	reauthoriseActionNote:
		'This opens in a new page outside the Shopify admin, because Shopify does not allow an authorisation to run inside the admin frame. Pressing it changes nothing on this screen: the permissions are read again the next time this screen loads.',
	noChargeNote:
		'This app never charges you and never asks you to upgrade anything inside Shopify. Factuarea is the paid service and it is contracted on its own site.',
	permissions: {
		granted: {
			status: 'All permissions granted',
			explanation:
				'This store has granted every permission Factuarea asks for. There is nothing pending here, and nothing is being held back for a missing permission.',
		},
		missing: {
			status: 'Some permissions are missing',
			explanation:
				'This store has not granted every permission Factuarea asks for. Each one that is missing is listed below with what it stops, and none of those things is happening while the permission is missing. Authorising the store again is free and asks nothing of you beyond accepting the permissions Shopify shows you.',
			nextStep:
				'Next step: authorise this store again and accept the permissions Shopify asks for. This screen reads them again the next time it loads.',
		},
	},
	linkedWithoutModule: {
		status: 'Account linked, plan without the integrations module',
		explanation:
			'A Factuarea account is connected to this store, and its plan does not include the integrations module. The link is correct; the plan is what cannot run the connector yet, so no order is being invoiced.',
		nextStep:
			'Next step: on the Factuarea site, move that account to a plan that includes the integrations module. Nothing is paid or upgraded inside Shopify.',
	},
} as const;

/** The action a missing permission leads to, which is an authorisation and never a purchase. */
export function reauthorisationIsOffered(missing: readonly string[]): boolean {
	return missing.length > 0;
}
