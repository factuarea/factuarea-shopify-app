# Submission runbook — the two reviews

Getting this app in front of merchants takes **two separate approvals**, granted by
two different processes, on two calendars neither of which is ours:

| | What it approves | Consequence of not having it |
| --- | --- | --- |
| **1. App Store review** | The app itself: that it may be listed and installed | Nobody can install it |
| **2. Protected Customer Data, Level 2** | That this application may read the buyer's name, address, email and phone | The app installs and looks fine, and the buyer fields come back `null` with HTTP 200 — so Factuarea cannot issue a legal invoice and nothing reports an error |

Read section 1 before anything else. It is the part no workflow does for you, and
the part that decides how long the first release takes.

---

## 1. Read this first: what is manual, and why it is not a task

Four things stand between a green repository and a listed app, and **none of them
is a task of this change**:

| Step | Who does it |
| --- | --- |
| Registering the application in the Shopify Partner Dashboard | A maintainer |
| Provisioning the domain, the certificate and the runtime the app is served from | A maintainer |
| Submitting each of the two reviews | A maintainer |
| Reviewing them | Shopify, on its own schedule |
| Publishing the listing once approved | A maintainer |
| **Publishing the version whose permission set widened to seven** | A maintainer |
| **Re-submitting the Protected Customer Data dossier, if Shopify asks for it again** | A maintainer, once Shopify says so |

The last two arrived with the widening of the permission set, and they are human
tasks for the same reason as the rest: **no file in this repository can perform
them and no command can prove they happened.** Two things are worth stating
plainly about them, because both are easy to assume.

**No calendar is promised for either.** Publishing the widened version puts it
back in a queue whose length nobody here sets. Whether widening a permission set
that adds **no** personal data reopens the Level 2 approval is not written down
anywhere that binds Shopify: the dossier is updated regardless, and if a
re-review is asked for it is answered, but nothing in this repository can predict
it and nothing here should pretend to.

**The order around them is not free.** The package has to be deployed before the
manifest is published, and the installed base is affected the moment it is — see
section 4 and [`RE-AUTHORISATION.md`](RE-AUTHORISATION.md).

They are excluded on purpose, and the reason is one sentence: **none of them is
verifiable by whoever would carry it out.** A task that says "register the app" is
finished when somebody says it is; a task that says "submit for review" is finished
when somebody clicks a button in an account this repository has no access to; a
task that says "publish the listing" depends on an approval that may not have
arrived. Writing them as tasks would produce checkboxes whose only evidence is the
word of the person ticking them, next to a suite of gates whose evidence is a
command anybody can re-run. Mixing those two kinds of claim in one list degrades
the second kind.

So they are described here, in a runbook, and executed by a person who reads it.

The hosting has a second reason for being here rather than in the task list, and it
is measured: the deployment script of the Factuarea monorepo deploys the monorepo.
It knows nothing about a sibling repository, and extending it would mean editing
the monorepo, which this package is not allowed to do. What this repository ships
is the container image, the documented environment and this runbook. See
[`LIMITATIONS.md`](LIMITATIONS.md).

## 2. Which review first, and can they overlap

Request them in this order, and do not wait for the first to finish before
preparing the second:

1. **Protected Customer Data, Level 2** is requested from the application's API
   access settings in the Partner Dashboard. It can be requested before the app is
   listed, and it should be: it is the one whose evidence takes work to assemble,
   and the dossier it asks for is already written in this repository.
2. **The App Store review** is the submission of the listing.

They are independent approvals. An app can pass the App Store review and still
return `null` buyer fields because the data approval is missing, which is the
failure mode worth naming out loud: **everything looks like it works.** The install
succeeds, the screen loads, the webhooks answer, and the invoices are wrong or
absent. No status code anywhere says why.

---

## 3. What the App Store reviewers test explicitly

Four things, plus one question that the widened permission set brings with it.
Each of the four is a property of this repository rather than a promise, and each
is stated below with what proves it, so that a rejection can be checked against a
command instead of against a memory. The question is section 3.5, and it is not
tested by anybody — it is asked, and the cost of not having answered it before it
is asked is a review round.

### 3.1 The authorisation is the first thing that happens — including on a reinstall

The reviewer installs the app and expects Shopify's permission screen immediately.
Anything served before it — a sign-in page, a sign-up form, a welcome screen, a
check for whether an account exists — is a rejection. They then **uninstall and
reinstall**, and expect the same thing again.

