# Protected customer data

Factuarea's Shopify app, and how it meets the requirements Shopify sets for
access to protected customer data at Level 2.

**The short version, and the reason this dossier is short.** This app stores
**four fields per store** — the store domain, the store's access token encrypted
at rest, when the store installed the app and when its session was last used —
and **no personal data about any buyer**: no name, no email address, no postal
address, no phone number, no tax identifier. The field list is closed by the
compiler and by a build gate, so the claim is a property of the repository rather
than a statement of intent. Everything below follows from that.

**What this app does and does not do.** It authorizes the merchant's store,
serves an embedded settings screen inside the Shopify admin, answers the three
mandatory compliance webhooks, the uninstall notice and the scope-change notice,
and runs exactly one Admin API query — for the store's own name, its permanent
domain and the permissions that installation was granted. It does **not** receive
order webhooks, read orders, read customers, issue invoices or send a single
mutation to any store. That last one still holds now that the app requests five
write permissions, and section 1 says who does exercise them and what this
deployment is able to send at all. Reading orders, reading customers and writing
into the store belong to the Factuarea backend, a separate deployment reached
through a separate authorization leg; the split, and why it exists, is written in
section 1 of the frozen contract at
[`src/contract/constants.ts`](../src/contract/constants.ts).

**How to read this dossier.** Each of the seven sections answers one question and
then points at the thing in this repository that makes the answer true — a
module, a test, a gate or a companion document. A section that could only offer
an assurance would be a section that cannot be verified.

## 1. Data minimization

**Question: what customer data does the app collect and store, and why is that
the minimum?**

This app stores no customer data at all. Per store, it keeps this and nothing
else:

| Field | What it is | Why it cannot be dropped |
| --- | --- | --- |
| `shopDomain` | The permanent `<store>.myshopify.com` domain | It is the identity of the store and the key of the record |
| `encryptedAccessToken` | The store's Shopify access token, encrypted at rest | Without it the app cannot ask Shopify for the three fields the settings screen needs: the store's own name, its permanent domain and the permissions that installation was granted |
| `installedAt` | When the store authorized the app | Support and audit: when access was granted |
| `lastAccessedAt` | When the session was last used | It is the retention clock (section 2) |

The list is enumerated once, as `STORE_SESSION_FIELDS` in
[`src/contract/types.ts`](../src/contract/types.ts), and closed three ways:

- **The compiler.** `STORE_SESSION_FIELD_COUNT` and a conditional type in the
  same file fail to build if the record gains a fifth field or if a name drifts.
- **The writer.** `put` assembles the record field by field from that list
  ([`src/sessions/sessionStore.ts`](../src/sessions/sessionStore.ts)), so an
  extra field on an object handed to it never reaches the disk.
- **A gate.**
  [`scripts/check-no-buyer-pii.mjs`](../scripts/check-no-buyer-pii.mjs), wired as
  the `check:no-buyer-pii` step of `verify` in
  [`package.json`](../package.json), reads the persisted model and what the app
  writes to its log and fails the build if a buyer name, address, email address,
  phone number or tax identifier appears, or if the field count is no longer
  four.

**The only Admin API call this app makes.** One query, held as a constant in
[`src/admin/documents.ts`](../src/admin/documents.ts), asking for **three
fields**: the store's name and its permanent domain, so the settings screen can
say which store it is showing, and the identifiers of the permissions this
installation was granted, so the app can tell whether it may serve that screen at
all. None of the three is personal data of a buyer — a store is not a natural
person, and a permission identifier is configuration. The inventory in that file
still holds exactly **one** document after the write permissions were added: the
granted set travels as a field of the query that already existed, not as a second
call. There is one client that can emit at all
([`src/admin/graphqlClient.ts`](../src/admin/graphqlClient.ts)), and any future
query has to be added to that same enumerated file, where it is visible.

### Purpose limitation and consent

