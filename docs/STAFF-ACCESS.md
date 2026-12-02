# Staff access and access logging

Who can reach the production deployment of this app, what they can see when they
do, and what is written down about every access.

This document is one of the guarantees the Protected Customer Data dossier points
at: see [`docs/PROTECTED-CUSTOMER-DATA.md`](./PROTECTED-CUSTOMER-DATA.md),
section 6.

## 1. What "production" is, and what is in it

Production is one container running this app, plus two things on its host:

- the **session store directory** (`SESSION_STORE_DIR`), which holds one JSON
  file per store, created `0o700` for the directory and `0o600` for each file
  ([`src/sessions/sessionStore.ts`](../src/sessions/sessionStore.ts));
- the **environment file** that carries the application secret and the session
  encryption key, documented key by key in [`.env.example`](../.env.example).

There is no database, no analytics store, no queue and no cache. There is
nothing else to reach.

**What a person who reaches all of it can read.** The four fields of each store
session, of which one — the access token — is encrypted with AES-256-GCM under a
key that is deliberately **not** in the store
([`src/sessions/encryption.ts`](../src/sessions/encryption.ts)). No buyer
personal data exists anywhere in this system to be read, in the clear or
otherwise: the record has four fields and the list is closed
([`src/contract/types.ts`](../src/contract/types.ts)).

## 2. Access limits

| Rule | How it is enforced |
| --- | --- |
| Access to the production host is by named personal account with a personal key over SSH | No password authentication, no shared account, no shared key |
| The set of people with access is the smallest that can operate the app | Reviewed every quarter by the responsible owner; access is removed the same working day a person stops needing it |
| Nobody accesses production to "have a look" | Access happens against a stated reason: an incident, a merchant support request, or a deployment |
| The session encryption key exists only in the production environment | It is never copied to a laptop, a ticket, a chat message or a test environment; test and production must not share a value, and a configuration that mixes them refuses to start ([`src/config/env.ts`](../src/config/env.ts)) |
| The session store is never copied off the host | No export, no download, no attachment to a support ticket. A store that needs to be inspected is inspected on the host |
| Support and development work happens against a development store | The test environment cannot reach production Factuarea, and the check that refuses that configuration is in [`src/config/env.ts`](../src/config/env.ts) |

## 3. The access log

Two logs, because two different things access production and each is recorded
where it happens.

### The app accessing a store

**Every access originated by the embedded settings screen is recorded**, and that
screen is the only emitter of an access record
([`src/ui/embedded.ts`](../src/ui/embedded.ts)). There is exactly one query
document it can run, and its purpose is enumerated in one file — the query
documents in [`src/admin/documents.ts`](../src/admin/documents.ts) — so "what
was it for" is answerable without interpretation.

**One access is deliberately not recorded, and it is named here rather than left
to be found.** The credential probe of the authorisation entry point sends that
same query, against the same store, on every signed launch that finds a stored
session, and it writes no line. Its own docblock states the reason: *"it does not
log. There is nothing here worth a line that would not also carry a shop domain
into an operational log on every launch"*
([`src/oauth/installEntry.ts`](../src/oauth/installEntry.ts)). What it reads is
the same three fields as the recorded access — the store's own name, its permanent
domain and the permissions that installation was granted — so the missing line
widens nothing that is read, and none of the three is personal data of a buyer.

Each record carries four things and a result:

| Field | Example content |
| --- | --- |
| Who or what | The embedded settings screen, together with the store asserted by the verified session token — never the shop parameter the client sent ([`src/security/sessionToken.ts`](../src/security/sessionToken.ts)) |
| When | The instant of the call |
| Which store | The permanent `<store>.myshopify.com` domain |
| What for | The name of the query document being run |
| Outcome | Succeeded, refused by Shopify as revoked, timed out, or failed |

### A person accessing production

Every interactive session on the production host is recorded by the host's own
audit system: the account, the time it opened, and what was run. This app does
not implement that recording and must not — a process cannot credibly audit the
people who can restart it.

## 4. What is NEVER recorded

The list matters as much as the previous one, and it is enforced in code rather
than by convention:

- **The data that was accessed.** The access log says a query ran against a
  store, never what came back.
- **The store's access token**, in the clear or encrypted, and never the
  encryption key. The prohibition, its scope and the reason it also covers the
  ciphertext are written in
  [`src/sessions/encryption.ts`](../src/sessions/encryption.ts).
- **The application secret**, any signature digest, and any part of a session
  token. Every message this app can emit is composed in
  [`src/contract/errors.ts`](../src/contract/errors.ts), which carries the same
  prohibition; the signature modules refuse to put a digest or a header value
  into a message
  ([`src/security/webhookSignature.ts`](../src/security/webhookSignature.ts)).
- **Buyer personal data**, which cannot appear because none is ever held.

## 5. Where the logs are consulted

The app writes its log lines to the standard output and standard error of its
container, which the host collects; they are read on the host by a person with
production access, under the same rules as section 2. Host audit records are read
on the host. Neither is forwarded to a third party, and neither leaves the host
in a support ticket.

Both are retained for the period declared in
[`docs/DATA-RETENTION.md`](./DATA-RETENTION.md), section 4.
