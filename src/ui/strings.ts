/**
 * Every word the embedded settings screen shows a merchant, in one place.
 *
 *
 * ## Why the strings are a module and not literals in the markup
 *
 * Three reasons, and the first two are gates rather than taste:
 *
 *  1. THE LANGUAGE GATE HAS SOMETHING TO READ. `scripts/check-english-only.mjs`
 *     sweeps `src/` for Spanish, and it can only report what it can see. A
 *     sentence assembled from fragments across a template is a sentence no gate
 *     reads as a sentence; a value in this file is one line with one meaning.
 *  2. THE SCREEN TEST CAN BE EXHAUSTIVE. `test/embedded.test.ts` renders the page
 *     and asserts that every visible piece of text is either one of the values
 *     below or a value that came from the store itself (its name, its domain).
 *     That assertion is only possible while this module is the whole vocabulary.
 *  3. A MERCHANT-FACING SENTENCE IS A DECISION. The three connection states and
 *     the plan case are the difference between a merchant who understands why
 *     nothing is being invoiced and a support ticket. Keeping them together means
 *     they are read together, and a new one cannot be written without seeing what
 *     the neighbouring ones already promise.
 *
 *
 * ## The rule every state message obeys
 *
 * NO MESSAGE CLAIMS THAT INVOICING IS RUNNING UNLESS IT IS. Two of the four
 * states below — not linked, and link started but unconfirmed — say plainly that
 * nothing is being invoiced, and the fourth says that the account is linked but
 * its plan cannot run the connector yet. The alternative, a screen that turns
 * green when the merchant presses a button, is the cheap lie that produces the
 * expensive support ticket: the merchant reads "connected", nothing is invoiced,
 * and there is no way for them to work out why (`design.md` D2).
 *
 * Every state also carries its NEXT STEP. A status with no next step tells a
 * merchant that something is wrong and leaves them to guess the remedy, which is
 * the same as not telling them.
 *
 *
 * ## Interpolation, deliberately absent
 *
 * No value here has a placeholder in it. Anything that varies — the store name,
 * the permanent domain — is painted as its own element next to a label from this
 * file, never spliced into the middle of a sentence. Two things come from that:
 * the language gate reads whole sentences instead of halves, and the screen test
 * can compare rendered text against these values by equality rather than by a
 * pattern that would also match text nobody wrote.
 *
 * The whole file is in English, which is the declared and bounded exception to
 * the monorepo's language rule; the exception and its scope are written in
 * `docs/ENGLISH-ONLY.md`.
 */

/** The four connection states the screen can be in, as the rest of the app names them. */
export type LinkState = 'not_linked' | 'link_pending' | 'linked' | 'linked_without_module';

/** Status line, explanation and next step of one connection state. */
export interface LinkStateStrings {
	/** Short line naming the state. The heading of the connection block. */
	readonly status: string;
	/** What that state means for this store, including whether anything is being invoiced. */
	readonly explanation: string;
	/** The one thing the merchant can do next, named concretely. */
	readonly nextStep: string;
}

