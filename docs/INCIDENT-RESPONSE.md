# Incident response

How a security incident affecting this app is detected, who decides it is one,
who is told and how fast, and what happens to store credentials afterwards.

This document is one of the guarantees the Protected Customer Data dossier points
at: see [`docs/PROTECTED-CUSTOMER-DATA.md`](./PROTECTED-CUSTOMER-DATA.md),
section 7.

## 1. What counts as an incident here

An incident is any event that could have exposed, altered or destroyed a store's
access token, or that could have let anyone act on a store without that store's
authorization. Because this app holds no buyer personal data
([`src/contract/types.ts`](../src/contract/types.ts)), the asset at risk is the
store credential and the authorization path around it — which is what the
following list is built from.

- A stored session that fails to decrypt. The scheme is authenticated, so an
  altered record is a **detected** error and never a token that quietly decodes
  to something else ([`src/sessions/encryption.ts`](../src/sessions/encryption.ts)).
- A burst of refusals from Shopify on a store's token, which the client turns
  into a typed revoked-credential signal rather than a generic failure
  ([`src/admin/graphqlClient.ts`](../src/admin/graphqlClient.ts)).
- Session tokens that verify but name a store with no session, or that name
  another application, arriving in numbers
  ([`src/security/sessionToken.ts`](../src/security/sessionToken.ts)).
- Webhook notices whose signature does not verify, arriving in numbers
  ([`src/security/webhookSignature.ts`](../src/security/webhookSignature.ts)).
- Anything unexpected in the session store directory: a file that is not a store
  record, a permission that is not `0o600`, a record for a store that never
  installed the app.
- Any indication that the application secret or the session encryption key has
  been copied, committed, pasted into a ticket or otherwise left the environment.
- A report from Shopify, from a merchant, or from anyone else.
- Unexplained access in the host audit records
  ([`docs/STAFF-ACCESS.md`](./STAFF-ACCESS.md), section 3).

### A compromised store token is not the incident it used to be

This matters more than anything else in this document, and it changed when the
app's permission set widened from two read permissions to seven
([`docs/RE-AUTHORISATION.md`](./RE-AUTHORISATION.md)).

**A token of the old set could only read.** Someone holding a copy could see
orders and buyers of that store, which is serious and is a notifiable personal
data breach — but they could not change anything, and every consequence was
confined to what they had learned.

**A token of the current set can act on the store.** With it, whoever holds it
can alter the merchant's catalogue and its prices, change stock levels, create or
move fulfilment orders and their tracking, and issue refunds against orders. Two
things follow, and neither has an equivalent in the read-only case:

- **The damage does not stop when the exposure stops.** A wrong price, a stock
  level set to zero, a shipment marked as sent or a refund issued are changes in
  the merchant's own store that survive the containment and that only the
  merchant can assess and undo. Deleting the session ends the access; it does not
  undo what was done with it.
- **Money can move.** A refund is a payment. That places a write-token incident
  in a different severity band from a read-token one by default, and the
  responsible owner should start there rather than argue up to it.

Treat every signal in the list above as potentially carrying that weight, and in
particular a session that fails to decrypt, any indication that the session
encryption key or the application secret left the environment, and anything
unexpected in the session store directory: those are the three that put a
**usable** token in someone else's hands rather than merely a suspicious request
at the door.

**What is not an incident.** A build that fails a gate, a startup that refuses a
mixed configuration ([`src/config/env.ts`](../src/config/env.ts)), or a version
freshness check going red are the controls working. They are fixed, not
escalated.

## 2. Detection

Two sources, and neither depends on somebody remembering to look:

- **The app's own signals.** The rejections above are logged as distinguishable
  outcomes rather than as one generic failure, precisely so that "many of these
  in a short window" is a question anyone can ask of the log
  ([`docs/STAFF-ACCESS.md`](./STAFF-ACCESS.md), section 3).
- **Reports.** Shopify, a merchant or a researcher writes to the contact address
  published in [`docs/PRIVACY-POLICY.md`](./PRIVACY-POLICY.md). A report is
  treated as a detection, not as an opinion to evaluate first.

## 3. Who decides

The **responsible owner** of the app — the role that holds the Shopify Partner
account and production access — declares an incident, decides its severity and
decides who is notified. One person decides, so that the failure mode where
everyone assumes somebody else escalated cannot happen.

Anyone who sees one of the signals in section 1 raises it to the responsible
owner immediately. Nobody other than the responsible owner may conclude that a
signal was nothing.

## 4. Response, in order

1. **Contain first, investigate second.** If a store credential may be exposed,
   the session is deleted before anything else is understood: deletion is one
   call, is idempotent, and costs the merchant one redirect the next time the
   screen is opened, with no consent screen — except for a store whose grant is
   narrower than the set the app now declares, which does see the permission
   screen and had that step pending anyway
   ([`docs/DATA-RETENTION.md`](./DATA-RETENTION.md), section 2;
   [`src/sessions/retention.ts`](../src/sessions/retention.ts) explains why
   expiring a session early is cheap).
2. **Preserve what happened.** Logs and host audit records are kept for the
   investigation; they contain no buyer data and no secrets by construction
   ([`docs/DATA-RETENTION.md`](./DATA-RETENTION.md), section 4).
