/**
 * Self-check fixture: the closed session record with the GRANTED SCOPES kept as a
 * fifth field.
 *
 * This is not a variation on `types-with-five-fields.ts` for the sake of having
 * two: it is the specific fifth field this change makes tempting, and it is the
 * one the write-scopes change's `design.md` forbids by name in D12. The moment
 * the app stopped asking for two
 * read permissions and started asking for seven — five of them writes — the
 * obvious thought became "keep what the store granted, so the settings screen can
 * render the permission block without asking". D12 answers it: the grant is READ
 * inside the one Admin query the app already makes per launch and per screen
 * load, and then DISCARDED. Persisting it would save zero round trips, because
 * the query happens either way.
 *
 * What it would cost is exactly what this fixture proves the gate still charges:
 * a fifth name in a list the compiler declares closed, a different answer to a
 * `customers/data_request` notice, one more section for the Level 2 dossier to
 * defend, and one more thing a `customers/redact` notice has to erase.
 *
 * `grantedScopes` holds no buyer data, and that is the point rather than an
 * objection. The gate does not check the closed record for buyer FIELDS — it
 * checks that the record is still the four-field one the dossier describes, and
 * a fifth field breaks that description whatever it holds. A gate that only went
 * red on a field whose NAME looked personal would let the dossier drift on
 * everything else.
 *
 * `STORE_SESSION_FIELD_COUNT` is annotated `5` here rather than `4` for the same
 * reason its sibling does it: with `4` this file would not compile, and a fixture
 * that does not compile is a fixture that never runs. The consequence is that
 * the gate reports it three separate ways — the count, the unexpected name, and
 * the annotation that was supposed to stop it — and `test/checkNoBuyerPii.test.ts`
 * asserts all three.
 */

export const STORE_SESSION_FIELDS = [
	'shopDomain',
	'encryptedAccessToken',
	'installedAt',
	'lastAccessedAt',
	'grantedScopes',
] as const;

/** One of the five field names above. */
export type StoreSessionField = (typeof STORE_SESSION_FIELDS)[number];

/** The annotation that would have stopped this at compile time, widened to let it through. */
export const STORE_SESSION_FIELD_COUNT: 5 = STORE_SESSION_FIELDS.length;
