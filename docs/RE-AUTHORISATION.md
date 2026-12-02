# Re-authorisation: widening the permissions of an installed store

Factuarea now publishes back into the store — the catalogue and its prices, the
available stock, the preparation and the shipment of an order with its tracking,
and the refund of an accepted return. Publishing needs permissions that reading
does not, so the set this app asks for went from two to seven.

**A set that widens does not widen the grant of a store that is already
installed.** That is the whole reason this document exists. Nothing about it is
automatic, nothing about it fixes itself with time, and the only person who can
close the gap for a store is the merchant who owns it.

| Section | What it answers |
| --- | --- |
| 1 | Which permissions are added, what each one enables, and who exercises them |
| 2 | Who has to act, and what will not happen by itself |
| 3 | What the merchant sees, in the order they will live it |
| 4 | What stops working meanwhile, and how the platform reports it |
| 5 | How an operator knows which stores re-consented, and why there is no cut-off date |
| 6 | How the widening is reversed, and what does not come back |

---

## 1. What widens, and why

Two read permissions were already there. Five write permissions are new, and each
one exists because a specific thing Factuarea publishes cannot be published
without it.

| Permission | | What it enables, in the merchant's terms |
| --- | --- | --- |
| `read_orders` | already granted | Orders, lines, taxes and refunds reach Factuarea — the material an invoice is made of |
| `read_customers` | already granted | The buyer's name, billing address and tax identifier, which a complete invoice has to show |
| `write_products` | **new** | The catalogue and its prices are published into the store |
| `write_inventory` | **new** | The available stock is published into the store, and the store's locations can be listed so that each warehouse is matched to one |
| `write_merchant_managed_fulfillment_orders` | **new** | For the orders the merchant serves from their own locations, the preparation and the shipment with its tracking are published into the order in the store |
| `write_third_party_fulfillment_orders` | **new** | The same, for the orders an external logistics operator serves from their locations |
| `write_orders` | **new** | The refund of a return the merchant has accepted is published into the order in the store |

The two fulfilment permissions are separated by **who serves the order**, and
their merchant-facing sentences differ on purpose. A merchant who ships from
their own shelves and one who ships through an external operator do not have the
same problem, and one shared sentence would tell each of them about a failure
only the other one has.

### Who exercises them

**This app exercises none of them.** It obtains the token, serves the embedded
settings screen and answers its webhooks; it mutates nothing in the store and is
not going to. The five write permissions are exercised by the **Factuarea backend
connector**, a separate deployment, with the token this app obtains.

That is legitimate rather than a loophole: there is exactly one Shopify
application with two authorisation legs, which is why both legs have to ask for
the same set — see the two-leg table in [`../README.md`](../README.md). It is
also the first question a reviewer asks about a write permission, so the answer
is prepared in [`SUBMISSION.md`](SUBMISSION.md) rather than improvised.

The justification of every permission, with its consumer named, lives next to the
set itself in [`../src/contract/constants.ts`](../src/contract/constants.ts)
(`SCOPE_JUSTIFICATIONS`) and again in
[`PROTECTED-CUSTOMER-DATA.md`](PROTECTED-CUSTOMER-DATA.md) for the reviewer. A
permission without a written justification, or a justification left behind for a
permission no longer requested, fails a gate of this repository.

### Three permissions deliberately not requested

- `write_assigned_fulfillment_orders` — the permission of apps that **are** the
  fulfilment service assigned to a fulfilment order. Factuarea is not one.
- `read_products` — writing products already carries the read the catalogue push
  needs. Asking for it separately would be asking for more than is used, which
  delays a public app's review and frightens the merchant on the install screen.
- `read_locations` — Factuarea lists the store's locations so the merchant can
  match each warehouse to one, and `write_inventory` already carries that read.
  The backend adapter documents it that way after reading Shopify's
  documentation; it has not been observed against a real store.

## 2. Every installed store is affected, and only its merchant can widen its grant

**Every store that installed the app before the widening is affected**, without
exception. Its grant is the two read permissions it accepted at the time, and it
stays that way until its merchant approves more.

