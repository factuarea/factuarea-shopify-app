# Privacy policy

**Factuarea for Shopify** — the app that connects a Shopify store to Factuarea so
the merchant's orders become legally valid invoices.

Last updated: 19 September 2026.

## In one paragraph

This app stores **four pieces of information about the store** and **nothing
about any buyer**. The four are the store's domain, the store's access token
(encrypted), the moment the store installed the app and the moment its session
was last used. No buyer name, email address, postal address, phone number or tax
identifier is ever stored by this app. Buyer data is used by Factuarea, the
invoicing service the merchant already uses, for one purpose: issuing the
merchant's invoices.

## Who this policy is for

Two audiences, and the difference matters:

- **Merchants** who install this app on their Shopify store. The information
  described in the next section is about them.
- **Buyers** who place an order in one of those stores. This app stores nothing
  about them. What happens to their data when an invoice is issued is described
  under "Buyer data" below.

## What the app stores about a store

| What | Why |
| --- | --- |
| The store domain, in the form `<store>.myshopify.com` | It identifies the store |
| The store's Shopify access token, encrypted | It lets the app ask Shopify for the three things the settings screen needs: the store's name, its permanent domain and which permissions the store has granted |
| The date and time the store installed the app | Support and audit |
| The date and time the session was last used | It decides when the record is deleted |

Nothing else is stored. This is not an intention: the list of fields is fixed in
the app's source code and enforced by an automated check that fails the build if
it ever changes ([`docs/PROTECTED-CUSTOMER-DATA.md`](./PROTECTED-CUSTOMER-DATA.md),
section 1).

**No cookies.** The app sets no cookies and uses no tracking of any kind. The
embedded screen identifies the merchant through a signed token that Shopify's own
admin provides on each request.

## Permissions the app requests

When a merchant installs the app, Shopify asks them to grant **seven
permissions**: reading the store's **orders** and its **customers**, and writing
its **products**, its **inventory**, the **fulfilment orders** of the shipments
the merchant serves from their own locations, the **fulfilment orders** assigned
to an external logistics operator, and its **orders** — the last one so that the
refund of a return the merchant has accepted can be recorded on the order it
belongs to.

**Who uses them: not this app.** A single Shopify application serves both this app
and the connection to Factuarea, and the connection to Factuarea never asks for
a permission this app does not — otherwise the merchant would be asked to consent
twice. Factuarea, the invoicing
service the merchant already uses, is what exercises them: the two read
permissions to build the invoice, and the five write permissions to publish back
into the store what the merchant's own Factuarea account says — the catalogue and
its prices, the available stock, that an order was prepared and shipped and with
which tracking, and the refund of an accepted return.

**What granting a write permission means, said plainly.** A permission is a
capability, so a merchant who grants one is granting the ability to write, and not
only the uses listed above; a policy that claimed otherwise would be claiming
something about Shopify's permissions that is not true. What this policy does
state is what is done with them, which the app's own source is written to make
checkable rather than a matter of belief: **this app sends no change of any kind
to any store.** The only thing it ever asks Shopify for is the store's name, its
domain and the list of permissions the store granted.

**Merchants who installed the app before the change.** The set of permissions grew
when Factuarea started publishing back into the store, and Shopify does not widen
an existing consent on its own. A store installed before that change is therefore
asked to authorise again, on Shopify's own permission screen. The asking happens
on the app's settings screen, which says which permissions are missing, what is
not being published because of each one, and offers the action that opens that
permission screen; a launch that reaches the app's authorisation entry point
instead is sent to the same permission screen directly. Until the store
authorises again, nothing is published into it.

## Buyer data

An invoice is a legal document, and Spanish law requires it to identify the
buyer. When the merchant's Factuarea account issues an invoice for an order, the
data it uses is what the invoice requires: the buyer's name, the billing address,
the tax identifier (NIF) when the buyer provides one, the email address the
invoice is sent to, and the contents, taxes and refunds of the order itself.

Three things follow, and they are the whole of it:

- **The merchant decides.** The merchant is the controller of that data.
  Factuarea processes it on the merchant's instructions, to issue the invoices
  the merchant is legally obliged to issue.
- **It is not used for anything else.** No advertising, no profiling, no
  enrichment, no resale to anyone, and no use for training any model.
- **This app never touches it.** It does not receive order notifications, does
  not read orders or customers, writes nothing into the store, and stores nothing
  about buyers.

Issuing an invoice in Spain also involves reporting it to the Spanish tax
authority (AEAT) under the VeriFactu regime. That is a legal obligation of the
merchant, not a commercial transfer of data.

## How long data is kept

A store's session is deleted after **180 days without use**, and immediately when
the merchant uninstalls the app, when Shopify asks for the store's data to be
erased, or when Shopify reports that the store's permissions no longer cover what
the app asks for. Operational logs, which contain no buyer data, are kept for 90
days. The full policy — every deletion path, who performs it and how often — is in
[`docs/DATA-RETENTION.md`](./DATA-RETENTION.md), which is the one list of them.

Invoices already issued are kept by Factuarea for as long as the merchant is
required by Spanish tax and accounting law to preserve them. Deleting an issued
invoice is not a decision this app or its operator can take on the merchant's
behalf.

## How data is protected

- The store's access token is encrypted at rest with AES-256-GCM, under a key
  that is never stored beside the data.
- Every connection is over HTTPS, and the app refuses to start in production if
  its configured address is not.
- Everything Shopify sends is signature-verified before it is acted upon; an
  unverified request is rejected without any effect.
- Access to the production environment is limited to named personal accounts,
  reviewed quarterly, and every access is logged — without ever logging the data
  that was accessed.

The detail behind each of these, and the code that implements it, is in
[`docs/PROTECTED-CUSTOMER-DATA.md`](./PROTECTED-CUSTOMER-DATA.md).

## Who the data is shared with

This app shares data with nobody. It communicates with Shopify and with nothing
else. It uses no analytics service, no advertising network and no third-party
tracking.

## Requests to access or erase data

Shopify's mandatory privacy notices are all answered:

- **A buyer asks for their data** (`customers/data_request`): this app answers
  that it stores no personal data about buyers, which is accurate.
- **A buyer asks to be erased** (`customers/redact`): there is nothing to erase
  in this app, and the request is acknowledged.
- **A store asks to be erased** (`shop/redact`): the store's session, its
  encrypted credential and every trace of that store are deleted.

A buyer who wants to exercise a right over the data in an issued invoice should
contact the merchant they bought from, who is the controller of it. A merchant
can contact Factuarea directly at the address below.

## Security reports

If you believe you have found a security problem in this app, write to the
address below. Reports are treated as incidents rather than as opinions to be
evaluated first, and the response process, including notification deadlines, is
published in [`docs/INCIDENT-RESPONSE.md`](./INCIDENT-RESPONSE.md).

## Changes to this policy

Changes are published here with a new date at the top of the page. A change that
affects what data is collected or what it is used for is communicated to
installed merchants rather than only published.

## Contact

- Privacy and data protection: **privacy@factuarea.com**
- General contact: **info@factuarea.com**

> Note for whoever publishes this page: the registered legal name and postal
> address of the data controller are deployment configuration rather than
> repository facts, and they are added to the published version of this policy at
> that moment. The privacy address above is confirmed or replaced at the same
> time, before the App Store listing links to it.
