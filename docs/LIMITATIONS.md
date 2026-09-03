# Known limitations

Three things are not closed today. All three were **measured and declared** while
this package was designed, rather than discovered afterwards, and each one is here
with what it costs, why it was not fixed in passing, and what closing it would
take.

They are written down for one reason: a package that passes every gate and has an
undeclared hole is worse than one that names it, because the gates then read as
coverage they do not have.

---

## 1. The account link returns the merchant outside the Shopify admin

### What happens

The merchant links their Factuarea account from the embedded screen. That opens a
top-level page — outside the admin frame, because Shopify does not allow an
authorisation to run inside it — and Factuarea's authorisation completes there.

When it finishes, **the merchant lands in Factuarea, not back in the Shopify
admin.** They have to navigate back and reopen the app, and the screen shows the
connection when it next loads.

### Why

Measured, and it is not a bug in this app. Factuarea's OAuth callback redirects
**always** to one fixed address in its own interface. There is no destination
parameter, no branch per provider, and no way to send the merchant back to
`https://<store>/admin/apps/<handle>`.

### What is done about it instead of pretending

The screen does not claim the account is linked when the merchant presses the
button. It moves to **"account link started, not yet confirmed"** and stays there
until Factuarea itself confirms on a later load.

That is the deliberate part. The cheap alternative was to mark the account linked
on the press, and it is the cheap lie that produces the expensive support ticket:
the merchant reads "connected", nothing is invoiced, and there is no way for them
to work out why.

### What closing it would take

The Factuarea backend controller would have to accept a return destination per
provider. That is a file in the Factuarea monorepo, it is a change with its own
security radius — an open redirect is exactly the shape of defect that lives in
"accept a destination from the caller" — and this package is not allowed to touch
the monorepo. So it is reported, not patched on the way past.

### Who feels it

Every merchant, once, during setup. It costs one navigation and it never produces
a wrong invoice. It is a rough edge, not a failure, and
[`INSTALL.md`](INSTALL.md) tells the merchant to expect it.

---

## 2. Nothing in this repository provisions where the app runs

### What is missing

The App Store review checks a **live public address with a valid certificate**.
This repository ships:

- the container image and its build;
- every environment key, documented and validated at startup;
- the release workflow that publishes the image on a tag;
- the runbook, [`SUBMISSION.md`](SUBMISSION.md).

It does not ship the domain, the certificate, the machine, the backups or the
deployment. Those are actions of the maintainer.

### Why it is not a task

Two reasons, and the second is the one that decides it.

The deployment script of the Factuarea monorepo deploys the monorepo. It knows
nothing about a sibling repository, and teaching it would mean editing the
monorepo, which this package is prohibited from doing.

And a task that reads "deploy to production" is **not verifiable by whoever would
carry it out**. It is finished when somebody says it is. Putting that checkbox next
to gates whose evidence is a re-runnable command degrades the gates: a reader
cannot tell which claims in the list were measured. So it lives in a runbook, and
the runbook says who does it.

### The consequence, stated plainly

**A package that passes all its gates and has nowhere to live is not finished.**
Section 1 of [`SUBMISSION.md`](SUBMISSION.md) lists the hosting alongside the other
manual steps for exactly that reason: so that it is a decision somebody took rather
than a thing everybody assumed somebody else had.

### One constraint the hosting has to respect

**One replica.** Two pieces of state live in process memory — the pending install
states and the hot knowledge of which stores exist — and both are correct for a
single process. Behind a load balancer, an authorisation return can land on a
process that never minted its state; the app correctly rejects it, and the merchant
experiences an install that failed for no reason. Both places say so in their own
docblocks. Running more than one replica means moving them, and the session store,
to shared storage first — and it is the kind of thing that works in testing and
fails under load, so it is written here rather than left to be found.

---

## 3. What happens to this app's token when the backend authorises the same store

### What is not known

Both authorisation legs run against the **same** Shopify application, and each one
ends with an access token for the same store. The consent screen does not appear
twice — that much is documented behaviour. What is **not** documented is what
happens to the first token when the second is issued: Shopify may return the same
token, or issue a new one that supersedes it and leaves this app holding an
invalid credential.

It has not been measured against a Shopify development store, and stating it as
known would be inventing a fact.

### Why it does not endanger anything

The design absorbs both outcomes, and it does so by keeping this app's token
almost worthless:

- **It is used for exactly one thing** — a single presentation query per screen
  load, asking for the store's name. That is the whole of the query catalogue in
  [`src/admin/documents.ts`](../src/admin/documents.ts).
- **No invoice depends on it.** Invoicing runs on the credential the backend
  obtained through its own leg. If this app's token stopped working entirely,
  invoicing would carry on unaffected.
- **A rejected credential is already a handled case.** The Admin client raises
  `CredentialRevoked` on a rejection
  ([`src/admin/graphqlClient.ts`](../src/admin/graphqlClient.ts)), and the install
  entry point treats that as "authorise again" — which is the same path that covers
  a lost uninstall notice. The store is re-authorised, without a consent screen,
  and the merchant sees a redirect.

So the worst case is one extra redirect on one screen load, on a screen that
already exists to be opened rarely.

### What would change if the measurement said otherwise

It is written down so that the answer is **adjust the design before submission**
rather than discover it in production. Measure it on a development store during the
pre-submission walk of [`SUBMISSION.md`](SUBMISSION.md) section 4: install, link an
account, then reopen the app and confirm the screen still loads the store name.

---

## Related, and declared elsewhere

One more thing is open, and it is not this package's to close, so it is not a
section above.

The Factuarea backend connector resolves the buyer's tax identifier through three
successive sources, and the third is a checkout attribute collected after the
purchase. That attribute would be added by a **checkout extension**, and the
connector's own design names this repository as its owner — while the scope agreed
for this package enumerates the authorisation, the embedded app, the query
interface, the Level 2 data review and the three compliance webhooks, and **no
extension of any kind**.

It is not built here, because an extension is one more surface the App Store review
examines and it changes what has to be submitted. It is reported so that somebody
takes it: while nobody does, the third source of the tax identifier stays empty.
Nothing breaks — the connector declares that its absence is not a failure — but
more orders end up invoiced as simplified invoices, which a business buyer cannot
deduct.
