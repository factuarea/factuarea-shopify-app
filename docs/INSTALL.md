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

The screen asks for two permissions, and only two:

| Permission | What it is for |
| --- | --- |
| `read_orders` | Orders, lines, taxes and refunds — the material an invoice is made of |
| `read_customers` | The buyer's name, billing address and tax identifier, which a legal invoice requires and which Shopify returns empty without this permission |

No permission that writes anything is requested. The app cannot change an order,
a product, a customer or a setting in your store, and it is not asking for the
option.

Approve, and Shopify returns you to the app inside your store's admin.

**If you have installed this app before and removed it**, this step happens again
exactly as written. A previous session is never reused: the uninstall notice
deletes it, and if that notice never arrived the app revalidates the stored
credential before serving anything and authorises again when it does not hold.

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
two permissions, Shopify does not ask you to consent a second time: you see a
redirect, not another decision.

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

## The three states of the screen

The screen is always in exactly one of three states, and it says which. It never
claims that invoicing is running when it does not know that it is.

### 1. Store authorised, account not linked

You have installed the app and approved the permissions, and no Factuarea account
is connected yet.

The screen says so and gives you the next step: link a Factuarea account. It does
**not** say that anything is being invoiced, because nothing is. This is the state
you are in immediately after step 2.

### 2. Account link started, not yet confirmed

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

### 3. Store authorised, account linked

Factuarea has confirmed the connection. The screen says which account is linked
and that invoicing is set up on the Factuarea side.

**One more thing has to be true before invoices actually appear**, and the screen
tells you when it is not: the linked Factuarea account needs a plan that includes
the integrations module. An account without it is a real, correctly linked
account — it simply cannot run the connector yet. When that is the case the screen
explains it and names the next step, rather than failing without saying why.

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
| The screen still says "not linked" after you finished the link in Factuarea | Reload the app from the Shopify admin. The confirmation is read when the screen loads, not pushed to it |
| The screen says the plan does not include integrations | The link worked. The Factuarea plan is what needs changing, and the screen names the step |
| The app stops opening after months without use | Its session expired without being used and the next launch authorises again by itself. Nothing was lost; see [`DATA-RETENTION.md`](DATA-RETENTION.md) |