The app requests **seven permissions** at install time — two to read and five to
write — enumerated as `REQUESTED_SCOPES` in
[`src/contract/constants.ts`](../src/contract/constants.ts), beside the table of
written justifications (`SCOPE_JUSTIFICATIONS`) that the scope-justification gate
of this repository compares with this section, permission by permission. **This
app exercises none of the seven itself.**

| Permission | Why it is requested | Who exercises it |
| --- | --- | --- |
| `read_orders` | Orders, lines, taxes and refunds: the material an invoice is made of | The Factuarea backend connector |
| `read_customers` | The buyer's name, billing address and tax identifier, which a complete invoice requires | The Factuarea backend connector |
| `write_products` | Publishing the catalogue and its prices into the store | The Factuarea backend connector |
| `write_inventory` | Publishing available stock into the store, and reading the store's locations so that each Factuarea warehouse can be matched to one | The Factuarea backend connector |
| `write_merchant_managed_fulfillment_orders` | Publishing preparation and shipment with its tracking, for orders the merchant serves from their own locations | The Factuarea backend connector |
| `write_third_party_fulfillment_orders` | The same, for orders assigned to the locations of an external logistics operator | The Factuarea backend connector |
| `write_orders` | Publishing the refund of a return the merchant has accepted | The Factuarea backend connector |

**Who exercises the five write permissions, said plainly because it is the
question the review asks.** All five are exercised by the **Factuarea backend
connector** — a separate deployment, with its own dossier — using the token this
application obtains. **This app mutates nothing in the store and is not going to.**
Everything it is able to send to the Admin API is the single query enumerated in
[`src/admin/documents.ts`](../src/admin/documents.ts), emitted by the single
client in [`src/admin/graphqlClient.ts`](../src/admin/graphqlClient.ts); that
inventory is the claim, and it is one a reviewer can read in a minute rather than
an assurance.

**What a granted permission does and does not promise.** A permission is a
capability, not a use, and this dossier does not pretend otherwise: `write_orders`
is write access to the store's orders, and an order carries the buyer's details.
So the claim made here is about USE, which is the part that can be checked — the
inventory of documents above, the single client, and the gates that fail the build
if a second call form appears. What the connector does with each permission is the
one purpose named in the table, and the objects it writes are listed in the
questionnaire at the end of this dossier.

The seven are requested here because there is exactly **one** Shopify application
behind two authorization legs — the app's own install leg and the Factuarea
backend's credential leg — and the two must request the identical set, or the
merchant is asked to consent a second time. All seven serve the one relationship
the merchant already has with Factuarea: turning that merchant's orders into
legally valid invoices, and publishing back into that merchant's own store what
their own catalogue, stock, shipments and refunds say.

That purpose is the whole of it. The data is not used for advertising, profiling,
enrichment, resale, model training or any secondary purpose, and it is not shared
with any third party beyond what issuing and delivering an invoice requires.

Consent for processing the buyer's data belongs to the merchant, who is the
controller of it and who is under a legal obligation to issue the invoice in the
first place; Factuarea processes it on the merchant's instructions. The merchant
consents to this app's access at install time, on Shopify's own permission
screen, which is the first response this app gives to a launch — before any
screen of its own.

## 2. Data retention

**Question: how long is data kept, and what deletes it?**

Full answer, with the period, every deletion path and the deletion schedule:
[`docs/DATA-RETENTION.md`](./DATA-RETENTION.md).

In summary: a store session survives **180 days without use** and is then
deleted. The period is a constant in code, `SESSION_RETENTION_DAYS` in
[`src/sessions/retention.ts`](../src/sessions/retention.ts), not a sentence in a
policy, and it cannot be raised from the environment.

