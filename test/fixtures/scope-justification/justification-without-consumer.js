/**
 * Self-check fixture: a justification that says what the permission buys and
 * never says who exercises it.
 *
 * `write_orders` carries a reason and an empty `exercisedBy`. It reads like a
 * complete entry, which is what makes it worth a gate of its own: the field is
 * there, the table renders, and the one question the App Store review asks about
 * a write permission on an app that mutates nothing — "who uses this?" — has no
 * answer. For this app the answer is never "this app": all five write
 * permissions are exercised by the Factuarea backend connector with the token
 * this app obtains, which is legitimate and is exactly the kind of thing a
 * reviewer flags when nobody writes it down.
 *
 * Blank rather than absent on purpose. An entry missing the field entirely is the
 * same finding and is covered by a hand-written case in the suite; the blank
 * string is the one a human skims past.
 */

export const REQUESTED_SCOPES = [
	'read_orders',
	'read_customers',
	'write_products',
	'write_inventory',
	'write_merchant_managed_fulfillment_orders',
	'write_third_party_fulfillment_orders',
	'write_orders',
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
		exercisedBy: '   ',
	},
};
