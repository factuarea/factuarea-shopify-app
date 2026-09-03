/**
 * Self-check fixture: the file the legacy Admin API gate MUST report.
 *
 * Nothing here is part of the app. It exists so that
 * `test/checkLegacyAdminCalls.test.ts` can prove the gate knows how to go red —
 * a gate that is only ever run against a clean tree is indistinguishable from a
 * gate that looks at the wrong place.
 *
 * Two findings on purpose, on the two lines named by the test:
 *
 *   1. a hardcoded versioned REST path, the textbook form;
 *   2. the same call written the way anybody in this repository would actually
 *      write it — a template literal with the pinned version interpolated. A
 *      scanner that split templates at their holes would miss this one, which is
 *      the realistic form and therefore the one that matters.
 */

const REST_ORDERS_ENDPOINT = 'https://example-store.myshopify.com/admin/api/2024-01/orders.json';

/** Reads orders the forbidden way. Never called; never shipped. */
export async function fetchOrdersTheLegacyWay(accessToken: string): Promise<Response> {
	return fetch(REST_ORDERS_ENDPOINT, {
		headers: { 'X-Shopify-Access-Token': accessToken },
	});
}

/** The same forbidden call, with the version read from configuration. */
export async function fetchCustomerTheLegacyWay(
	shop: string,
	apiVersion: string,
	customerId: string,
	accessToken: string,
): Promise<Response> {
	return fetch(`https://${shop}/admin/api/${apiVersion}/customers/${customerId}.json`, {
		headers: { 'X-Shopify-Access-Token': accessToken },
	});
}
