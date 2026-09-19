# Known limitations

Three things are not closed today. All three were **measured and declared** while
this package was designed, rather than discovered afterwards, and each one is here
with what it costs, why it was not fixed in passing, and what closing it would
take.

They are written down for one reason: a package that passes every gate and has an
undeclared hole is worse than one that names it, because the gates then read as
coverage they do not have.

**Reviewed when the permission set widened from two to seven**
([`RE-AUTHORISATION.md`](RE-AUTHORISATION.md)), because the opposite failure is
worse than the first one: a limitation that has stopped being true and stays
written misdescribes the package while looking like diligence. The result of that
review, stated rather than left to be inferred:

| | What the widening changed |
| --- | --- |
| 1. The account link returns the merchant outside the admin | **Nothing.** The cause is a fixed redirect on the Factuarea side and it has no relation to permissions |
| 2. Nothing here provisions where the app runs | **Nothing about what is missing**, and more weight on it. The re-authorisation path can only be walked end to end against a live public address, so until one exists it is exercised by this repository's harness and a development store and by nothing else |
| 3. What happens to this app's token when the backend authorises the same store | **The reasoning, and it is rewritten below.** The limitation itself is unchanged and still unmeasured; the argument that made it harmless rested on this app's token being almost worthless, and five write permissions ended that |

No limitation was removed, and none was added as a section of its own. Two things
the widening did bring are recorded where they belong instead. A stolen token can
now alter a store, which is not a gap in this package but a change in what an
incident costs, and it is written in
[`INCIDENT-RESPONSE.md`](INCIDENT-RESPONSE.md). And the re-authorisation path the
widening needs made the authorisation entry point mint an install state without a
Shopify signature, which makes a rate limit at the edge a prerequisite of the
deployment — the second constraint under limitation 2, beside the hosting this
repository already declares it does not ship.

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

**The widened permission set did not change what is missing here; it raised what
it costs.** The re-authorisation path — a merchant sent to their store's
permission screen, widening the grant and coming back to a screen that reads it
again — needs a live public address at both ends. Without one it is exercised by
this repository's own harness and, if somebody provides one, by a development
store; the walk against the published app stays a human task with nothing here
able to tick it. See [`RE-AUTHORISATION.md`](RE-AUTHORISATION.md).

### Two constraints the hosting has to respect

**One replica.** Two pieces of state live in process memory — the pending install
states and the hot knowledge of which stores exist — and both are correct for a
single process. Behind a load balancer, an authorisation return can land on a
process that never minted its state; the app correctly rejects it, and the merchant
experiences an install that failed for no reason. Both places say so in their own
docblocks. Running more than one replica means moving them, and the session store,
to shared storage first — and it is the kind of thing that works in testing and
fails under load, so it is written here rather than left to be found.

**A rate limit in front of the process, and this repository does not contain
one.** Since the re-authorisation link exists, `GET /auth?shop=<store>` mints a
pending install state without a Shopify signature: the merchant composes that
navigation, so Shopify never signs it
([`../src/security/installState.ts`](../src/security/installState.ts)). The map of
pending states is capped at ten thousand and a full map evicts its oldest entries
instead of refusing, which is the right trade — refusing to mint would deny every
install at once. The cost is measured and is stated rather than left to be
discovered: **a sustained flood of roughly 167 unsigned arrivals a second — ten
thousand inside a minute — evicts every legitimate pending state before a merchant
can finish Shopify's consent screen, so nobody completes an install or a
re-authorisation while it lasts.** It fails closed — no credential is stored
without a check, and the merchant's repair is to open the app again — and the cap
is not a rate limit: it bounds what one process holds and slows nobody down. The
mitigation is a limit on the requests themselves, at the edge, and it belongs to
whoever provisions the host. [`OPERATIONS.md`](OPERATIONS.md), section 2, is where
an operator reads it as a prerequisite.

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

### Why it does not endanger the invoicing

The design absorbs both outcomes, and the three reasons below are unchanged by
the widening. What **is** changed is the sentence that used to introduce them:
this app's token was described as *almost worthless*, and with five write
permissions attached to it that is no longer true and may not stay written. A
token that can alter a store's catalogue, its stock, its fulfilment orders and
its refunds is the most valuable thing this app holds, not the least, and what
limits the damage now lives where it belongs —
[`INCIDENT-RESPONSE.md`](INCIDENT-RESPONSE.md), sections 1 and 6 — rather than in
an adjective.

What is absorbed here is the loss of the token, which is a different question
from its theft:

- **This app uses it for exactly one thing** — a single query per screen load,
  asking for the store's name, its permanent domain and the permissions the store
  has granted. That is the whole of the query catalogue in
  [`src/admin/documents.ts`](../src/admin/documents.ts), and the widening did not
  add to it: this app requests the write permissions and exercises none of them.
- **No invoice depends on it.** Invoicing runs on the credential the backend
  obtained through its own leg. If this app's token stopped working entirely,
  invoicing would carry on unaffected — and so would publishing back into the
  store, which runs on that same backend credential.
- **A rejected credential is already a handled case.** The Admin client raises
  `CredentialRevoked` on a rejection
  ([`src/admin/graphqlClient.ts`](../src/admin/graphqlClient.ts)), and the install
  entry point treats that as "authorise again" — which is the same path that covers
  a lost uninstall notice, and now also the path that covers a credential that
  works but whose grant no longer covers what the app declares. The store is
  re-authorised and the merchant sees a redirect; a consent screen appears only
  when the grant is the thing that has to change.

So the worst case is one extra redirect on one screen load, on a screen that
already exists to be opened rarely.

### What would change if the measurement said otherwise

It is written down so that the answer is **adjust the design before submission**
rather than discover it in production. Measure it on a development store during the
pre-submission walk of [`SUBMISSION.md`](SUBMISSION.md) section 4: install, link an
account, then reopen the app and confirm the screen still loads the store name —
and, since the same query now carries it, that the permission block still reports
a state instead of the notice that says it could not be read.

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
