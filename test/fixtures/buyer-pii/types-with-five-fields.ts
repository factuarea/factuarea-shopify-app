/**
 * Self-check fixture: the closed session record with a fifth field.
 *
 * A faithful copy of the declaration in `src/contract/types.ts` as it would look
 * after somebody added one field — which is the realistic failure, not a
 * malformed file. The list is what the Protected Customer Data dossier cites
 * under "data minimisation" and what the `customers/data_request` receiver's
 * one-sentence answer rests on, so a fifth field is a change to all three; this
 * fixture is how `test/checkNoBuyerPii.test.ts` proves the gate says so instead
 * of staying green.
 *
 * `STORE_SESSION_FIELD_COUNT` is annotated `5` here rather than `4` on purpose:
 * with `4` this file would not compile, and a fixture that does not compile is a
 * fixture that never runs. The consequence is that the gate reports it three
 * separate ways — the count, the unexpected name, and the annotation — and all
 * three are asserted, because a fifth field really does break the record in three
 * independent places.
 */

export const STORE_SESSION_FIELDS = [
	'shopDomain',
	'encryptedAccessToken',
	'installedAt',
	'lastAccessedAt',
	'customerEmail',
] as const;

/** One of the five field names above. */
export type StoreSessionField = (typeof STORE_SESSION_FIELDS)[number];

/** The annotation that would have stopped this at compile time, widened to let it through. */
export const STORE_SESSION_FIELD_COUNT: 5 = STORE_SESSION_FIELDS.length;