*What holds it:* the install entry point verifies the launch signature, normalises
the shop domain, mints a single-use state and answers with the redirect, with
nothing of its own before it. Two independent paths cover the reinstall: the
uninstall notice deletes the store session, and — because that notice can be lost,
retried and expired — the entry point revalidates a stored credential before
serving anything and authorises again when it does not hold — and it does the same
when the credential is alive but the permissions granted no longer cover what the
app declares. It is
[`src/oauth/installEntry.ts`](../src/oauth/installEntry.ts), asserted by
`test/installEntry.test.ts`, which walks every path this entry point answers on:
the install, the reinstall through each of the two paths, a launch whose signature
does not verify, a short grant, and an arrival the merchant started — and asserts
on each of them that the answer is a redirect or a rejection with an empty body,
never a screen of this app's own.

### 3.2 The app loads embedded in the Shopify admin

The reviewer opens the app from the admin and expects it to render inside the
frame. A blank panel is a rejection, and the usual cause of a blank panel is a
legacy frame-blocking header contradicting the framing directive.

*What holds it:* [`src/http/securityHeaders.ts`](../src/http/securityHeaders.ts)
emits exactly four headers, and the framing directive names **that store** and the
Shopify admin — never a wildcard, and never alongside the legacy header, which is
not emitted at all. [`test/securityHeaders.test.ts`](../test/securityHeaders.test.ts)
asserts both directions, and the gate was demonstrated red by mutation: injecting
the legacy header breaks two tests.

The screen itself is authenticated by the App Bridge session token rather than by a
cookie, so it keeps working in browsers that block third-party cookies inside a
frame — where a cookie session fails intermittently, which is the worst possible
failure to hit during a review.

### 3.3 Not one call in the legacy Admin API style

The reviewer checks that a public app talks to the Admin API through its single
query interface. One legacy-style resource call is a rejection.

*What holds it:*
[`scripts/check-legacy-admin-calls.mjs`](../scripts/check-legacy-admin-calls.mjs),
run by `npm run check:legacy-calls` and by `npm run verify`. It sweeps `src/` with
its own lexer — comments and regular-expression literals skipped, only string and
template literals inspected — and matches the **shape of the path** rather than the
word, so the files that name the legacy style in order to prohibit it do not turn
it red. The single permitted path is excepted by name. It exits 0 clean, 1 on
findings and **2 when it could not run at all**: "I cannot see it" is never
reported as "it is clean". Its two self-check fixtures live in
[`test/fixtures/legacy-admin-calls/`](../test/fixtures/legacy-admin-calls/) and
[`test/checkLegacyAdminCalls.test.ts`](../test/checkLegacyAdminCalls.test.ts)
points it at both.

### 3.4 The three compliance webhooks answer exactly 401 to a bad signature

The reviewer hits `customers/data_request`, `customers/redact` and `shop/redact`
with a **deliberately wrong signature** and expects **401** from each. Not 403, not
404, not 422, and not a redirect to a sign-in page.

*What holds it:* the status is frozen as `STATUS.complianceWebhookRejected` in
[`src/contract/constants.ts`](../src/contract/constants.ts) and produced by this
app's own guard, so it is never a decision made by a framework or by a generic
authentication layer whose rejection code changes with an upgrade. The three
receivers share one guard that reads the raw body and verifies the signature before
any handler runs. It is
[`src/webhooks/complianceGuard.ts`](../src/webhooks/complianceGuard.ts).

The tests assert **both directions** — a bad signature gives exactly 401, a good one
gives 2xx with its effect — and one more thing that matters more than the code: that
the contents of the store are **identical** before and after a rejected request.
"It answered the right status" is not what has to be demonstrated; "it did nothing"
is.

Two failure modes worth knowing, because both look like a wrong status code:

- **A 404 reads as a failure.** If the manifest points a compliance topic at an
  address the router does not serve, Shopify calls it, gets 404, and the reviewer
  records that the endpoint does not answer 401 — because a 404 is not a 401. The
  [manifest gate](../scripts/check-app-manifest.mjs) exists for exactly this and
  compares **every** declared address against the frozen routes, in both
  directions — a topic the manifest declares that the code does not serve is as
  broken as the reverse.
- **A parsed body breaks the signature.** The digest is computed over the raw bytes.
  Any middleware that parses the body first destroys them, and the signature then
  fails to verify without producing any error at all. The raw body reader
  ([`src/webhooks/rawBody.ts`](../src/webhooks/rawBody.ts)) is a single piece the
  router uses before anything else parses anything.

### 3.5 Why an app that mutates nothing asks for five write permissions

This is not one of the four above. Nobody hits an endpoint to check it. It is the
question a reviewer forms while reading the permission list, and it comes back as
a round when the submission does not answer it first.