Nothing widens it on the merchant's behalf. Not deploying this package, not a
webhook, not a background job, and not the passage of time. Publishing the new
manifest changes what a **new** install asks for; it does not rewrite a grant that
already exists. What widens a grant is the merchant approving it, and there are
two ways they can meet that decision: the approval prompt that Shopify's managed
installation shows the next time they open the app (this manifest sets
`use_legacy_install_flow = false`, which is that mode, and Shopify's documentation
says "merchants are prompted to approve the updated access scopes when they open
your app"), and this app's own re-authorisation link described in section 3. Which
of the two a given store meets first has not been observed against a development
store, and the procedure does not depend on it: both end at a permission screen of
the merchant's own store, and the comparison that reads the result is the same.

So there are two distinct populations from the moment the manifest is published,
and they are described separately in [`INSTALL.md`](INSTALL.md): a merchant
installing now consents to the seven in one screen and has nothing else to do,
and a merchant who already had the app installed has one step in front of them
that nobody can take for them.

**Order of the rollout matters.** This package, with the seven permissions and a
probe that reads the grant, has to be serving **before** the widened manifest
reaches Shopify. A store that re-consents against an app that cannot yet read its
grant gets the old screen back and learns nothing from it. The checklist that
holds that order is section 4 of [`SUBMISSION.md`](SUBMISSION.md).

## 3. What the merchant sees, in the order they will live it

**Two different paths end at Shopify's permission screen, and only one of them is
the ordinary one.** Opening the app from **Apps** loads this app's own settings
screen — that address is the app URL — so a store whose grant is short still
reaches it, and it is there that the merchant is told what is missing and offered
the way to widen it. The authorisation entry point is the other path, and it
forwards to the permission screen with no screen of this app in between. The
ordinary path is steps 1 to 6, the other one is step 7, and step 8 applies to
both.

1. **They open the app** from **Apps** in their Shopify admin, as they always
   have, and this app's settings screen loads. The app URL *is* that screen, so a
   short grant does not keep them out of it; what changes is what it says.
2. **The settings screen says what is missing.** Next to the store and the
   connection there is a block labelled **Permissions**, and with a short grant it
   reads **"Some permissions are missing"** and lists **one sentence per missing
   permission**, in the merchant's own terms and never as a permission identifier
   on its own. For example: *"Your catalogue and its prices are not being
   published into this store."*, *"For the orders you serve from your own
   locations, the preparation and the shipment with its tracking are not being
   published into the order in this store."*, *"The refund of a return you have
   accepted is not being published into the order in this store."* Every sentence
   is in the negative, because while the permission is missing the thing it would
   enable is not happening, and no wording may suggest otherwise.
3. **The action offered is "Authorise this store again"**, with its note said
   before they press rather than after: *"This opens in a new page outside the
   Shopify admin, because Shopify does not allow an authorisation to run inside
   the admin frame. Pressing it changes nothing on this screen: the permissions
   are read again the next time this screen loads."* The destination is the store
   the verified session token asserts, never a store named in the request.
4. **Pressing it takes them to Shopify's permission screen.** The action leaves
   the admin frame for this app's authorisation entry point, which normalises the
   store domain, mints a single-use state and redirects straight on: nothing of
   this app's own is served in between, and no stored record is read or written on
   the way. The screen lists the seven permissions and belongs to their store, so
   it requires them to be signed in to that store's admin and nowhere else.
   **Re-authorising is free.** This app charges nothing, sells nothing and has
   nothing to upgrade inside Shopify; the commercial boundary is Factuarea, on its
   own site.
5. **They approve and land back in the app**, inside their own admin, and the
   **Permissions** block now reads **"All permissions granted"** and says so
   plainly: *"This store has granted every permission Factuarea asks for. There is
   nothing pending here, and nothing is being held back for a missing
   permission."* Saying it is the point — silence would leave the merchant unable
   to tell whether something is still pending.
6. **If they come back with a grant that is still short** — they declined, they
   closed the permission screen half way, or the authorisation happened in another
   tab — the block goes on reading **"Some permissions are missing"**, with the
   sentence of each permission that is still missing. **The press by itself turned
   nothing green**: the state is read again on the next load, and that is
   deliberate — marking the permissions as granted on the press is the cheap lie
   that produces the expensive support ticket.
7. **The other path is a launch that arrives at the authorisation entry point
   already signed by Shopify** — a reinstall, or a launch Shopify directs there.
   Then the app checks the grant before serving anything: it probes the stored
   credential with the single query it already sent, which now also asks which
   permissions the store has granted
   ([`../src/admin/documents.ts`](../src/admin/documents.ts)). A grant that does
   not cover the declared set is treated exactly like a revoked credential — the
   browser is sent to the store's permission screen and no screen of this app is
   shown first, which is the same rule that governs a first install.
8. **If Shopify does not answer the question**, the screen says so instead of
   guessing: *"Shopify did not answer when this screen asked which permissions
   this store has granted, so the permission state is not shown. It is left out
   rather than guessed, and nothing else on this screen is affected. Reload to
   try again."* An unreadable grant is not "all granted" and it is not "something
   is missing" either.

## 4. What stops while the grant is short

**The outbound lane towards that store is inert.** Nothing Factuarea would
publish into the store is published: not the catalogue, not the prices, not the
stock, not the preparation, not the shipment with its tracking, not the refund of
an accepted return.

**The platform reports it as a permanent failure attributed to a permission, not
as a transient outage.** Before emitting each mutation, the Factuarea backend
reads the permissions the store granted and refuses when the one that mutation
requires is absent. The refusal is typed, it names the missing permission, and it
gives re-authorising the application as the next step. It is **not** retried and
**not** backed off, because no number of retries can supply a permission the
store never granted: eight attempts against a store that will refuse all eight
are noise in the record and a delay in finding out what is actually wrong.

**The reading direction keeps working.** A store installed under the old set
granted the two read permissions and still has them, so its paid orders keep
becoming invoices in Factuarea exactly as before. What stops is publishing back
into the store, and only that.

**The merchant is not left looking at a screen that says everything is fine.**
The settings screen of a store whose grant is short reads "Some permissions are
missing", names every permission that is, says what each one stops, and offers the
way to widen it — steps 1 to 3 above. A launch that arrives at the authorisation
entry point instead never gets as far as a screen: the probe of step 7 forwards it
to Shopify's permission screen.

## 5. The operator's side

### This app does not know which stores re-consented, and that is a decision

The granted set is **not persisted here**. It is read in the query this app
already sent and discarded. The record per store stays at four fields — the store
domain, the encrypted access token and the two timestamps — and that is what
[`DATA-RETENTION.md`](DATA-RETENTION.md) and the Level 2 dossier describe. A
fifth field would change what this app has to answer to a data request, what the
dossier has to defend and what a deletion notice has to delete, in exchange for
saving no network call at all.

So there is no column, no report and no screen in **this** package that lists who
re-consented, and inventing one would mean reversing that decision.

### Where the answer actually lives

**The Factuarea backend stores the granted set next to the credential its own leg
obtained**, in `integration_credentials.token_scope`. The rows of the `shopify`
provider whose stored grant carries the five write permissions are the stores
that re-consented. The rows carrying only the two read permissions are NOT all
stores that have not: since 2026-12-01 the backend leg asks only for the
permissions of the lanes the merchant's Factuarea account has, so an account that
invoices the store's orders and has none of the ERP modules (warehouses,
fulfilment, returns) holds the two reads by design, and nothing is waiting for it.
Only a read-only row whose account HAS those modules is a store that has not
re-consented. That column, read together with the account's modules, is the
inventory, and it is the one the reversal procedure of section 6 also uses to
decide who has to be written to.