**The deletion paths are enumerated once, and not here.** Section 3 of
[`docs/DATA-RETENTION.md`](./DATA-RETENTION.md) holds the whole table — which
event, what it deletes and when — and this dossier points at that table rather
than keeping a second list beside it, because two lists of the same thing are two
lists that can disagree. Deletion is immediate on every notice in it, and the
daily sweep is what covers a store no notice ever arrives for. An operator may
also delete a session by hand while containing an incident
([`docs/INCIDENT-RESPONSE.md`](./INCIDENT-RESPONSE.md), section 4), which is a
response step rather than a retention rule.

A record whose timestamp cannot be read counts as expired, so corrupting a
timestamp cannot be used to keep a credential forever.

There is no buyer data with a retention period, because there is no buyer data.
The behavior of the sweep — deleting exactly what expired and nothing else — is
asserted in [`test/sessionStore.test.ts`](../test/sessionStore.test.ts).

## 3. Encryption at rest

**Question: is stored data encrypted at rest, and how?**

Yes. The one value worth encrypting — the store's access token — is encrypted
with **AES-256-GCM**, a random 12-byte initialization vector per call and a
16-byte authentication tag, by
[`src/sessions/encryption.ts`](../src/sessions/encryption.ts). Four properties of
that module are what the answer rests on:

- **Authenticated encryption.** A ciphertext altered by one bit fails to
  decrypt instead of decoding to different bytes, so tampering with a stored
  record is a detected error rather than a credential that quietly stops working.
- **The key is not in the store.** It is read from the environment
  (`SESSION_ENCRYPTION_KEY`, documented in [`.env.example`](../.env.example)),
  so reading the session directory alone yields nothing usable.
- **The plaintext token is never written anywhere.** Not to a log line at any
  level, not into an exception message or its cause, not into a response, a
  metric label or a trace attribute. The prohibition is written in full in that
  module, and it covers the ciphertext and the key as well.
- **Versioned format.** Ciphertexts carry a `v1` prefix so a key or algorithm
  rotation can read old records while writing new ones.

The store itself adds file-level restriction: the directory is created `0o700`
and each record `0o600`
([`src/sessions/sessionStore.ts`](../src/sessions/sessionStore.ts)). The
guarantees — unreadable without the key, undecryptable after tampering, key
absent from the output — are asserted in
[`test/encryption.test.ts`](../test/encryption.test.ts).

## 4. Encryption in transit

**Question: is data encrypted in transit?**

Yes, on every leg, and in production the app refuses to start otherwise.

- **Outbound to Shopify.** Every Admin API call is built as
  `https://<store>.myshopify.com/admin/api/<pinned version>/graphql.json` by the
  single client in [`src/admin/graphqlClient.ts`](../src/admin/graphqlClient.ts).
  The scheme is not a configurable value, there is no second emitter, and a
  build gate — `check:legacy-calls`, backed by
  [`scripts/check-legacy-admin-calls.mjs`](../scripts/check-legacy-admin-calls.mjs)
  — fails if any legacy-style Admin API path form appears anywhere in the
  publishable code.
- **Inbound from Shopify and from merchants.** The public address of the app
  (`APP_URL`) must use `https:` on a publicly resolvable host when `APP_ENV` is
  `production`; a configuration that does not refuses to start, naming the key
  ([`src/config/env.ts`](../src/config/env.ts)). Transport security is
  terminated in front of the app by the host, whose certificate the App Store
  review checks against the live URL.
- **The browser.** Every screen response carries
  `Strict-Transport-Security: max-age=31536000; includeSubDomains`, together with
  a framing policy that names the merchant's own admin and nothing else, from the
  single module allowed to write a security header
  ([`src/http/securityHeaders.ts`](../src/http/securityHeaders.ts)); the headers
  are asserted in
  [`test/securityHeaders.test.ts`](../test/securityHeaders.test.ts).
- **Authenticity, not only confidentiality.** Everything Shopify sends is
  verified before it is acted on: the query string of browser requests
  ([`src/security/browserRequestSignature.ts`](../src/security/browserRequestSignature.ts)),
  the raw bytes of every webhook body
  ([`src/security/webhookSignature.ts`](../src/security/webhookSignature.ts)) and
  the session token the embedded screen presents
  ([`src/security/sessionToken.ts`](../src/security/sessionToken.ts)). A webhook
  whose signature is absent or invalid is answered `401` with an empty body and
  with no side effect at all.