**The question, as a reviewer would put it.** The app requests `write_products`,
`write_inventory`, `write_merchant_managed_fulfillment_orders`,
`write_third_party_fulfillment_orders` and `write_orders`. Nothing in the
submitted code writes a product, a stock level, a fulfilment or a refund. A
public app asking for permissions it does not use is the classic finding, and on
the face of it this is one.

**The answer, in the order it should be given.**

1. **There is exactly one Shopify application, and it has two authorisation
   legs.** One client id, one client secret, two registered callback URLs: this
   app's, and the Factuarea backend's. Both legs authorise the **same**
   application against the **same** store, which is why the declared set has to
   be the same on both sides — a set that differs shows the merchant a second
   consent screen, and in the write direction it leaves the backend holding a
   credential that cannot publish what it was asked to publish. The app's leg
   always asks for all seven; the backend's leg asks for the part of that set the
   merchant's Factuarea account uses (the two reads when the account only
   invoices the store's orders), and never for anything outside it, so Shopify
   has nothing new to ask on the second leg.
2. **The leg that submits is not the leg that writes.** This app obtains the
   token, serves the embedded settings screen and answers its five webhooks. Its
   entire use of the Admin API is a single query per screen load
   ([`../src/admin/documents.ts`](../src/admin/documents.ts)) which asks for the
   store's name, its permanent domain and which permissions the store has
   granted. The inventory of documents this app sends has one element, and it is
   enumerable in one place precisely so that this claim can be checked rather
   than believed.
3. **The Factuarea backend connector is what exercises them**, from its own
   deployment, with the token this application obtains: publishing the catalogue
   and its prices, publishing available stock, publishing the preparation and the
   shipment with its tracking for orders the merchant serves from their own
   locations, the same for orders assigned to an external logistics operator, and
   publishing the refund of an accepted return. One permission per one of those
   things, and no permission without one.
4. **Each permission has its reason and its consumer written down in two
   places**, on purpose, because the two have different readers: next to the set
   itself in [`../src/contract/constants.ts`](../src/contract/constants.ts)
   (`SCOPE_JUSTIFICATIONS`), read by whoever writes code, and in
   [`PROTECTED-CUSTOMER-DATA.md`](PROTECTED-CUSTOMER-DATA.md), read by whoever
   reviews. A gate of this repository
   ([`../scripts/check-scope-justification.mjs`](../scripts/check-scope-justification.mjs))
   fails on a requested permission with no justification and on a justification
   left behind for a permission that is no longer requested.
5. **Three permissions were deliberately not requested**, and saying so is
   part of the answer: `write_assigned_fulfillment_orders`, because it is the
   permission of apps that **are** the assigned fulfilment service and Factuarea
   is not one; `read_products`, because writing products already carries the
   read the catalogue push needs; and `read_locations`, because `write_inventory`
   already carries the read of the store's locations that the warehouse mapping
   uses.

**What not to answer.** Do not say the app "may write in the future". It does not
and it is not going to; the future tense turns a precise arrangement into a
vague intention and invites a follow-up. Do not offer to reduce the set either:
each write permission is required by exactly one thing Factuarea publishes, and
dropping one leaves that one thing permanently unpublished for every store,
after the whole installed base has already been asked to consent once.

If the reviewer asks for a demonstration of the use, the honest answer is that
the use lives in another deployment of the same application and can be shown
there. That risk is declared rather than hidden: it is the one part of this
section nothing in this repository can settle by itself.

---

## 4. Before submitting the App Store review

- [ ] **`npm run verify` is green**, all of it, on a clean checkout with `npm ci`.
- [ ] **Every gate has been seen failing.** Run each one against its self-check
      fixtures and confirm the one that must fail does. A gate green over a clean
      repository proves nothing about whether it can go red.
- [ ] **The container image contains what it should and nothing else.** Build it and
      look inside: the compiled application and its runtime needs, and no `test/`,
      no `scripts/`, no `docs/`, no environment file.
- [ ] **The app runs on its public HTTPS address with a valid certificate**, and the
      four review paths have been walked by hand against it: install, reinstall,
      embedded load with a session token, and a bad-signature hit on each of the
      three compliance receivers returning exactly 401.
- [ ] **The manifest and the code agree.**
      [`scripts/check-app-manifest.mjs`](../scripts/check-app-manifest.mjs)
      (`npm run check:manifest`) compares the requested permissions, the pinned API
      version and the address of **every** declared webhook topic — the three
      compliance ones and the two application-lifecycle ones alike — in both
      directions, exactly as section 3.4 says. A clean run prints what it checked:
      *"7 points checked (requested permissions, Admin API version, 5 webhook
      addresses)"*. It also fails when the manifest is missing or unreadable, rather
      than passing over a reference it cannot see.
