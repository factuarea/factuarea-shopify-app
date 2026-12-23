# Factuarea for Shopify

The public Shopify app that lets a merchant hand their store to
[Factuarea](https://factuarea.com), so that Factuarea can turn the store's paid
orders into legal invoices.

**This app does not issue invoices, does not read orders and does not store a
single field of buyer personal data.** Factuarea does the invoicing, from its own
deployment and with its own store credential. What lives here is the installable
surface: the entry point that authorises the store, the embedded settings screen
inside the Shopify admin, the five webhook receivers, and the evidence that the
Protected Customer Data review asks for.

The split is deliberate and it is what makes this package small. The smaller it
is, the less there is to defend in a review, and the more honest its answer to a
buyer data request can be.

---

## What it does

1. **Authorises the store, first thing.** The launch request is signature-checked
   and answered with a redirect and with nothing else: to Shopify's permission
   screen whenever the store holds no usable credential or its grant no longer
   covers what the app asks for, and to the embedded screen when it does. Nothing
   of this app's own is served before that permission screen — no sign-in, no
   sign-up, no welcome page, no check for whether the merchant has a Factuarea
   account. A reinstall is treated as an install.
2. **Serves one embedded settings screen** inside the Shopify admin, authenticated
   by the App Bridge session token rather than by a cookie, and framed only by the
   merchant's own store and by the Shopify admin.
3. **Starts the account link.** From that screen the merchant links their Factuarea
   account. That link is a top-level navigation to Factuarea's own authorisation
   lane, and it is what produces the credential that ends up issuing invoices.
4. **Answers the five webhooks it owns**: the three mandatory compliance topics
   (`customers/data_request`, `customers/redact`, `shop/redact`), the uninstall
   notice (`app/uninstalled`) and the scope-change notice (`app/scopes_update`).
   The last two are application lifecycle topics — they say something about this
   installation, not about a buyer or an order.
5. **Tells the merchant when their store has granted less than the app asks
   for**, and offers the way to widen it. Shopify does not re-consent an
   installed store by itself, so the procedure is written down in
   [`docs/RE-AUTHORISATION.md`](docs/RE-AUTHORISATION.md).

## What it does NOT do

| | Who does it instead |
| --- | --- |
| Issue invoices, credit notes or anything fiscal | Factuarea |
| Subscribe to, receive or process ORDER webhooks (`orders/paid`, `orders/edited`, `refunds/create`, `orders/cancelled`) | The Factuarea backend connector, which registers and repairs those subscriptions itself |
| Read orders, buyers, addresses or tax identifiers | The Factuarea backend connector |
| Change anything in the store — a product, a price, the stock, a fulfilment or a refund | The Factuarea backend connector, with the token this app obtains. This app requests those permissions and exercises none of them; see [`docs/RE-AUTHORISATION.md`](docs/RE-AUTHORISATION.md) |
| Store buyer personal data of any kind | Nobody: it is never fetched, so there is nothing to store |
| Charge the merchant anything | Factuarea is the paid service, contracted on its own site. This app is free and never gates a feature behind a payment |

Everything this app keeps is four fields per store — the permanent store domain,
the encrypted access token, and the two timestamps — frozen in
[`src/contract/types.ts`](src/contract/types.ts) and closed by the compiler.

## The two authorisation legs

There is exactly **one** Shopify application, so one `client_id` / `client_secret`
pair, and **two** callback URLs registered on it:

| Leg | Who runs it | Callback | What it produces |
| --- | --- | --- | --- |
| Install | This app | `<APP_URL>/auth/callback` | The token this app uses for one presentation query — the store's name, its permanent domain, and which permissions the store has granted |
| Credential | The Factuarea backend | `<FACTUAREA_BASE_URL>/oauth/callback/shopify` | The credential that issues invoices and publishes back into the store |

Both draw on the **same** seven permissions, in the same order —
`read_orders`, `read_customers`, `write_products`, `write_inventory`,
`write_merchant_managed_fulfillment_orders`,
`write_third_party_fulfillment_orders` and `write_orders`. This app's leg asks for
all seven. The backend's leg asks for the part of that set that the merchant's
Factuarea account uses — the two reads for an account that only invoices the
store's orders, plus the write permissions of the ERP modules the account has —
and never for anything outside it. Either way the second leg asks Shopify for
nothing new, so it does not show the merchant a second consent screen: they see a
redirect, not a second decision.

**The five write permissions are exercised by the backend, never by this app.**
This app obtains the token and serves the screen; it mutates nothing in a store.
That is what makes the two legs one application rather than two products, and it
is the question the App Store review asks about a write permission. What each
permission enables, who exercises it and what a merchant has to do about the
widening is [`docs/RE-AUTHORISATION.md`](docs/RE-AUTHORISATION.md); the prepared
answer for the reviewer is in [`docs/SUBMISSION.md`](docs/SUBMISSION.md).

Why two rather than one is the decision that governs this whole repository, and
the reasoning is written where the values are, in the docblock of
[`src/contract/constants.ts`](src/contract/constants.ts). The short version: the
backend's authorisation lane sits behind a Factuarea session and a plan check, so
sending the first request of an install there would put a Factuarea sign-in page
in front of Shopify's permission screen — the exact rejection the App Store review
describes.

---

## Requirements

| | Minimum | Why |
| --- | --- | --- |
| Node.js | 22 | Declared in `package.json`; the image runs 22.24.0. The test runner, the built-in test reporter and `node:crypto` are all used from the platform, with no runtime dependency |
| A Shopify Partner account | | To create the application and obtain the credentials |
| A Shopify development store | | To run the install and the embedded screen end to end |
| A Factuarea account with the integrations module | | Only for the account-link leg. The install leg works without one |

This repository has **no runtime dependencies**. `package.json` declares two
development dependencies: TypeScript and the Node type definitions.

## Install

```bash
git clone <this repository>
cd factuarea-shopify-app
npm ci
```

`npm ci` — not `npm install` — is the reproducible install, and it is what
continuous integration runs. `package-lock.json` is tracked for that reason.

## Configure

```bash
cp .env.example .env
```

Then fill in every value that begins with `replace-me`.
[`.env.example`](.env.example) documents all eleven keys one by one, and
[`src/config/env.ts`](src/config/env.ts) validates them at startup: a missing,
malformed or still-placeholder value stops the process and **names the key**,
because an app that boots half-configured stores tokens it cannot protect and
rejects every webhook Shopify sends.

The keys, in the order the example file introduces them:

| Key | What it is |
| --- | --- |
| `APP_ENV` | `test` or `production` |
| `SHOPIFY_CREDENTIALS_ENVIRONMENT` | Which environment the credentials below belong to. Must equal `APP_ENV` |
| `SHOPIFY_CLIENT_ID` | Client id of the one Shopify application |
| `SHOPIFY_CLIENT_SECRET` | Its client secret. It signs browser requests, webhook bodies and session tokens |
| `SHOPIFY_SCOPES` | Must equal the frozen list of seven — the two read permissions plus the five write ones, in the order `REQUESTED_SCOPES` declares them. [`.env.example`](.env.example) carries the literal value |
| `SHOPIFY_ADMIN_API_VERSION` | The pinned Admin API version, `YYYY-MM` |
| `APP_URL` | Public base URL of this app |
| `PORT` | TCP port. Optional, defaults to 8080 |
| `SESSION_ENCRYPTION_KEY` | 64 lowercase hexadecimal characters. Encrypts each store's access token at rest |
| `SESSION_STORE_DIR` | Absolute path of the directory holding the encrypted sessions |
| `FACTUAREA_BASE_URL` | Base URL of the Factuarea instance accounts are linked against |

Two of those keys exist to keep test and production apart, and the check behind
them is real rather than documentary: a `production` environment pointed at a
non-production Factuarea host, or a `test` environment pointed at a production
one, refuses to start. That separation is one of the seven points the Protected
Customer Data review asks this app to demonstrate — see
[`docs/OPERATIONS.md`](docs/OPERATIONS.md).

## Build, verify, run

```bash
npm run build       # compile to dist/
npm run typecheck   # types only, no output
npm test            # the suite, from dist/test/
npm run verify      # everything above plus every gate
npm start           # run the built app
```

`npm run verify` is the single command continuous integration runs and the one to
run before proposing a change. It chains the build, the type check, the test suite
and the repository's own gates:

| Gate | What it refuses |
| --- | --- |
| [`check:legacy-calls`](scripts/check-legacy-admin-calls.mjs) | Any call built in the old Admin API path style. The review rejects a public app that makes one, and the sweep looks at the shape of the URL rather than at the word, so the file explaining the prohibition does not trip it |
| [`check:english`](scripts/check-english-only.mjs) | A human-visible string written in Spanish. See [`docs/ENGLISH-ONLY.md`](docs/ENGLISH-ONLY.md) |
| [`check:manifest`](scripts/check-app-manifest.mjs) | A divergence between `shopify.app.toml` and the frozen constants — permissions, API version, and the address of **every** declared webhook receiver rather than only the compliance ones |
| [`check:scope-justification`](scripts/check-scope-justification.mjs) | A requested permission with no written justification, and a justification left behind for a permission no longer requested. It replaced the invariant "no write permission is ever requested", which this app's widening made impossible to keep: the rule is no longer "never ask for write" but never ask for anything you cannot justify |
| [`check:dossier`](scripts/check-protected-data-dossier.mjs) | A Protected Customer Data dossier missing one of its seven sections, or a section that asserts something instead of linking the guarantee behind it |
| [`check:no-buyer-pii`](scripts/check-no-buyer-pii.mjs) | A buyer field reaching what this app persists or logs, and a fifth field added to the store session |
| [`check:no-paywall`](scripts/check-no-paywall.mjs) | A licence check, a paid tier, a plan gate or a Shopify Billing API call in the code, and a price, a billing table or a charging permission in `shopify.app.toml`. The app is free in the App Store; the commercial boundary is Factuarea, on its own site |

Every gate checks **itself** against two fixtures — one it must fail on, one it
must pass on. A gate that has never been pointed at a known violation can be
looking somewhere else entirely and reporting green from there.

The test suite makes no real network request, and `npm test` refuses to run when
it finds zero compiled test files: a suite that matches nothing exits green
without having tested anything, which is the worst kind of green.

## Run it locally against a development store

1. Create the application in the Shopify Partner Dashboard and copy its client id
   and client secret into `.env`.
2. Put a public HTTPS address in front of this process. Shopify calls the app from
   the internet — the launch, the OAuth return and the five webhooks all arrive
   from outside — so a loopback address is not reachable. Any tunnel that gives
   you a stable HTTPS host will do. `APP_ENV=test` accepts an `http://` value in
   `APP_URL` so a local run can start, but Shopify itself will only call HTTPS.
3. Register that address in the Partner Dashboard as the app URL, and register
   `<APP_URL>/auth/callback` as an allowed redirection URL. The webhook addresses
   come from the manifest.
4. `npm run build && npm start`.
5. Install the app on the development store from the Partner Dashboard. The first
   thing you should see is Shopify's permission screen. If you see anything else
   first, that is the defect the App Store review is looking for.

The merchant's side of this, step by step and with the four connection states, is
in [`docs/INSTALL.md`](docs/INSTALL.md).

---

## Repository layout

| Path | What is in it |
| --- | --- |
| `src/contract/` | The frozen contract: routes, status codes, headers, requested permissions, the pinned API version, the error codes and the store session shape |
| `src/config/` | The environment, read once and validated before anything runs |
| `src/security/` | The two signature schemes, the single-use install state, the shop domain rule and the session token verifier |
| `src/sessions/` | The encrypted store session: cipher, file store and retention |
| `src/admin/` | The Admin API: version calendar, version watch, the query documents and the one client |
| `src/webhooks/` | The raw body reader and the five receivers |
| `src/http/` | The security headers, including the framing directive computed per store |
| `src/ui/` | The embedded screen, its four connection states, its permission block and its strings |
| `scripts/` | The repository's own gates, each with its self-check fixtures |
| `docs/` | This package's documentation, listed below |
| `test/` | The suite, its fixtures and its signature vectors |

## Documentation

| Document | What it answers |
| --- | --- |
| [`docs/INSTALL.md`](docs/INSTALL.md) | What the merchant does, step by step, and what each screen state says |
| [`docs/RE-AUTHORISATION.md`](docs/RE-AUTHORISATION.md) | What happens to a store that was already installed when the app widens the permissions it asks for. **Read it before publishing a manifest whose permission set changed, and whenever a merchant reports that nothing is being published into their store** |
| [`docs/OPERATIONS.md`](docs/OPERATIONS.md) | Environment, startup, secret rotation, and how the pinned API version is raised |
| [`docs/SUBMISSION.md`](docs/SUBMISSION.md) | The runbook for the two reviews, what each one tests, and what to do about a rejection |
| [`docs/LIMITATIONS.md`](docs/LIMITATIONS.md) | What is not closed today, and why each one was declared rather than patched |
| [`docs/ENGLISH-ONLY.md`](docs/ENGLISH-ONLY.md) | Why this repository is in English when the rest of the project is not, and how far that exception reaches |
| [`docs/PROTECTED-CUSTOMER-DATA.md`](docs/PROTECTED-CUSTOMER-DATA.md) | The Level 2 dossier: the seven points and the guarantee behind each |
| [`docs/DATA-RETENTION.md`](docs/DATA-RETENTION.md) | What is kept, for how long, and what deletes it |
| [`docs/STAFF-ACCESS.md`](docs/STAFF-ACCESS.md) | Who can reach production and what is recorded |
| [`docs/INCIDENT-RESPONSE.md`](docs/INCIDENT-RESPONSE.md) | How an incident is detected, decided and notified |
| [`docs/PRIVACY-POLICY.md`](docs/PRIVACY-POLICY.md) | The publishable policy the catalog listing links to |

## Licence

Proprietary. See [`LICENSE`](LICENSE). This repository is published so that the
app can be built, reviewed and audited; it grants no licence to use, copy or
redistribute it.
