# Data retention

What this app keeps, for how long, who deletes it and how often.

This document is one of the guarantees the Protected Customer Data dossier points
at: see [`docs/PROTECTED-CUSTOMER-DATA.md`](./PROTECTED-CUSTOMER-DATA.md),
section 2. It describes **this app only** — the Shopify app that authorizes the
store, serves the embedded settings screen and answers the compliance webhooks.
The Factuarea backend that receives orders and issues invoices is a separate
deployment with its own retention, summarized at the end.

## 1. Everything this app stores

One record per store, and nothing else. The field list is closed by the compiler
and by a gate, not by this sentence: see
[`src/contract/types.ts`](../src/contract/types.ts), where `STORE_SESSION_FIELDS`
enumerates the four names and `STORE_SESSION_FIELD_COUNT` fails to compile if a
fifth ever appears.

| What is stored | Why it exists | How long it is kept |
| --- | --- | --- |
| `shopDomain` — the permanent `<store>.myshopify.com` domain | Identifies the store. It is the record key. | Until deleted by one of the five events below |
| `encryptedAccessToken` — the Shopify access token, encrypted at rest | Runs the single query that proves the credential still works, shows the store name on the settings screen and reads which permissions the store has granted | Same |
| `installedAt` — when the store authorized the app | Support and audit: when this store granted access | Same |
| `lastAccessedAt` — when the session was last used | Drives the retention clock below | Same |

**No buyer personal data is stored at any point.** Not a name, not an email
address, not a postal address, not a phone number, not a tax identifier. This is
not a promise about intent: `put` on the store assembles the record field by
field from the enumerated list
([`src/sessions/sessionStore.ts`](../src/sessions/sessionStore.ts)), so a fifth
field never reaches the disk, and the gate
[`scripts/check-no-buyer-pii.mjs`](../scripts/check-no-buyer-pii.mjs) — wired
into `verify` in [`package.json`](../package.json) — fails the build if the list
or the persisted model ever grows a buyer field.

### What the widened permission set did not add

The app now asks for seven permissions rather than two, five of which write
([`RE-AUTHORISATION.md`](RE-AUTHORISATION.md)). **Nothing about what this app
stores changes because of it, and that is a decision rather than an oversight.**
What the widening did add is one more way a record is deleted — the scope-change
notice, the fourth row of section 3 — which removes a record rather than keeping
one.

**The set of permissions a store has granted is not stored.** It is read inside
the same query the app already sent — the one that proves the credential and
fetches the store name — and discarded when the answer has been used. It is never
written to the session file, never logged, and never carried between requests. So
there is no new record, no new field and **no new retention period to declare**:
the table above is still the whole of what this app keeps, and the four names it
lists are still four.

Persisting it was considered and rejected. It would be a fifth field in a list
the compiler closes at four, it would turn
[`scripts/check-no-buyer-pii.mjs`](../scripts/check-no-buyer-pii.mjs) red, it
would change what this app has to answer to a data request, what the Level 2
dossier has to defend and what a deletion notice has to delete — and it would
save no network call at all, because the query is sent either way.

**The write permissions do not widen what is read, either.** They let the
Factuarea backend publish products, stock, fulfilments and refunds **into** the
store. None of those is a buyer field, none of them is read by this app, and none
of them reaches this app's disk.

## 2. The retention period

**180 days without use.** The number lives in code as
`SESSION_RETENTION_DAYS` in
[`src/sessions/retention.ts`](../src/sessions/retention.ts), together with the
reasoning for the value; it is repeated here only because a reviewer must be able
to read the period without opening the repository. If the two ever disagree, the
constant is the one that runs, and both move in the same commit.

The clock is `lastAccessedAt`, which moves when the merchant opens the embedded
settings screen. A record whose timestamp cannot be read at all counts as
expired, so a corrupted timestamp cannot be used to keep an access token
forever — `isExpired` in the same file.

Expiring a session early is cheap and that is why the period can be short: the
install entry point finds no session, authorizes again, and because the app is
still installed with the same permissions Shopify does not show the merchant a
consent screen. No invoice is affected. The one case where a consent screen does
appear is a store whose grant no longer covers what the app asks for, and there
it is not a cost of the expiry but the step that store had pending anyway
([`RE-AUTHORISATION.md`](RE-AUTHORISATION.md)).