## 5. Test and production environment separation

**Question: are test and production separated, and what enforces it?**

They are, and the enforcement is a startup check rather than a convention: a
configuration that mixes them **does not start**, and the failure names the key
that is wrong. The check is `assertEnvironmentSeparation` in
[`src/config/env.ts`](../src/config/env.ts).

Two declarations exist where one would look like enough:
`APP_ENV` says which environment the process is, and
`SHOPIFY_CREDENTIALS_ENVIRONMENT` says which Shopify application its credentials
belong to. They must be equal. The reason for the second one is the mistake that
actually happens — a production environment file copied onto a test machine with
the environment flag flipped — which a single declaration cannot catch, because
the credentials do not change when the flag does.

What the check refuses, in each direction:

- In `test`: pointing at a production Factuarea host, or being served from one.
  This is the direction that protects real merchant data — a test deployment
  must not be able to reach production. The production hosts are an enumerated
  list, not a pattern.
- In `production`: a Factuarea base URL that is not a production host, a
  non-`https:` or non-public address, or a session store inside a temporary
  directory.

Separation is also physical: test and production must not share a session
encryption key or a session store directory, and both rules are documented key by
key in [`.env.example`](../.env.example). The behavior in both directions is
asserted in [`test/env.test.ts`](../test/env.test.ts).

## 6. Staff access and access logging

**Question: who on the team can access production data, how is that limited, and
what is logged?**

Full answer: [`docs/STAFF-ACCESS.md`](./STAFF-ACCESS.md).

In summary. Production is one container plus a session store directory and an
environment file; there is no database and nothing else to reach. Access to the
host is by named personal account with a personal key over SSH — no shared
account, no password authentication — held by the smallest group that can operate
the app, reviewed quarterly and removed the same working day a person stops
needing it. The session encryption key exists only in the production environment
and is never copied out; the session store is never copied off the host.

Two things are logged and one is deliberately not. **Every access originated by
the embedded settings screen** — which is the surface a merchant and an operator
actually use — is recorded with **who or what** did it, **when**, **which store**
and **what for**, the last one being the name of the query document, which is
enumerated in [`src/admin/documents.ts`](../src/admin/documents.ts) so the
purpose is answerable without interpretation. That screen is the only emitter of
an access record ([`src/ui/embedded.ts`](../src/ui/embedded.ts)).

**One access is not recorded, and it is declared here rather than left to be
discovered.** The credential probe of the authorisation entry point sends the very
same query, against the same store, on every signed launch that finds a stored
session, and it writes no line. Its own docblock states the reason: *"it does not
log. There is nothing here worth a line that would not also carry a shop domain
into an operational log on every launch"*
([`src/oauth/installEntry.ts`](../src/oauth/installEntry.ts)). What it reads is
the same three fields as the recorded access — the store's own name, its permanent
domain and the permissions that installation was granted — so an unrecorded probe
widens nothing that is read, and none of the three is personal data of a buyer.

Every interactive session on the production host is recorded by the host's own
audit system. What is **never**
written is the data that was accessed, along with the store token, the encryption
key, the application secret, any signature digest and any part of a session
token; the prohibition lives with the code that composes messages
([`src/contract/errors.ts`](../src/contract/errors.ts)).

## 7. Incident response

**Question: what happens if something goes wrong?**

Full answer, including detection signals, the order of response and the
credential rotation table: [`docs/INCIDENT-RESPONSE.md`](./INCIDENT-RESPONSE.md).

