/**
 * Self-check fixture: a permission added to the set with nobody writing down
 * what it is for.
 *
 * `write_orders` is requested and has no entry. This is the realistic failure and
 * not a malformed file: somebody needs one more mutation to work, adds the
 * permission the error message named, and ships. The merchant then sees an
 * install screen asking for one more thing than the last time, and the only
 * honest answer to "why?" is the one nobody wrote.
 *
 * In `src/contract/constants.ts` the compiler catches this, because the key type
 * of `SCOPE_JUSTIFICATIONS` is exactly the members of `REQUESTED_SCOPES`. It
 * catches it in the SOURCE. What ships, what `shopify.app.toml` is compared
 * against and what this gate reads is the compiled module, where no type
 * survives — which is why the fixture is `.js`, and why the gate is not a
 * duplicate of the type.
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
};