Two details of the stored value, so that nobody misreads it. Shopify may answer
with a list that carries a write permission and not the read permission it
includes (`write_orders` without `read_orders`), and a row shaped like that is a
complete grant. And the backend's own comparison, which this repository does not
control, reads that value by exact name.

**The second signal is per store and arrives without being asked for**: the typed
permanent failure of the outbound lane names the store and the permission that is
missing. A store that shows up there is a store that has not re-consented yet.

### Why there is no cut-off date, and why one would not help

Nothing switches over on a date. Each store's grant is read on that store's own
next launch, and the widening reaches it then — days or months after the
manifest was published, depending on when its merchant next opens the app.

A cut-off date would be a date on which nobody can do anything useful. This app
cannot widen a grant on a merchant's behalf, so the date could not close the gap;
and turning something off on that date would punish a merchant for a step only
they can take. The cost of waiting is already paid by the store that waits, by
nobody else and with nothing hidden: its outbound lane is inert, it says so on
the screen, and the backend says so with a typed failure that names the
permission.

What an operator does instead is read the two signals above and talk to a store
that stays short long enough to matter.

## 6. Reversing the widening

This is the English summary of the change's own reversal procedure. It is not a
database rollback: this work creates no table and has no migration. What it
leaves behind is a decision that merchants have already been shown.