3. **Establish scope.** Which stores, which credentials, what window. The store
   is one file per store, so the scope question has a bounded answer.
4. **Notify** as described in section 5.
5. **Rotate credentials** as described in section 6.
6. **Write down what changed.** Every incident closes with a change in this
   repository — a gate, a test, a refused configuration — or with a written
   statement that no change was warranted and why. An incident that closes with
   only a resolved ticket teaches nothing.

## 5. Notification: to whom, and in how long

| Who is told | When | What they are told |
| --- | --- | --- |
| **Shopify**, through the Partner contact channel | Within **72 hours** of becoming aware | What happened, which stores are affected, what was contained, what is still being investigated |
| **The affected merchants** | Within **72 hours** of becoming aware, and sooner if there is an action they must take | The same, in plain language, plus what they should do |
| **Merchants not affected** | Only if the finding changes what they should do | — |

Two notes on the 72 hours, both of which the responsible owner confirms before
the app is submitted for review:

- 72 hours is the outer limit that European data protection law sets for a
  controller notifying its supervisory authority of a personal data breach
  (GDPR, article 33). It is used here as the ceiling, not as a target: the
  merchant is the controller of the buyer data involved in invoicing, so a
  notification that reaches the merchant late costs the merchant its own
  deadline.
- Shopify's partner obligations may require a **shorter** window than this. Where
  they do, the shorter window is the one that applies, and this table is
  corrected rather than argued with.

Notification is never delayed to finish the investigation. A first notice that
says "this is what we know so far" is on time; a complete one that arrives on the
fourth day is not.

## 6. What happens to store credentials afterwards

| Credential | What is done | Consequence |
| --- | --- | --- |
| **The store access token** held by this app | The session is deleted. The next time the merchant opens the app, the install entry point finds no session and authorizes again | One redirect, and Shopify shows no consent screen, because the app is still installed with the same permissions. **One exception:** a store whose grant is narrower than the set the app now declares does see the permission screen, which is the step it had pending anyway ([`docs/DATA-RETENTION.md`](./DATA-RETENTION.md), section 2) |
| A store token believed to be **in someone else's hands** | The merchant is asked to uninstall the app in that store, which ends this app's access to it, and to install it again | The uninstall notice deletes the session on this side as well; the reinstall authorizes from scratch. **This is the only step that ends a copied token's access**, and it is the merchant who takes it — see below |
| **The session encryption key** (`SESSION_ENCRYPTION_KEY`) | Rotated in the production environment. Stored ciphertexts carry a version prefix precisely so that records written under the previous scheme can be read while new ones are written ([`src/sessions/encryption.ts`](../src/sessions/encryption.ts)); if reading them is not wanted, every session is deleted instead and every store re-authorizes | Deleting is always available and always safe. It is the default when there is any doubt |
| **The application secret** (`SHOPIFY_CLIENT_SECRET`) | Rotated in the Shopify Partner Dashboard and in the environment of both this app and the Factuarea backend, since there is exactly one Shopify application and both sides read the same pair ([`src/contract/constants.ts`](../src/contract/constants.ts), section 1). The procedure is in `docs/OPERATIONS.md` | This app verifies every signature against a single current secret, so notices signed with the previous one are refused during the changeover and retried by Shopify afterwards. The backend keeps a rotation window of its own for the order webhooks it receives |

The session encryption key and the application secret are **never** rotated by
copying the old value anywhere first, and a rotated value never appears in a
ticket, a message or a commit
([`src/contract/errors.ts`](../src/contract/errors.ts)).

### When the token that may be in someone else's hands can write

Deleting the session is still the first move — it is one call, idempotent, and
costs the merchant a redirect — but with the current permission set it is
**containment on this side only**. A token that has already been copied keeps
working against Shopify until the store's access to this application ends, and
this app has no way to end it on the merchant's behalf. So the order changes:

1. **Delete the session**, as always. It stops this deployment from being the
   source of any further copy.
2. **Reach the merchant immediately**, not within the ordinary window. There is
   an action only they can take — uninstalling the app in that store, which ends
   the access, then installing it again — and the notification table above
   already says "sooner if there is an action they must take". This is that case.
3. **Tell them what could have been altered**, in their own terms and without
   waiting for the investigation to say what was: their catalogue and its prices,
   their stock levels, the preparation and the shipment with its tracking of
   their orders, and refunds issued against their orders. A merchant who is told
   only that "a credential may have been exposed" cannot check anything; a
   merchant told those five things can go and look.
4. **Rotate the application secret** as described in the row above, since a
   compromise whose path is not understood may not be limited to one store.
5. **Establish what was actually changed afterwards, not first.** The record of
   changes to a store lives in the merchant's own admin, not here: this app holds
   four fields per store and writes nothing into any of them about a product, a
   price, a fulfilment or a refund. Asking the merchant to review is not passing
   the work to them — it is asking the only party that can see it.

A reinstall re-authorizes from scratch and Shopify shows the permission screen
again, which for a store in this situation is correct rather than an
inconvenience: the point is that a new token exists and the old one no longer
does.
