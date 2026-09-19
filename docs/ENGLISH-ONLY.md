# Why this repository is written in English

Factuarea writes user-facing text in Spanish. Its application ships every string
through a translation function with parity across three locales, and a gate in its
continuous integration fails on a user-facing string missing from any of them.

**This repository is a declared exception.** Everything here is in English: the app
name, every label of the embedded screen, every error message, the catalog listing
copy, this documentation and the code comments.

The exception is written down rather than assumed, and it is bounded rather than
general. Both of those are the point of this document.

## The reason

It is mechanical, not editorial, and it has three parts.

**The App Store review is conducted in English.** A reviewer reads the listing,
the app and the support material, and answers findings by email. A submission in
Spanish is not a rule broken and corrected in a later round; it is a submission
that starts every round with a translation problem on top of whatever the finding
was. Reviews are the part of this package's calendar that nobody here controls,
and adding avoidable rounds to them is the most expensive kind of cheap decision.

**The Protected Customer Data review reads evidence, not prose.** The dossier in
[`PROTECTED-CUSTOMER-DATA.md`](PROTECTED-CUSTOMER-DATA.md) answers seven questions
and points at the code that holds each answer. The person assessing it has to be
able to follow both halves without a translation in between.

**The merchants are not only Spanish.** A Shopify store selling from Spain sells to
wherever it ships, and the person who installs an app on it is not guaranteed to
read Spanish. The Factuarea application itself, where the invoicing is configured
and where the merchant spends actual time, is Spanish and stays Spanish; this app
is a five-minute setup surface in front of it. Optimising those five minutes for
one language while the review, the listing and the marketplace are all in another
would be optimising the wrong thing.

A bilingual app was considered and rejected. Every label would be twice as long and
worse in both languages, on a screen whose entire job is to say three states
clearly.

## The scope

The exception covers **sibling package repositories only** — packages published
into a third-party marketplace whose review and audience are in English:

| Repository | Package |
| --- | --- |
| `factuarea-shopify-app` (this one) | The public Shopify app. |
| `factuarea-woocommerce` | The WordPress plugin, published to the WordPress plugin directory. |
| `factuarea-n8n-nodes` | The n8n trigger node, published to npm. |

It covers **nothing else**. In particular:

- The Factuarea monorepo keeps Spanish, with parity across its three locales and
  the gates that enforce it. This exception is not a precedent for a single English
  string in the backend or in the web application.
- The Factuarea documentation portal keeps its three-language editions.
- Nothing in this repository may be copied into the monorepo on the grounds that
  "the Shopify app does it this way".

If you are here because you want to write an English string in the monorepo, this
document is the reason you may not. And the reverse holds with the same force.

**Re-checked when the permission set widened to seven**
([`RE-AUTHORISATION.md`](RE-AUTHORISATION.md)), because that work is the first
in this package's history to edit files of the monorepo at all, and an exception
that quietly grows is exactly what this document exists to prevent. What was
measured:

- **The exception did not move.** It still covers the three sibling package
  repositories in the table above and nothing else.
- **Every string the widening introduced is in this repository** — the
  permission block of the embedded screen, the re-authorisation action and its
  note, the sentence of each missing permission, and this documentation — and all
  of it is swept by the gate below.
- **The files it edits in the monorepo stay in Spanish**, which is the monorepo's
  own rule and not a concession to this one. They are permission constants, the
  local Shopify double, the tests that assert the set and a few class docblocks
  that described a read-only set; every comment and message in them is Spanish,
  as everything else in that repository is. Nothing under `frontend/src` was
  touched.
- **The monorepo's two translation checks stay at zero.** No string of the
  product lost its translation or its parity across the three locales, because no
  string of the product was written here.

An English string does not become acceptable in the monorepo because this package
edited a constant there. The exception is about **where a package is published
and reviewed**, not about who happens to be editing a file.

## What "user-facing" means here

Everything a person can read that this package authored:

- Every label, message and next step on the embedded settings screen, including the
  three connection states and the message shown when a linked account's plan does
  not include the integrations module.
- Every exception message in [`../src/contract/errors.ts`](../src/contract/errors.ts)
  and every configuration refusal in [`../src/config/env.ts`](../src/config/env.ts).
  These are written once and read only when something breaks, which is precisely
  when nobody is reviewing them.
- The App Store listing copy and the support material submitted with it.
- [`../README.md`](../README.md) and everything under `docs/`.
- Code comments, which are read by whoever maintains this package next.

## What stays in Spanish, and why it is not a violation

Two categories, and neither is a translation that was skipped.

**Proper nouns.** `Factuarea`, `VeriFactu`, the name of the country, the full legal
name of the Spanish tax authority and the full name of the Spanish tax identifier.
These are names of a product, of a regime, of an institution and of a document —
not words with English equivalents. An invented English rendering would name
institutions that do not exist, and the merchant reads these words on paper an
authority issued.

**Text that arrives from Factuarea.** If the app ever relays a message produced by
Factuarea, that message is a datum this package transports, not a literal this
package authored. Rewriting it would mean claiming to know what a message this app
has never seen means. Such text belongs in a variable, never in a string literal of
`src/`.

Anything else in Spanish is deficit, and it is fixed in the code rather than
recorded in the allowlist.

## The gate

[`../scripts/check-english-only.mjs`](../scripts/check-english-only.mjs), run by
`npm run check:english` and chained into `npm run verify`. It sweeps **five
targets** and fails naming the file, the line and the string:

```
node scripts/check-english-only.mjs src docs README.md shopify.app.toml .env.example
```

**Those arguments are the only definition of what is swept.** Nothing inside the
script names a directory of this repository, so a target removed from that line is
a target that stops being checked — which is why a test of the suite, *the frozen
scope names every tree and file this gate has to sweep*, goes red when one of the
five disappears from it.

It aims at the surfaces a human review of a pull request misses: the screen's
string module, where one Spanish entry ships to every merchant and appears in no
diff anybody re-reads; the exception messages; the listing copy; every document of
the repository; and the two configuration files a reader of the app meets before
any code — the manifest and the environment example, both of which are mostly
prose in comments.

Two of the five are **directories** and three are **named files**, and the gate
treats them differently on purpose:

- A file the **walk of a directory** finds is filtered by extension, so a document
  added to `docs/` tomorrow is swept without anybody remembering to add it, and a
  binary dropped in there is not opened as if it were prose.
- A file **named on the command line** is inspected whatever its extension, as
  plain text. That asymmetry is the fix for a measured hole: `.env.example` has an
  extension that appears in no extension table, so naming it under the old rule
  collected nothing at all and the gate reported "no Spanish found" over a file it
  had never opened — "I cannot see it" reported as "it is clean", which is the one
  failure this whole repository refuses to have.

Four decisions inside it are worth knowing before touching it:

- **It is a Spanish detector, not a "not English" classifier.** Two signals, and one
  match of either is evidence: the characters that only Spanish writes here, and an
  enumerated vocabulary of words English does not contain. Words that are also
  English are deliberately absent from that vocabulary — a noisy gate is a bypassed
  gate.
- **Typography is not a signal.** The em dash, the ellipsis character and the angle
  quotation marks are ordinary English typography and this repository's source
  already uses them. A gate that reported them would go red on correct English on
  its first run and be switched off the same afternoon.
- **`test/` and `scripts/` are not swept**, and both absences are deliberate. The
  gate's own self-check fixtures are Spanish by design, and sweeping them would
  make a correct repository red; the gates themselves enumerate the vocabulary
  they hunt for, so sweeping them would do the same.
- **A path it cannot read is an error, exit code 2 — never a pass.** A path that does
  not exist yet is skipped with a warning, so the gate stays runnable while the
  repository is still being written; a path that exists and cannot be read stops the
  run. "I cannot see it" must never be reported as "it is clean".

Its allowlist, [`../scripts/english-only-allowlist.json`](../scripts/english-only-allowlist.json),
is keyed **by the reason**, so an entry with no reason does not compile. It holds
proper nouns and Spanish tax vocabulary and nothing else. Moving real debt into it
is precisely what the gate exists to prevent: it would go on catching new arrivals
while quietly certifying the Spanish already shipping — which is worse than having
no gate, because a green run would then mean something it does not mean.

It checks **itself**, and the self-check grew with the scope. Under
[`../test/fixtures/english-only/`](../test/fixtures/english-only/) there is a
**Spanish and English pair for every kind of file the gate now reads** —
`spanish.ts` / `english.ts` for source, `spanish.md` / `english.md` for
documentation, `spanish.toml` / `english.toml` for the manifest and
`spanish.env.example` / `english.env.example` for the environment example — plus
`nested/security/grantCoverage.ts`, which exists to measure that the walk of a
directory reaches two levels deep rather than only the files at its root. The
tests point the gate at each pair and assert that it fails on the Spanish one and
passes on the English one. A gate never pointed at a known violation can be
looking somewhere else entirely and reporting green from there — and a gate
pointed at only one kind of file is a gate that has never been shown to read the
others.

The allowlist did **not** grow with the widening. No permission identifier and no
sentence of the screen went into it: they are English, and an entry there would
excuse a file instead of describing a proper noun.

## Copying the gate to the other sibling repositories

The script is written to be copied **as it stands**. It is plain Node with no
dependencies, and nothing in it is specific to Shopify.

State of play, measured on 2026-09-03: `factuarea-n8n-nodes` runs the same Node
script, over its own scope; `factuarea-woocommerce` runs an equivalent gate written
in PHP, because that repository has no Node runtime in its verification path.

To adopt it in a sibling package repository that does not have it yet:

1. Copy `scripts/check-english-only.mjs` **unchanged**, together with its allowlist
   file. The script resolves the allowlist next to itself rather than from the
   working directory, so the pair keeps working from anywhere.
2. Change **the file scope only** — the paths it sweeps, passed on the command line.
   Here they are `src docs README.md shopify.app.toml .env.example`, in
   `package.json`. In a package with another layout they are that package's
   source, its documentation and the configuration files a reader meets first.
   Name the individual files as well as the directories: a named file is read
   whatever its extension, and the configuration file whose extension nothing
   recognises is exactly the one that would otherwise be reported clean without
   being opened.
3. Copy the two self-check fixtures and the test that points the gate at them. A
   gate carried over without its self-check is a gate nobody has ever seen fail.
4. Wire it into that repository's verification command, so it runs with the other
   gates rather than on request. A gate that has to be remembered is not a gate.
5. Start the allowlist **empty**. The proper nouns of one package are not those of
   another, and inheriting a list is how an entry ends up excusing something nobody
   ever looked at.

Do not fork the detection logic per repository. The point of one shared script is
that the packages agree on what counts as a Spanish user-facing string; divergent
copies disagree quietly, and the disagreement surfaces as a package that shipped in
the wrong language.