- [ ] **Seven permissions are requested, and every one of them is justified in
      writing.** Two read and five write.
      [`scripts/check-scope-justification.mjs`](../scripts/check-scope-justification.mjs)
      (`npm run check:scope-justification`) fails on a permission with no written
      reason and on a reason left behind for a permission no longer requested.
      Asking for more than is used still delays a public app's review and still
      frightens the merchant on the install screen, which is why
      `write_assigned_fulfillment_orders`, `read_products` and `read_locations`
      are deliberately absent. The answer to give when the reviewer asks about the five write ones
      is section 3.5, and it goes in the submission notes before they ask.
- [ ] **The manifest published to Shopify declares all seven permissions**, in the
      same order as `REQUESTED_SCOPES`. `npm run check:manifest` proves the file
      in this repository agrees with the constants; what it cannot see is whether
      the version that Shopify holds was actually pushed. Publishing it is a step
      somebody takes — `shopify app deploy`, from a checkout whose
      `shopify.app.toml` carries the real `client_id`, `application_url` and
      redirect URLs, which creates an app version and releases it unless told not
      to — and until it is taken a new install still consents to the old set while
      the backend asks for more than that set holds — the merchant then consents
      twice.
- [ ] **This package is deployed BEFORE the widened manifest is published.** The
      order is not interchangeable: a store that re-consents against a deployment
      that cannot yet read its grant gets the previous screen back and learns
      nothing from it. Deploy, confirm the settings screen shows the
      **Permissions** block, and only then publish the manifest.
- [ ] **The Level 2 dossier has been updated for the widened set**, with every
      permission enumerated, its reason and **who exercises it** — the reviewer's
      question about a write permission is precisely that one.
      [`PROTECTED-CUSTOMER-DATA.md`](PROTECTED-CUSTOMER-DATA.md), checked by
      `npm run check:dossier`.
- [ ] **[`RE-AUTHORISATION.md`](RE-AUTHORISATION.md) has been read by whoever is
      publishing**, because the installed base is affected from the moment the
      manifest goes out and only each merchant can widen their own store's grant.
- [ ] **The app is free and gates nothing behind a payment.** No Shopify billing
      call, no plan check inside the app, no feature unlocked by a licence key. The
      commercial boundary is Factuarea, on its own site.
      [`scripts/check-no-paywall.mjs`](../scripts/check-no-paywall.mjs)
      (`npm run check:no-paywall`, and the ninth link of `npm run verify`) enforces
      it over the code and over the manifest. The listing price itself is set in
      the Partner Dashboard, which no file in this repository can read: that part
      is this checklist item and not the gate.
- [ ] **The listing content is ready** — see section 6.
- [ ] **The privacy policy is published** at a public address, and the listing links
      to it. Its text is [`PRIVACY-POLICY.md`](PRIVACY-POLICY.md).
- [ ] **A development store is ready for the reviewer** with the app installed and a
      Factuarea account linked, so that the reviewer sees the linked state rather
      than an empty one. Include the credentials in the submission notes.
- [ ] **The submission notes explain the two-leg authorisation in one paragraph.**
      A reviewer who sees a second authorisation starting from inside the app and
      leaving the admin will ask about it. Answering before they ask costs a
      paragraph; answering after costs a round.

## 5. Before requesting Protected Customer Data, Level 2

This is the request that decides whether the buyer's name, address and email come
back at all. The dossier that answers it is
[`PROTECTED-CUSTOMER-DATA.md`](PROTECTED-CUSTOMER-DATA.md), and it is written to be
**copied, not composed under pressure**: its last section holds the questionnaire
with a prepared answer for every item.

- [ ] **The dossier covers its seven points** and each one points at the guarantee
      in this repository that holds it, rather than at a sentence. The gate
      ([`scripts/check-protected-data-dossier.mjs`](../scripts/check-protected-data-dossier.mjs),
      `npm run check:dossier`) names any section that is missing, and fails too on a
      section that asserts something without linking the guarantee behind it.
- [ ] **The data minimisation answer is the measurable one.** This app stores four
      fields per store and no buyer personal data of any kind, and
      [`scripts/check-no-buyer-pii.mjs`](../scripts/check-no-buyer-pii.mjs)
      (`npm run check:no-buyer-pii`) is what makes that a fact rather than a claim:
      it sweeps what is persisted and what is logged for buyer fields, and it fails
      if a fifth field is added to the store session.
