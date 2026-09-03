/**
 * Fixture: this file is English on purpose, and the english-only gate MUST pass
 * it with zero findings.
 *
 * It carries, deliberately, every shape a naive gate reports by mistake:
 *
 *   - typography that English writes too — the em dash, the ellipsis character…,
 *     the angle quotation marks «like these» and the euro sign, 12.00 €. None of
 *     the four is a signal, and `src/` of this repository already writes the
 *     first two in English prose.
 *   - proper nouns that stay in Spanish because they are names: Factuarea,
 *     VeriFactu, AEAT. They are names, not words.
 *   - the country name España, which carries a letter the sweep reports and is
 *     allowed by a written reason in the allowlist next to the gate.
 *   - a link to the Spanish-language product page,
 *     https://www.factuarea.com/es/facturas, whose path segments are not prose
 *     and are removed before the vocabulary sweep runs.
 *   - the word no, which is Spanish as well as English and is therefore kept out
 *     of the enumerated vocabulary on purpose.
 *   - the tax identifier acronym NIF, which reports nothing and is deliberately
 *     absent from the allowlist for a reason written there.
 */

export const ENGLISH_LABEL = 'Could not connect to the store — open the settings and try again…';

export const ENGLISH_HELP = 'Enter the buyer tax identifier to issue an invoice. There is no charge.';

export const ENGLISH_AMOUNT = 'Totals are shown in euros: 12.00 €.';
