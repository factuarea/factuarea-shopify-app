# Installing the app, from the merchant's side

What a merchant actually does, in order, and what the app says at every point.

It matters that this is written down twice — once here for the person doing it,
once in [`SUBMISSION.md`](SUBMISSION.md) for the reviewer who will do exactly the
same walk and check that nothing appears out of order. The two documents describe
the same journey; this one explains it, that one tests it.

---

## Before you start

You need:

- a Shopify store, and permission on it to install an app;
- a Factuarea account, **eventually**. You do not need one to install the app or
  to authorise the store. You need one for step 3, which is where invoicing
  actually becomes possible.

You do not need an access token, an API key, a signing secret or anything you have
to copy from one screen to another. Shopify no longer offers the pre-generated
token flow for new apps, and this app never asks for one.

---

## Step 1 — Install

Install the app from its Shopify App Store listing, or from the install link a
Partner shares with you.

## Step 2 — Authorise the store

**The permission screen is the first thing you see.** Not a sign-in page, not a
sign-up form, not a welcome tour, not a question about whether you already have a
Factuarea account. The app checks the signature of Shopify's launch request and
answers with the redirect, and it serves nothing of its own before that.

The screen asks for seven permissions: two to **read** what an invoice is made
of, and five to **publish** back into your store.

| Permission | What it is for |
| --- | --- |
| `read_orders` | Orders, lines, taxes and refunds — the material an invoice is made of |
| `read_customers` | The buyer's name, billing address and tax identifier, which a legal invoice requires and which Shopify returns empty without this permission |
| `write_products` | Publishing your catalogue and its prices into this store, so that what you sell and what it costs are kept in step with Factuarea |
| `write_inventory` | Publishing your available stock into this store, and listing this store's locations so that each of your warehouses can be matched to one |
| `write_merchant_managed_fulfillment_orders` | For **the orders you serve yourself**, from your own locations: publishing the preparation and the shipment, with its tracking, into the order in this store |
| `write_third_party_fulfillment_orders` | The same, for **the orders an external logistics operator serves** from their locations. It is a separate permission because Shopify treats those two cases as different things, and a store that only ever ships one way still grants both |
| `write_orders` | Publishing the refund of a return you have accepted into the order in this store |

The two fulfilment permissions differ by **who physically serves the order**, not
by what is published. If you ship everything from your own shelves, the second
one never does anything; if you use an external operator for part of your orders,
without it those orders never show their shipment in your store.

**This app itself changes nothing in your store.** It obtains the permission and
serves the settings screen; Factuarea is what publishes, from its own deployment,
with the access this permission screen grants. It is one Shopify application with
two authorisations, which is why the list you approve here and the list Factuarea
asks for are the same list.

Approve, and Shopify returns you to the app inside your store's admin.

### Installing now, or installed before?

These are two different journeys, and which one you are on decides whether there
is anything for you to do.

**Installing now.** Everything above happens once, in one screen: you approve the
seven permissions and there is nothing else. Nothing in this section applies to
you again.

**Already installed.** If you installed this app when it asked for two
permissions, **your store still grants two.** Shopify does not widen a grant
because an app started asking for more, and nothing widens it in the background:
not a new version, not a notice, not waiting. What happens instead is that the
next time you open the app from **Apps**, its settings screen tells you: the
**Permissions** block reads "Some permissions are missing", lists what each one is
stopping, and offers **"Authorise this store again"** — which takes you to your
store's permission screen, the same screen as above, with the seven. The app also
takes you straight there, without its own screen in between, when a launch goes
through its authorisation entry point rather than to the settings screen — a
reinstall is the ordinary case.
Approving there is the whole of it. Until you do, the reading half keeps working
exactly as it did, and nothing is published back into your store.
[`RE-AUTHORISATION.md`](RE-AUTHORISATION.md) is the same story told in full,
including what your settings screen says about it.

**If you have installed this app before and removed it**, this step happens again
exactly as written. A previous session is never reused: the uninstall notice
deletes it, and if that notice never arrived the app revalidates the stored
credential before serving anything and authorises again when it does not hold —
and it does the same when the credential is fine but the permissions granted no
longer cover what the app asks for.

## Step 3 — Link your Factuarea account

Open the app from **Apps** in your Shopify admin. You land on its settings screen,
embedded in the admin.

The screen shows one action: link a Factuarea account. Pressing it opens
Factuarea's own authorisation in a **new top-level page**, outside the Shopify
admin frame. That is not a rough edge; Shopify does not allow an authorisation to
run inside the frame, and the destination needs you signed in to Factuarea, which
also cannot happen inside it.

There you sign in to Factuarea — or create an account, if you do not have one yet —
and approve the connection. Because the app is already installed with those same
seven permissions, Shopify does not ask you to consent a second time: you see a
redirect, not another decision. If your store still grants the old two, this is
where you would be asked twice — which is why the app sends you to widen the
grant first, in step 2.

**When it finishes you land back in Factuarea, not in the Shopify admin.** Go back
to the admin and reopen the app; the screen then shows the connection. Why it
works that way, and what would have to change for it not to, is in
[`LIMITATIONS.md`](LIMITATIONS.md).

