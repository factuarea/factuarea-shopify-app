/**
 * Self-check fixture: the file the no-paywall gate must NOT report.
 *
 * It names the forbidden vocabulary eight times — in comments, in a regular
 * expression that describes a paywall, and in the user-facing sentences that
 * exist precisely to tell the merchant that nothing is withheld — and every one
 * of them has to go through green. This is the half of the gate that is easy to
 * get wrong: the naive scanner greps for `plan`, `paid` or `upgrade` and turns
 * `src/ui/strings.ts` red, at which point the gate gets bypassed and stops
 * protecting anything.
 *
 * The apostrophe in `Shopify's` on the next comment line comes BEFORE the block
 * that spells out a paywall sentence, so getting zero findings from this file is
 * evidence that comments are lexed as comments rather than evidence that nothing
 * matched.
 */

// Shopify's billing API is the one thing this app may never call: no
// appSubscriptionCreate, no appPurchaseOneTimeCreate, no RecurringApplicationCharge.
// A licence_key is not consulted either, and there is no isPro anywhere.

/*
 * A block comment may spell the forbidden sentence out as well: "Upgrade to
 * premium to unlock this feature" is exactly what this app never says, and
 * writing it here must not turn the gate red.
 */

/**
 * The real user-facing strings, copied in shape from `src/ui/strings.ts`.
 *
 * They contain `plan`, `paid` and `upgrade` on purpose: they are the sentences
 * that PROMISE the app is free, and a vocabulary loose enough to match them would
 * make the promise impossible to write down.
 */
export const SCREEN_STRINGS = {
	noCharge:
		'This app never charges you and never asks you to upgrade anything inside Shopify. Factuarea is the paid service and it is contracted on its own site.',
	planWithoutModule:
		'A Factuarea account is connected to this store, and its plan does not include the integrations module. The link is correct; the plan is what cannot run the connector yet.',
	nextStep: 'Next step: on the Factuarea site, move that account to a plan that includes the integrations module.',
} as const;

/**
 * A pattern that DESCRIBES a paywall is not a paywall. Its slashes and brackets
 * are also what desynchronises a scanner that does not lex.
 *
 * Its name avoids the vocabulary on purpose. A constant actually called
 * `LOOKS_LIKE_AN_UPSELL` IS reported, and correctly so — `upsell` is an
 * identifier a paid tier is built out of, and the gate cannot know that this one
 * only ever describes one. Naming things around a guardrail is the cost of having
 * one; suppressing the word would be the cost of not having one.
 */
const DESCRIBES_A_WITHHELD_FEATURE = /upgrade\s+to\s+(?:pro|premium)/i;

export function readsLikeAnUpsell(value: string): boolean {
	return DESCRIBES_A_WITHHELD_FEATURE.test(value);
}
