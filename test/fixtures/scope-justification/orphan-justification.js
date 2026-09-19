/**
 * Self-check fixture: a permission withdrawn from the set whose justification
 * stayed behind.
 *
 * `write_orders` is no longer requested and its entry is still here. Nothing
 * breaks, nothing is asked for that should not be, and that is precisely why this
 * one needs a gate: the failure is a DOCUMENT that keeps describing an app which
 * no longer exists. A reviewer reading the table is told the app publishes
 * refunds; the install screen never asks for it; and the first person to notice
 * is the one who spent an afternoon on a refund that could not be published.
 *
 * The narrowing direction is the realistic one, too. A set only ever shrinks
 * after somebody decides a permission is not worth the install screen, and a
 * decision like that is taken in the constant, not in the prose beside it.
 */

export const REQUESTED_SCOPES = [
	'read_orders',
	'read_customers',
	'write_products',
	'write_inventory',
	'write_merchant_managed_fulfillment_orders',
	'write_third_party_fulfillment_orders',
];

export const SCOPE_JUSTIFICATIONS = {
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
		reason: 'publishing available stock into the store',
		exercisedBy: 'the Factuarea backend connector',
	},
	write_merchant_managed_fulfillment_orders: {
		reason:
			'publishing preparation and shipment with its tracking for orders the merchant serves from their own locations',
		exercisedBy: 'the Factuarea backend connector',
	},
	write_third_party_fulfillment_orders: {
		reason: 'the same, for orders assigned to the locations of an external logistics operator',
		exercisedBy: 'the Factuarea backend connector',
	},
	write_orders: {
		reason: 'publishing the refund of an accepted return',
		exercisedBy: 'the Factuarea backend connector',
	},
};