/** Everything the screen can say, and nothing it cannot. */
export const SCREEN_STRINGS = {
	/** Browser tab title. */
	documentTitle: 'Factuarea for Shopify',

	/** Name of this app, as its own heading. */
	appName: 'Factuarea',

	/** Label of the block showing which store the screen is serving. */
	storeLabel: 'Store',

	/** Label of the block showing the connection state. */
	connectionLabel: 'Connection',

	/** The one action the screen offers. */
	linkAction: 'Link Factuarea account',

	/**
	 * Why pressing the action leaves the Shopify admin.
	 *
	 * Said before the merchant presses rather than after, because an unexpected
	 * page replacing the admin reads as a defect and an announced one reads as a
	 * step.
	 */
	linkActionNote:
		'This opens in a new page outside the Shopify admin. Shopify does not allow an authorisation to run inside the admin frame, and signing in to Factuarea cannot happen inside it either.',

	/**
	 * How a merchant finds out how the link ended.
	 *
	 * The honest instruction for a limitation this package cannot close on its own:
	 * Factuarea's authorisation callback always returns to Factuarea's own
	 * interface and has no way to send the merchant back to the Shopify admin, so
	 * the confirmation is read when this screen next loads
	 * (`docs/LIMITATIONS.md`, section 1).
	 */
	returnNote:
		'When you have finished in Factuarea, come back to the Shopify admin and open this app again. The connection is read each time this screen loads.',

	/**
	 * The commercial boundary, said on the screen and not only in the listing.
	 *
	 * This app charges nothing through Shopify and gates nothing behind a payment
	 * inside Shopify. Saying so where the merchant is standing is what stops them
	 * waiting for a Shopify charge that will never arrive.
	 */
	noChargeNote:
		'This app never charges you and never asks you to upgrade anything inside Shopify. Factuarea is the paid service and it is contracted on its own site.',

	/** Status, explanation and next step of each connection state. */
	states: {
		not_linked: {
			status: 'Store authorised, account not linked',
			explanation:
				'This store has authorised the app. No Factuarea account is connected to it yet, so none of your orders is being invoiced.',
			nextStep: 'Next step: link a Factuarea account.',
		},
		link_pending: {
			status: 'Account link started, not yet confirmed',
			explanation:
				'The account link was started and Factuarea has not confirmed it yet. Nothing is being invoiced until it does. This screen does not turn green on the press, because that would tell you the work is done when it is not.',
			nextStep: 'Next step: finish the link in Factuarea, then open this app again.',
		},
		linked: {
			status: 'Store authorised, account linked',
			explanation:
				'A Factuarea account is connected to this store. Everything about how your orders become invoices is a Factuarea setting and lives in Factuarea; this app has no settings of its own.',
			nextStep: 'Next step: review the invoicing settings of that account in Factuarea.',
		},
		linked_without_module: {
			status: 'Account linked, plan without the integrations module',
			explanation:
				'A Factuarea account is connected to this store, and its plan does not include the integrations module. The link is correct; the plan is what cannot run the connector yet, so no order is being invoiced.',
			nextStep:
				'Next step: on the Factuarea site, move that account to a plan that includes the integrations module. Nothing is paid or upgraded inside Shopify.',
		},
	},

	/** Things that went wrong somewhere else and that the screen refuses to hide. */
	notices: {
		/**
		 * Shopify did not answer the one query this app makes.
		 *
		 * The screen is still served, with the permanent domain in place of the
		 * store name: the store name is decoration, and refusing to render the
		 * connection state because a decorative field is missing would turn a
		 * transient upstream failure into an app that looks broken.
		 */
		storeNameUnavailable:
			'Shopify did not answer when this screen asked for the store name, so the permanent domain is shown instead. Nothing else on this screen is affected. Reload to try again.',

		/**
		 * Factuarea did not answer when asked whether an account is linked.
		 *
		 * The connection state shown underneath falls back to "not linked", which is
		 * the direction that cannot mislead: it never claims invoicing is running.
		 * The notice exists so that "not linked" is not read as an answer when it is
		 * an absence of one.
		 */
		linkStateUnavailable:
			'Factuarea did not answer when this screen asked whether an account is linked, so the connection shown below may be out of date. Reload to try again.',

		/**
		 * The pinned Shopify API version is within its warning margin.
		 *
		 * Merchant-facing on purpose and phrased so that it asks nothing of the
		 * merchant: the work is ours, the notice only explains why an operator may
		 * be deploying the app soon.
		 */
		apiVersionExpiringSoon:
			'This app is being updated for a newer version of the Shopify API. No action is needed from you.',
	},
} as const;

/**
 * Every string above, flattened.
 *
 * The screen test asserts that no visible text on the rendered page is missing
 * from this list. It is DERIVED from the object rather than written out a second
 * time: a hand-written copy would go stale the first time somebody adds a state,
 * and it would go stale in the direction that makes the test pass.
 *
 * @returns Each distinct value of {@link SCREEN_STRINGS}, in no particular order.
 */
export function allScreenStrings(): readonly string[] {
	return [...collectStrings(SCREEN_STRINGS)];
}

/** Walks a frozen tree of strings and yields the leaves. */
function collectStrings(node: unknown): Set<string> {
	const found = new Set<string>();

	if (typeof node === 'string') {
		found.add(node);

		return found;
	}

	if (node !== null && typeof node === 'object') {
		for (const value of Object.values(node)) {
			for (const leaf of collectStrings(value)) {
				found.add(leaf);
			}
		}
	}

	return found;
}