In summary. The asset at risk is the store credential, since no buyer data is
held. Detection comes from the app's own distinguishable rejection outcomes — a
record that fails to decrypt, a burst of revoked credentials, session tokens for
unknown stores, webhook signatures that do not verify — and from reports sent to
the address published in
[`docs/PRIVACY-POLICY.md`](./PRIVACY-POLICY.md). The responsible owner declares
the incident and decides severity and notification; nobody else may decide a
signal was nothing.

Containment comes before investigation: an exposed session is deleted first,
which costs the merchant one redirect and no consent screen, because expiring a
session early is deliberately cheap
([`src/sessions/retention.ts`](../src/sessions/retention.ts)) — unless that
store's grant is narrower than the set the app now declares, in which case it does
see the permission screen, which is the step it had pending anyway. Shopify and the
affected merchants are notified **within 72 hours** of the app becoming aware,
sooner where the merchant has to act, and a first partial notice on time is
preferred to a complete one that is late. Every incident closes with a change in
this repository or with a written statement of why none was warranted.

## Level 2 access request questionnaire

The prepared answers for Shopify's protected customer data request form. They are
written here so that submitting is copying rather than composing under time
pressure, and each one is consistent with the section of this dossier it comes
from. Nothing below adds a claim that the seven sections do not already make.

### Which protected customer data fields does the app require, and why?

| Field requested | Requested through | Used by | Why it is required |
| --- | --- | --- | --- |
| Buyer name | `read_customers` | The Factuarea backend | A legally valid invoice in Spain must identify the buyer |
| Billing address | `read_customers` | The Factuarea backend | Required on the invoice, and it determines the tax treatment of the sale |
| Buyer tax identifier (NIF) | `read_customers`, plus order attributes | The Factuarea backend | Required for a full invoice to a business buyer; without it the sale can only be documented as a simplified invoice |
| Buyer email address | `read_customers` | The Factuarea backend | Delivering the issued invoice to the buyer |
| Order contents, lines, taxes and refunds | `read_orders` | The Factuarea backend | These are the invoice. There is no invoice without them |

**The five write permissions request no protected customer data field at all.**
They are capabilities to write, and what is written with each one is an object of
the merchant's own store:

| Permission | What is written with it | Written by | Buyer personal data written or read |
| --- | --- | --- | --- |
| `write_products` | The product and its variants: title, price, identifiers | The Factuarea backend | None |
| `write_inventory` | The available quantity of an item at an inventory location. The store's locations are read with the same permission — identifier, name and active flag only — to match warehouses to them | The Factuarea backend | None |
| `write_merchant_managed_fulfillment_orders` | The fulfilment order of a shipment the merchant serves from their own locations: that it was prepared and shipped, with its tracking | The Factuarea backend | None |
| `write_third_party_fulfillment_orders` | The same fulfilment order when it is assigned to the locations of an external logistics operator | The Factuarea backend | None |
| `write_orders` | One refund on the order, for a return the merchant has already accepted: amounts and lines | The Factuarea backend | None. The permission is write access to orders, and an order does carry the buyer's details; what the connector writes with it is the refund and nothing else |

**None of the five is used to write or to read personal data about a buyer.** The
last row states the uncomfortable half rather than hiding it: a write permission
is a capability, so the honest claim is about what is done with it, not about what
it would allow. What makes the claim checkable instead of rhetorical is that both
sides are enumerated: everything **this app** can send is the one query
inventoried in [`src/admin/documents.ts`](../src/admin/documents.ts), and what the
**connector** sends is the enumerated set of mutations of its own deployment,
whose purpose is the one written against each permission in section 1.

**This app itself requests no field for its own use, stores none of them and
writes nothing into any store.** It requests the seven permissions because a
single Shopify application serves both authorization legs and both must request
the same set; see section 1.

### How does the app minimize the data it collects?

It stores four fields per store and no buyer data of any kind, and it makes
exactly one Admin API call — for the store's own name, its permanent domain and
the identifiers of the permissions that installation granted, none of which is
personal data of a buyer. The granted set is compared and discarded, never
persisted. The field list is closed by the compiler, by the code that writes the
record and by a build gate. See section 1.