## Step 4 — Configure the invoicing in Factuarea

Everything about *how* your orders become invoices — the invoice series, the
threshold below which an order is invoiced as a simplified invoice, whether a tax
identifier is required, whether prices already include tax, whether paid orders
are invoiced automatically, whether the invoice is emailed to the buyer — is a
Factuarea setting, and it lives in Factuarea. This app has no settings of its own
to get wrong.

---

## What the settings screen shows

Three blocks: which store it is serving, the state of the **connection** to
Factuarea, and the state of the **permissions** your store has granted.

The permissions block says either **"All permissions granted"** — nothing pending
and nothing held back — or **"Some permissions are missing"**, and in that case it
lists, one line each, what is not being published while each one is missing, and
offers **"Authorise this store again"**. That action opens a new page outside the
Shopify admin, because Shopify does not allow an authorisation to run inside the
admin frame, and pressing it changes nothing on the screen itself: the
permissions are read again the next time the screen loads. Re-authorising is
free, and it asks nothing of you beyond accepting the permissions Shopify shows
you. If Shopify does not answer the question at all, the screen says so rather
than guessing in either direction.

The rest of this section is the **connection** block.

### The four states of the connection

The connection is always in exactly one of four states, and the screen says
which. It never claims that invoicing is running when it does not know that it
is.

#### 1. Store authorised, account not linked

You have installed the app and approved the permissions, and no Factuarea account
is connected yet.

The screen says so and gives you the next step: link a Factuarea account. It does
**not** say that anything is being invoiced, because nothing is. This is the state
you are in immediately after step 2.

#### 2. Account link started, not yet confirmed

You have pressed the link action and the new page has opened. From this app's side
that is all that is known: it started something in another system and has not been
told how it ended.

So the screen says exactly that — waiting for confirmation — and offers you the
way to find out, which is to finish the link and reopen the app. It does not turn
green on the press.

The alternative was to mark the account as linked the moment the action was
pressed. That is the cheap lie that produces the expensive support ticket: you
would read "connected", nothing would be invoiced, and there would be no way for
you to work out why.

#### 3. Store authorised, account linked

Factuarea has confirmed the connection. The screen says which account is linked
and that invoicing is set up on the Factuarea side.

#### 4. Account linked, plan without the integrations module

**One more thing has to be true before invoices actually appear**, and this is the
state the screen shows when it is not: the linked Factuarea account needs a plan
that includes the integrations module. An account without it is a real, correctly
linked account — it simply cannot run the connector yet. The screen says so, says
that no order is being invoiced because of it, and names the next step, rather
than failing without saying why.

This app never charges you anything and never asks you to upgrade anything inside
Shopify. Factuarea is the paid service and it is contracted on its own site; the
commercial boundary is there and it is never inside this app.

---

## Uninstalling

Remove the app from **Apps** in your Shopify admin, as you would any other.

Shopify sends the uninstall notice, and this app deletes the store's session — the
domain, the encrypted access token and the two timestamps. That is the whole of
what it held about your store.

Two things it deliberately does not do:

- **It does not delete anything in Factuarea.** Invoices already issued are legal
  documents and are kept by the rules that govern them, not by this app.
- **It does not stop Factuarea's own connection.** The credential that issues
  invoices was obtained by Factuarea through its own authorisation, in step 3.
  Disconnect that from Factuarea.

If you want everything about your store erased from this app instead — which is a
different request from uninstalling — Shopify's `shop/redact` notice is what
carries it, and this app deletes the session, the credential and every other trace
of the store when it arrives. What the app holds and for how long is in
[`DATA-RETENTION.md`](DATA-RETENTION.md); what it can answer about a buyer is in
[`PROTECTED-CUSTOMER-DATA.md`](PROTECTED-CUSTOMER-DATA.md), and the answer is that
it holds nothing about a buyer at all.

---

## If something goes wrong

| What you see | What it means |
| --- | --- |
| The app opens on something other than Shopify's permission screen the first time | Report it. That is a defect, and it is the first thing the App Store review checks |
| The app asks for permissions again after an uninstall and a reinstall | Expected. A reinstall is treated as an install, on purpose |
| The app takes you to Shopify's permission screen although you never uninstalled it | Expected, once, if you installed the app before it asked for the write permissions — either because you pressed **"Authorise this store again"** on the settings screen, or because that launch went through the app's authorisation entry point. Approve and it stops happening — see [`RE-AUTHORISATION.md`](RE-AUTHORISATION.md) |
| Nothing Factuarea produces reaches your store — no catalogue, no stock, no shipment, no refund | Open the app and read the **Permissions** block. Every permission that is missing is listed with what it is stopping. It is not a delay and nothing is queued waiting: while the permission is missing, nothing is being sent at all |
| The screen still says "not linked" after you finished the link in Factuarea | Reload the app from the Shopify admin. The confirmation is read when the screen loads, not pushed to it |
| The screen says the plan does not include integrations | The link worked. The Factuarea plan is what needs changing, and the screen names the step |
| The app stops opening after months without use | Its session expired without being used and the next launch authorises again by itself. Nothing was lost; see [`DATA-RETENTION.md`](DATA-RETENTION.md) |