### The order, which is the inverse of the rollout

1. **Stop the outbound emission towards Shopify**, if it was on. That is a lever
   of the Factuarea backend, not of this package. Reverting permissions while
   emission is live turns every delivery into a permanent permission failure at
   once, in every store's record at the same time.
2. **Revert the declarations in one commit**, exactly as they were widened: the
   `[access_scopes]` block of [`../shopify.app.toml`](../shopify.app.toml),
   `REQUESTED_SCOPES` and its justification table in
   [`../src/contract/constants.ts`](../src/contract/constants.ts), and the
   connector constant in the Factuarea monorepo — together with the pieces of
   that monorepo which repeat the set as a literal, the local double and the
   tests that assert it. `npm run check:manifest` is what proves the revert was
   complete: reverting two of the three leaves it red, which is exactly what is
   wanted. `npm run check:scope-justification` catches a justification left
   behind for a permission no longer requested.
3. **Publish the reverted manifest** with Shopify's own tooling. A human task.
   Until it is done, a new install still sees seven permissions.
4. **Deploy this package reverted.** No store falls out of the settings screen:
   the comparison accepts a grant **wider** than the declared set, so a store
   that already re-consented still passes it.
5. **Deploy the Factuarea monorepo reverted**, so that both authorisation legs
   ask for the same set again.

### What does not come back

- **A store that already re-consented keeps the wider grant.** Shopify does not
  withdraw a permission because an app stopped asking for it. It is harmless —
  nothing exercises it once the connector is back on its read documents — but it
  is there, and a merchant who looks will see an app holding more than its
  settings screen declares.
- **What the outbound lane already published stays published.** Products, stock,
  fulfilments with their tracking and refunds are objects of the merchant's own
  store. Reverting this does not un-publish them; that belongs to the reversal of
  whatever published them.
- **A published App Store version is not withdrawn.** Another one is published,
  on a calendar Shopify sets.
- **The impression.** The merchant already saw a screen asking for write
  permissions. Going back without saying anything leaves them with a question and
  nobody with a prepared answer.

### What not to do

- **Do not delete store sessions to "clean up".** A deleted session makes the
  merchant authorise again for no reason, and the reversal does not need it: a
  wider grant is accepted by definition.
- **Do not uninstall the app from any store.** It is destructive for the merchant
  and reverses nothing this work did.
- **Do not revert only the manifest.** That leaves the connector asking for seven
  permissions against an application that declares two, so the merchant consents
  twice and nothing is fixed.
- **Do not edit the stored grant by hand.** It is the reflection of what Shopify
  granted; rewriting it produces a lane that believes it holds a permission it
  does not, which is worse than not holding it.

### Who has to be told

The stores to write to are exactly the ones identified in section 5: those whose
stored grant carries any of the five write permissions. For each one, say that
the widened permissions are no longer used and that they can review them in their
own admin, and say what stops being published into their store if anything was
being published. **Ask nothing of them.** Revoking a permission from their own
admin is their decision, and in the middle of a reversal it is noise rather than
help.
