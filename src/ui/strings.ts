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
 * THE SAME RULE, EXTENDED TO THE PERMISSION MESSAGES: NO MESSAGE CLAIMS THAT
 * ANYTHING IS BEING PUBLISHED INTO THE STORE WHILE THE PERMISSION THAT WOULD
 * ALLOW IT IS NOT GRANTED. Every sentence in
 * {@link MISSING_PERMISSION_CONSEQUENCES} says what is NOT happening, one per
 * permission, in the merchant's own terms and never by naming a mutation or a
 * permission identifier; the screen shows the sentence of EVERY permission that
 * is missing rather than the first one, because a merchant who fixes one and
 * discovers a second has been told half the truth twice (`design.md` D10).
 *
 * Two corollaries that are easy to lose:
 *
 *   - WHEN NOTHING IS MISSING, THE SCREEN SAYS SO. Silence would leave the
 *     merchant unable to tell "there is nothing to do" from "nobody looked".
 *   - WHEN THE STATE COULD NOT BE READ, THE SCREEN SAYS THAT INSTEAD. The notice
 *     below exists so that a failed question is never painted as an answer, in
 *     either direction: an unknown grant is not "all granted" and it is not
 *     "something is missing" either.
 *
 * Pressing the re-authorisation action does not change any of it. The action
 * leaves the admin, the permissions are read again on the next load of this
 * screen, and its note says so before the press rather than after — the same
 * courtesy the account-link note already pays, for the same reason (`design.md`
 * D11).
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

import type { REQUESTED_SCOPES } from '../contract/constants.js';

/** The four connection states the screen can be in, as the rest of the app names them. */
export type LinkState = 'not_linked' | 'link_pending' | 'linked' | 'linked_without_module';

/**
 * One of the permissions this app asks the merchant for.
 *
 * Taken from the frozen contract rather than re-listed, which is what makes the
 * table below fail to COMPILE when a permission is added to the set without a
 * sentence explaining what its absence costs the merchant. A type-only import:
 * this module stays free of runtime imports, so nothing it is loaded by can be
 * made to execute anything by loading it.
 */
type RequestedPermission = (typeof REQUESTED_SCOPES)[number];

/** Status line, explanation and next step of one connection state. */
export interface LinkStateStrings {
	/** Short line naming the state. The heading of the connection block. */
	readonly status: string;
	/** What that state means for this store, including whether anything is being invoiced. */
	readonly explanation: string;
	/** The one thing the merchant can do next, named concretely. */
	readonly nextStep: string;
}

/**
 * What stops happening for the merchant while one permission is missing, one
 * sentence per permission.
 *
 * THE SENTENCES ARE IN THE MERCHANT'S TERMS AND NOT IN OURS. None of them names
 * a GraphQL mutation, a permission identifier or an API: a merchant reading
 * `write_third_party_fulfillment_orders` learns the name of something they
 * cannot act on, while a merchant reading that shipments served by their
 * external operator are not reaching their orders knows both what is broken and
 * whether it matters to them. The screen may show the identifier next to the
 * sentence for an operator's benefit, but never as the whole explanation.
 *
 * THE TWO FULFILMENT PERMISSIONS HAVE DIFFERENT SENTENCES ON PURPOSE (`design.md`
 * D10). One covers the orders a merchant serves from their own locations and the
 * other the orders an external logistics operator serves from theirs. A single
 * shared sentence would be cheaper to write and would tell each of those two
 * merchants about a problem only the other one has, which is how a screen that
 * is technically accurate ends up being useless.
 *
 * EVERY SENTENCE IS IN THE NEGATIVE, and that is the rule of the module docblock
 * applied here: while the permission is missing, the thing it would enable is
 * NOT happening, and no wording here may suggest otherwise.
 *
 * The table is TOTAL over the declared set — `satisfies` is what enforces that,
 * so a permission added to `REQUESTED_SCOPES` without a sentence here stops the
 * build rather than reaching a merchant as a blank line under "something is
 * missing". It is also exact: a sentence for a permission this app no longer
 * requests fails to compile too.
 */