### For what purpose is the data used, and is it used for anything else?

One purpose: turning the merchant's orders into legally valid invoices for that
merchant, who is legally obliged to issue them. No advertising, no profiling, no
enrichment, no resale, no model training, no secondary purpose of any kind. See
section 1.

### How is consent obtained and honored?

The merchant consents on Shopify's own permission screen, which is the first
response this app gives to a launch — before any screen of its own, and again on
reinstall. The merchant is the controller of the buyer data involved in invoicing
and instructs Factuarea to process it; the underlying obligation to issue the
invoice is a legal one, not one the buyer opts into. The app sends no marketing
of any kind to buyers, so there is no marketing consent to track. See section 1.

### How long is data retained, and how is it deleted?

Store sessions: 180 days without use, then deleted by a daily sweep, and deleted
immediately on each of the notices enumerated in section 3 of
[`docs/DATA-RETENTION.md`](./DATA-RETENTION.md), which is the one list of them.
The period is a constant in code. Operational logs: 90 days, and they contain no
buyer data. See section 2.

### How does the app respond to the mandatory compliance webhooks?

All three are served, and each answers `401` with an empty body and no side
effect when the signature is absent or invalid — verified against the raw request
bytes before anything else is touched.

- `customers/data_request`: the app answers that it stores no personal data about
  buyers. That answer is true rather than convenient, and section 1 is why.
- `customers/redact`: there is nothing to delete, and the notice is acknowledged.
- `shop/redact`: the store's session, its encrypted credential and every trace of
  that store are deleted.

### Is data encrypted at rest and in transit?

At rest: AES-256-GCM with a per-call random initialization vector and an
authentication tag, under a key that is never stored beside the data, on files
created `0o600` in a directory created `0o700`. In transit: HTTPS on every leg,
refused at startup in production if the configured address is not, plus HTTP
Strict Transport Security on every screen response and signature verification of
everything Shopify sends. See sections 3 and 4.

### Who can access customer data, and how is that access controlled and logged?

No team member can access buyer data through this app, because it holds none.
Access to production is by named personal account with a personal key over SSH,
held by the smallest group that can operate the app, reviewed quarterly and
revoked the same working day it stops being needed. Every access originated by the
embedded settings screen is logged with who, when, which store and what for; the
one access that is not logged is the credential probe of the authorisation entry
point, which sends the same query for the same three fields and is declared in
section 6. The accessed data itself is never logged. See section 6 and
[`docs/STAFF-ACCESS.md`](./STAFF-ACCESS.md).

### Are test and production environments separated?

Yes, and a configuration that mixes them refuses to start, naming the offending
key. Test and production use different Shopify credentials, different encryption
keys and different session stores, and a test deployment is refused if it points
at production Factuarea. See section 5.

### What is the incident response plan?

Detection from the app's own distinguishable rejection outcomes and from reports;
the responsible owner declares the incident; containment before investigation;
Shopify and affected merchants notified within 72 hours of becoming aware; store
credentials deleted and rotated afterwards; every incident closes with a change
in the repository or a written statement of why none was warranted. See section 7
and [`docs/INCIDENT-RESPONSE.md`](./INCIDENT-RESPONSE.md).

### Where is the privacy policy?

[`docs/PRIVACY-POLICY.md`](./PRIVACY-POLICY.md), published at the address given
on the App Store listing. It carries the contact address for privacy questions
and for reporting an incident.

### Is any data shared with third parties or subprocessors?

This app shares nothing with anyone: it talks to Shopify and to nothing else. The
Factuarea backend, which is where invoicing happens, is operated by Factuarea
itself and is the same service the merchant already uses; what it does with the
merchant's data is governed by the merchant's own agreement with Factuarea.
Issuing an invoice in Spain involves reporting it to the Spanish tax authority
(AEAT) under VeriFactu, which is a legal obligation of the merchant, not a
commercial data transfer.
