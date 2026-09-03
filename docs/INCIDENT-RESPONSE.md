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
   screen is opened, with no consent screen
   ([`src/sessions/retention.ts`](../src/sessions/retention.ts) explains why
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
| **The store access token** held by this app | The session is deleted. The next time the merchant opens the app, the install entry point finds no session and authorizes again | One redirect. Shopify shows no consent screen, because the app is still installed with the same permissions |
| A store token believed to be **in someone else's hands** | The merchant is asked to uninstall the app in that store, which ends this app's access to it, and to install it again | The uninstall notice deletes the session on this side as well; the reinstall authorizes from scratch |
| **The session encryption key** (`SESSION_ENCRYPTION_KEY`) | Rotated in the production environment. Stored ciphertexts carry a version prefix precisely so that records written under the previous scheme can be read while new ones are written ([`src/sessions/encryption.ts`](../src/sessions/encryption.ts)); if reading them is not wanted, every session is deleted instead and every store re-authorizes | Deleting is always available and always safe. It is the default when there is any doubt |
| **The application secret** (`SHOPIFY_CLIENT_SECRET`) | Rotated in the Shopify Partner Dashboard and in the environment of both this app and the Factuarea backend, since there is exactly one Shopify application and both sides read the same pair ([`src/contract/constants.ts`](../src/contract/constants.ts), section 1). The procedure is in `docs/OPERATIONS.md` | This app verifies every signature against a single current secret, so notices signed with the previous one are refused during the changeover and retried by Shopify afterwards. The backend keeps a rotation window of its own for the order webhooks it receives |

The session encryption key and the application secret are **never** rotated by
copying the old value anywhere first, and a rotated value never appears in a
ticket, a message or a commit
([`src/contract/errors.ts`](../src/contract/errors.ts)).