- [ ] **The retention period is a number with deletion behind it.**
      `SESSION_RETENTION_DAYS` in
      [`src/sessions/retention.ts`](../src/sessions/retention.ts), with
      `purgeExpiredSessions` running against it. [`DATA-RETENTION.md`](DATA-RETENTION.md)
      cites the constant instead of restating it, so the document cannot drift from
      the code.
- [ ] **Encryption at rest and in transit** are both demonstrable: the access token
      is encrypted before it reaches disk
      ([`src/sessions/encryption.ts`](../src/sessions/encryption.ts)), the key lives
      in the environment and never in the store, and every outbound call is HTTPS,
      with a `production` configuration that refuses to start otherwise.
- [ ] **Test and production are separated**, and the check is real:
      [`src/config/env.ts`](../src/config/env.ts) refuses a configuration that mixes
      them and names the key that is wrong.
- [ ] **Staff access limits and the access log** are declared in
      [`STAFF-ACCESS.md`](STAFF-ACCESS.md), including what is *not* recorded — the
      accessed datum itself.
- [ ] **The incident response policy** is in
      [`INCIDENT-RESPONSE.md`](INCIDENT-RESPONSE.md): detection, who decides, how
      quickly and to whom notification goes, and what happens to store credentials
      afterwards.
- [ ] **Be explicit about who reads what.** This app requests the permission; the
      Factuarea backend connector is what reads the buyer fields, and it is a
      separate deployment with its own protections. Saying so plainly is better than
      letting the reviewer discover a second system halfway through.
- [ ] **The minimisation section enumerates all seven permissions with their
      consumer**, including the five write ones this app obtains and never
      exercises. A permission listed without saying who exercises it is the gap
      this section exists to close, and the widened set is where that question
      actually gets asked. Section 3.5 is the same answer in the App Store
      reviewer's vocabulary.
- [ ] **The widening adds no personal data, and the dossier says so.** The five
      write permissions act on products, stock, fulfilment orders and refunds —
      none of them a buyer field — and what this app persists per store did not
      grow: four fields, with the granted permission set read and discarded rather
      than stored. `npm run check:no-buyer-pii` is what keeps that a fact.
      Whether this update reopens the Level 2 approval is Shopify's to decide; it
      is a human task with no promised calendar, declared in section 1.

## 6. The listing

The listing is read before the app is installed, and by a reviewer who reads
English. Write it in English — see [`ENGLISH-ONLY.md`](ENGLISH-ONLY.md) — and make
these four things unmissable, because every one of them is a question that comes
back as a review round when it is left implicit:

1. **What the app does and what it does not.** It authorises the store and links it
   to Factuarea. Factuarea issues the invoices. A merchant who expects invoicing to
   start with the install alone will report the app as broken.
2. **That a Factuarea account is required**, that it is contracted on the Factuarea
   site, and that the app itself charges nothing.
3. **What data is used and by whom.** The seven permissions, what each is for,
   which deployment exercises it, and the fact that this app stores no buyer
   personal data and mutates nothing in the store itself.
4. **A link to the published privacy policy.**

## 7. What to do about a rejection

The rejection names a finding. Answer that finding literally.

1. **Re-read the finding word for word** before writing anything. Most second rounds
   are caused by an answer that addressed what the reviewer meant rather than what
   they wrote.
2. **Reproduce it.** All four of the things in section 3 are reproducible locally.
   If the finding is one of them and the corresponding gate is green, the gate is
   the thing to look at first: a gate that passes over a real defect is looking at
   the wrong thing, and finding that out is worth more than the fix.
3. **Change the code, not the argument.** A finding that comes back a second time
   restarts the queue, and the queue is the expensive part.
4. **Add the case to the suite.** Whatever the reviewer found by hand is something
   that can go red on its own next time. A rejection that leaves no test behind will
   be found again by the next reviewer.
5. **Re-run `npm run verify` in full and rebuild the image** before resubmitting.

If the rejection is about the buyer data coming back empty rather than about the
app, it is not an App Store finding at all: it is the Level 2 approval, and section
5 is the answer.

## 8. After approval

- Publish the listing.
- Release the connector side in Factuarea. Until the `shopify` provider is released
  there, a merchant who installs early authorises the store, sees the screen and
  gets a clear message when linking the account — they do not get half-invoiced.
- Walk one real store end to end: install, authorise, link, and confirm that a paid
  order becomes an invoice in Factuarea.

## 9. Reversing

- **Unlisting the app does not uninstall it.** Stores that already installed it keep
  it, and keep working.
- **The real erasure is the `shop/redact` notice**, which deletes the store session,
  the credential and every trace of that store from this app.
- Neither action touches an invoice already issued in Factuarea. Those are legal
  documents and are not this app's to remove.
