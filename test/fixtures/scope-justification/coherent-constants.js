/**
 * Self-check fixture: the compiled constants exactly as the gate must accept
 * them — seven requested permissions, seven justifications, every one of them
 * carrying a reason and the deployment that exercises it.
 *
 * Written as a plain `.js` ES module and not as TypeScript, because that is the
 * shape the gate actually reads: `dist/src/contract/constants.js`, produced by
 * `npm run build`, is a module with no types left in it. A `.ts` fixture would
 * exercise a file the gate never sees, and — worse — the compiler would enforce
 * the very rule this gate exists to enforce after the types are gone, so every
 * red fixture beside this one would be impossible to write.
 *
 * The permission set is a faithful copy of `src/contract/constants.ts`, and
 * `test/checkScopeJustification.test.ts` compares the two. That comparison is the
 * only thing keeping this file from rotting into "the set as it was in 2026": an
 * eighth permission fails there, which is where somebody has to decide whether
 * this fixture should grow too.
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
		exercisedBy: 'the Factuarea backend connector',
	},
};