The period is **not configurable from the environment**. A retention period an
operator can raise is a retention period this document cannot promise.

## 3. Who deletes it, and how often

**This table is the one list of the deletion paths.** Every other document of this
package cites it rather than enumerating them again, because two lists of the same
thing are two lists that disagree.

Five independent deletion paths. Four are immediate and event-driven; the fifth
is the scheduled sweep that guarantees the promise even when no event ever
arrives.

| Event | What is deleted | When |
| --- | --- | --- |
| Merchant uninstalls the app | The whole session record for that store | On the `app/uninstalled` notice, immediately |
| Shopify sends `shop/redact` | The whole session record, and every trace of that store | On the notice, immediately |
| Shopify sends `customers/redact` | Nothing to delete, and that is the honest answer: this app holds no buyer data. The notice is acknowledged. | On the notice |
| Shopify sends `app/scopes_update` and the grant it reports no longer covers what the app declares | The whole session record for that store | On the notice, immediately. A notice reporting a **wider** grant, or one whose body cannot be read, deletes nothing |
| Scheduled retention sweep | Every session with no use for 180 days | Daily, in the app process |

The four notice paths are the compliance receivers, the uninstall receiver and
the scope-change receiver, registered at the frozen routes in
[`src/contract/constants.ts`](../src/contract/constants.ts) (`ROUTES`); the
scope-change one is
[`src/webhooks/appScopesUpdate.ts`](../src/webhooks/appScopesUpdate.ts), and the
comparison that decides whether it deletes is `coverageOf` in
[`src/security/grantCoverage.ts`](../src/security/grantCoverage.ts). The sweep
is `purgeExpiredSessions` in
[`src/sessions/retention.ts`](../src/sessions/retention.ts), scheduled by the
process entry point (`src/index.ts`). Deletion is idempotent: a notice that
arrives twice, or after a sweep already removed the record, succeeds both times.

`SessionStore.purgeExpired` deletes the expired and nothing else — including
leaving unreadable records in place rather than removing them silently — and the
behavior is asserted in
[`test/sessionStore.test.ts`](../test/sessionStore.test.ts).

## 4. Operational logs

The app writes operational log lines: what happened, to which store, and when.
They are subject to two rules and one period.

- **They never contain buyer data**, because the app never holds any.
- **They never contain a secret**: not the application secret, not a store access
  token in the clear, not the ciphertext, not the encryption key, not a session
  token, not a signature digest. The prohibition and its reasoning are written
  in [`src/sessions/encryption.ts`](../src/sessions/encryption.ts) and in
  [`src/contract/errors.ts`](../src/contract/errors.ts), which is where the
  messages that reach a log are composed.
- **Declared period: 90 days**, enforced by log rotation on the host that runs
  the container. This is a hygiene measure rather than a data subject
  obligation — there is no personal data in them to expire.

## 5. Backups

If a deployment backs up the session store directory, the backup inherits this
document: a copy that outlives 180 days would defeat the period the app
enforces. An operator taking backups declares the schedule and the expiry in
`docs/OPERATIONS.md` and keeps them within the same window. The app itself takes
no backups and copies the session store nowhere.

## 6. The other side: Factuarea's backend

The Shopify application is one application with two authorization legs
([`src/contract/constants.ts`](../src/contract/constants.ts), section 1), so it
is worth stating plainly where the buyer data actually goes.

The Factuarea backend — a separate deployment, not this repository — receives the
merchant's orders through its own webhook subscriptions and issues the invoice.
It also publishes back into the store, with the token obtained through this
application: the catalogue and its prices, the available stock, the preparation
and the shipment of an order with its tracking, and the refund of an accepted
return. None of that is buyer personal data, and none of it passes through this
app.
The buyer data it processes is what a legal invoice in Spain requires: the
buyer's name, billing address and, when the buyer provides it, the tax
identifier (NIF). It keeps that data as part of the issued invoice, which the
merchant is required by Spanish tax and accounting law to preserve; the merchant
is the controller of that data and Factuarea processes it on the merchant's
behalf. Deleting an issued invoice is not a retention decision this app or its
operator can make on the merchant's behalf.

This app neither receives, nor stores, nor forwards any of it.
