/**
 * Self-check fixture: the file the legacy Admin API gate must NOT report.
 *
 * It names the forbidden shape four times — twice in comments, once in a regular
 * expression that describes it, and once as the single endpoint that IS allowed —
 * and every one of them has to go through green. This is the half of the gate
 * that is easy to get wrong: the naive scanner greps for `/admin/api/` or for
 * `.json` and turns every document explaining the prohibition red, at which
 * point the gate gets bypassed and stops protecting anything.
 *
 * The order of the lines below is deliberate. The apostrophe in `Shopify's`
 * comes BEFORE the comment that spells out a forbidden path, and a real string
 * literal comes after it — so a scanner that mistook that apostrophe for the
 * start of a string literal would swallow the forbidden path into the span and
 * report it. Getting zero findings from this file is therefore evidence that
 * comments are lexed as comments, and not merely evidence that nothing matched.
 */

// Shopify's legacy REST style is the one thing this app may never build.
// The forbidden shape, written out so nobody has to guess: /admin/api/2024-01/orders.json
// The unversioned spelling is forbidden too: /admin/orders.json

/**
 * The single endpoint this app is allowed to call, hardcoded here as a string so
 * that the gate is proven to let it through and not merely to ignore this file.
 */
const ALLOWED_ENDPOINT = 'https://example-store.myshopify.com/admin/api/2026-01/graphql.json';

/*
 * A block comment may name it as well: /admin/api/2026-01/inventory_levels.json
 * is a REST call and is exactly what the gate exists to keep out of `src/`.
 */

/**
 * A pattern that DESCRIBES the forbidden shape is not a call that uses it. The
 * real one lives in `scripts/check-legacy-admin-calls.mjs`; this copy is here so
 * that the gate is exercised against a regular expression literal, whose slashes
 * and brackets are what desynchronises a scanner that does not lex.
 */
const LOOKS_LIKE_A_REST_PATH = /\/admin\/api\/\d{4}-\d{2}\/[a-z_]+\.json/;

/** The address a merchant is sent back to after authorising: no `.json`, no finding. */
export function adminAppUrl(shop: string, handle: string): string {
	return `https://${shop}/admin/apps/${handle}`;
}

/** The allowed endpoint, composed the way the real client composes it. */
export function graphqlEndpoint(shop: string, apiVersion: string): string {
	return `https://${shop}/admin/api/${apiVersion}/graphql.json`;
}

export function describesARestPath(value: string): boolean {
	return LOOKS_LIKE_A_REST_PATH.test(value) || value === ALLOWED_ENDPOINT;
}
