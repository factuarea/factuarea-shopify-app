/**
 * Self-check fixture: the file the buyer personal data gate must NOT report.
 *
 * It names every forbidden field a dozen times — in a line comment, in a block
 * comment, in a docblock and in a constant that is never persisted — and every
 * one of them has to go through green. This is the half of the gate that is easy
 * to get wrong: the naive scanner greps the file for `email` and turns
 * `src/sessions/sessionStore.ts`, `src/contract/types.ts`, this repository's
 * dossier and the very sentence the app answers a data request with all red, at
 * which point the gate gets bypassed and stops protecting anything. Measured
 * before this gate was written: all twenty-three occurrences of the vocabulary
 * under `src/` were inside comments, and every one of them said the app does not
 * store the thing it named.
 *
 * The order of the lines below is deliberate. The apostrophe in `buyer's` comes
 * BEFORE the comment that lists the forbidden fields, so a scanner that mistook
 * it for the start of a string literal would desynchronise and swallow the list
 * into a span it inspects. Getting zero findings from this file is therefore
 * evidence that comments are lexed as comments, and not merely evidence that
 * nothing matched.
 */

// A buyer's email, phone, first_name, last_name and tax_id are the fields this
// app refuses to store, which is why they are written out here.

/*
 * The same list in a block comment, with the rest of the vocabulary: customerName,
 * address1, address2, zip, postalCode, city, province, country, billingAddress,
 * shippingAddress, default_address, taxId, vatNumber, nif, dni, customerId,
 * customer_id, customer, buyer.
 */

/** The four fields the real app keeps, copied so this fixture stands alone. */
interface StoredSession {
	readonly shopDomain: string;
	readonly encryptedAccessToken: string;
	readonly installedAt: string;
	readonly lastAccessedAt: string;
}

/**
 * The sentence `customers/data_request` answers with, held as a string so that
 * the gate is proven to let it through and not merely to ignore this file.
 *
 * It names three buyer fields and is never handed to a durable write, which is
 * the whole point: the sweep looks at what goes INTO a write, not at every
 * string in the file. A gate that flagged this constant would flag the honest
 * answer for containing the words it is honest about.
 */
const DATA_REQUEST_ANSWER = 'This application stores no buyer email, phone or address.';

/** Stand-in for the session store. Never wired to anything, never shipped. */
function put(record: StoredSession): void {
	void record;
}

/** The write the real app makes: four fields, and not a fifth. */
export function rememberTheStore(session: StoredSession): void {
	put({
		shopDomain: session.shopDomain,
		encryptedAccessToken: session.encryptedAccessToken,
		installedAt: session.installedAt,
		lastAccessedAt: session.lastAccessedAt,
	});

	// The activity log carries the store, never a person: a shop domain is the
	// merchant's own address and is what an incident is investigated by.
	console.info('store installed', { shopDomain: session.shopDomain });
}

export function dataRequestAnswer(): string {
	return DATA_REQUEST_ANSWER;
}