const MISSING_PERMISSION_CONSEQUENCES = {
	read_orders:
		'Your orders are not being read, so none of them can become an invoice in Factuarea.',
	read_customers:
		'The billing details of your buyers are not being read, so an invoice cannot carry the name, the address and the tax identifier it has to show.',
	write_products: 'Your catalogue and its prices are not being published into this store.',
	write_inventory:
		'Your available stock is not being published into this store, and the locations of this store cannot be listed to match each of your warehouses to one.',
	write_merchant_managed_fulfillment_orders:
		'For the orders you serve from your own locations, the preparation and the shipment with its tracking are not being published into the order in this store.',
	write_third_party_fulfillment_orders:
		'For the orders your external logistics operator serves from their locations, the preparation and the shipment with its tracking are not being published into the order in this store.',
	write_orders:
		'The refund of a return you have accepted is not being published into the order in this store.',
} as const satisfies Readonly<Record<RequestedPermission, string>>;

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

	/** Label of the block showing which permissions this store has granted. */
	permissionsLabel: 'Permissions',

	/** The account-link action the screen offers. */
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
	 * The action offered when this store has not granted every permission.
	 *
	 * It says what it does — the store is authorised again — rather than naming
	 * the permissions, which are listed above it on the screen. It offers nothing
	 * to buy and nothing to move up to: a missing permission is a missing consent,
	 * and consent is free.
	 */
	reauthoriseAction: 'Authorise this store again',

	/**
	 * Why pressing the re-authorisation leaves the admin, and what the press does
	 * NOT do.
	 *
	 * Said before the merchant presses, like the account-link note above, and for
	 * the same measured reason: an unannounced page replacing the admin reads as a
	 * defect. The second half is the one that saves the support ticket — the press
	 * starts an authorisation and proves nothing by itself, so this screen goes on
	 * showing the permissions as they were until it reads them again.
	 */
	reauthoriseActionNote:
		'This opens in a new page outside the Shopify admin, because Shopify does not allow an authorisation to run inside the admin frame. Pressing it changes nothing on this screen: the permissions are read again the next time this screen loads.',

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

	/**
	 * The two things the permission block can say, and the sentence of each
	 * permission that is missing.
	 *
	 * Two states rather than one, because "nothing is missing" is an ANSWER and
	 * has to be shown as one. The third possibility — the grant could not be read
	 * — is not a state of the permissions at all, so it is a notice
	 * (`notices.permissionStateUnavailable`) and the block shows no state under
	 * it.
	 */
	permissions: {
		granted: {
			status: 'All permissions granted',
			explanation:
				'This store has granted every permission Factuarea asks for. There is nothing pending here, and nothing is being held back for a missing permission.',
			nextStep:
				'Next step: none on this screen. Everything about how your orders become invoices is a Factuarea setting and lives in Factuarea.',
		},
		missing: {
			status: 'Some permissions are missing',
			explanation:
				'This store has not granted every permission Factuarea asks for. Each one that is missing is listed below with what it stops, and none of those things is happening while the permission is missing. Authorising the store again is free and asks nothing of you beyond accepting the permissions Shopify shows you.',
			nextStep:
				'Next step: authorise this store again and accept the permissions Shopify asks for. This screen reads them again the next time it loads.',
		},

		/** What each missing permission costs the merchant. See {@link MISSING_PERMISSION_CONSEQUENCES}. */
		consequences: MISSING_PERMISSION_CONSEQUENCES,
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
		 * Shopify did not answer when asked which permissions this store granted.
		 *
		 * Unlike the store name, this one has no harmless fallback in either
		 * direction: showing "all granted" would claim a consent nobody observed,
		 * and showing "something is missing" would send the merchant to authorise
		 * a store that may need nothing. So the block shows no state at all and
		 * this notice says why, which is the one answer that is true.
		 */
		permissionStateUnavailable:
			'Shopify did not answer when this screen asked which permissions this store has granted, so the permission state is not shown. It is left out rather than guessed, and nothing else on this screen is affected. Reload to try again.',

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

/**
 * The sentence for one permission that is missing, by its identifier.
 *
 * The lookup exists because the identifiers arrive from the coverage check as
 * plain strings — that is the shape of a grant read back from Shopify — while
 * the table is keyed by the declared set. Asking here, where the table lives,
 * keeps the one cast in the one module that can see whether it is sound, instead
 * of in each screen that paints a list.
 *
 * `undefined` means the caller asked about something this app does not request,
 * which cannot arise from a coverage result: the table is total over the
 * declared set and the compiler holds it that way. A caller that gets
 * `undefined` must not invent a sentence — there is nothing true to say about a
 * permission the app never asked for.
 *
 * @param permission A permission identifier, e.g. as returned in a coverage
 *   result's missing list.
 * @returns What stops happening for the merchant while that permission is
 *   missing, or `undefined` when it is not one this app requests.
 */
export function missingPermissionConsequence(permission: string): string | undefined {
	if (!Object.hasOwn(MISSING_PERMISSION_CONSEQUENCES, permission)) {
		return undefined;
	}

	return MISSING_PERMISSION_CONSEQUENCES[permission as RequestedPermission];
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
