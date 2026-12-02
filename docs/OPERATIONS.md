# Operations

Running this app: what it needs, how it starts, and the three maintenance jobs it
will eventually ask of you — rotating the application secret, raising the pinned
Admin API version, and answering the version watch when it turns red. Section 6
is the one support call it produces rather than a maintenance job, and it is
there because the obvious place to look for it is the wrong one.

Provisioning the machine, the domain and the certificate is not covered here and
is not a task of this repository. See [`LIMITATIONS.md`](LIMITATIONS.md).

---

## 1. Environment

Eleven keys. All of them are documented one by one in
[`.env.example`](../.env.example) and read and validated by
[`src/config/env.ts`](../src/config/env.ts) before anything else runs.

| Key | Required | What it is |
| --- | --- | --- |
| `APP_ENV` | yes | `test` or `production`. Selects which half of the separation checks apply |
| `SHOPIFY_CREDENTIALS_ENVIRONMENT` | yes | Which environment the credentials belong to. Must equal `APP_ENV` |
| `SHOPIFY_CLIENT_ID` | yes | Client id of the one Shopify application |
| `SHOPIFY_CLIENT_SECRET` | yes | Its client secret. Signs three different things — see section 3 |
| `SHOPIFY_SCOPES` | yes | Must equal the frozen `REQUESTED_SCOPES`. The key exists so a deployment can be **read** without opening the source, not so it can be changed |
| `SHOPIFY_ADMIN_API_VERSION` | no | Pinned Admin API version, `YYYY-MM`. Defaults to `DEFAULT_ADMIN_API_VERSION` |
| `APP_URL` | yes | Public base URL of this app, no trailing slash. Every callback and webhook address is built from it |
| `PORT` | no | TCP port. Defaults to 8080 |
| `SESSION_ENCRYPTION_KEY` | yes | 64 lowercase hexadecimal characters, 32 bytes. Encrypts each store's access token at rest |
| `SESSION_STORE_DIR` | yes | Absolute path of the directory holding the encrypted sessions |
| `FACTUAREA_BASE_URL` | yes | Base URL of the Factuarea instance accounts are linked against |

### What refuses to start, and why that is the design

A missing, blank, still-placeholder or malformed value raises
`ConfigurationIncomplete` **naming the key** — never the value, since half of them
are secrets and the rest are useless to see echoed — and the process stops.

Starting half-configured is worse than not starting. An app without a session
encryption key stores tokens it cannot protect. An app without a client secret
rejects every webhook Shopify sends, and after eight consecutive failures in four
hours Shopify deletes the store's subscriptions — a configuration mistake turned
into an outage that outlives it.

### The separation checks

Keeping test away from production is one of the seven points the Protected
Customer Data review asks this app to demonstrate, and the answer in the dossier
points at code rather than at a paragraph. Four rules, and they run in both
directions:

- `SHOPIFY_CREDENTIALS_ENVIRONMENT` must equal `APP_ENV`. This is the one that
  catches the mistake that actually happens: a production environment file copied
  onto a test machine with `APP_ENV` flipped. The credentials do not change when
  `APP_ENV` does, and nothing in a client id says which application it belongs to,
  so the operator declares it next to the credentials it describes.
- In `test`, neither `APP_URL` nor `FACTUAREA_BASE_URL` may be a production
  Factuarea host. This is the direction that protects real merchant data.
- In `production`, both must be `https:` on a publicly resolvable host, and
  `FACTUAREA_BASE_URL` must be a production host. A production deployment linking
  accounts against a staging instance issues nothing and reports no error.
- In `production`, `SESSION_STORE_DIR` must not sit under a temporary directory. A
  store whose session disappears on reboot silently stops being able to open the
  app.

The production Factuarea hosts and the non-public hosts are both **enumerated
lists** in [`src/config/env.ts`](../src/config/env.ts), never suffix matches: a
rule like "ends with the company domain" blesses every future subdomain, including
a staging one somebody points at the production database.

---

## 2. Starting and running

```bash
npm ci
npm run build
npm start
```

At startup the app validates the whole environment, resolves the pinned Admin API
version against the calendar — **refusing to start if the calendar does not know
it** — schedules the retention purge and listens. That wiring is
[`src/index.ts`](../src/index.ts), which routes through
[`src/server.ts`](../src/server.ts).

The container image, its two-stage build, its unprivileged runtime user and its
health check are [`Dockerfile`](../Dockerfile).

### One replica, today

Two pieces of state live in process memory: the pending install states
([`src/security/installState.ts`](../src/security/installState.ts)) and the hot
knowledge of which stores exist. Both are correct for **one** replica and both say
so in their own docblocks. Running two replicas behind a load balancer would let an
authorisation return land on a process that never minted the state, which the app
correctly rejects — and which the merchant experiences as an install that failed
for no reason. When a second replica is needed, those two move to shared storage
together with the session store.

### A rate limit at the edge, which this deployment needs and does not contain

**Put a rate limit in front of this process before it is public.** It is a
prerequisite of the deployment rather than a hardening idea, and it is written
here because nothing in this repository can supply it.

Since the re-authorisation link exists, `GET /auth?shop=<store>` mints a pending
install state without a Shopify signature — the merchant composes that navigation,
so Shopify never signs it
([`src/security/installState.ts`](../src/security/installState.ts)). The map of
pending states is bounded at `INSTALL_STATE_MAX_PENDING`, ten thousand, and a mint
that finds it full evicts the oldest entries rather than refusing. The measured
consequence: **a sustained flood of roughly 167 unsigned arrivals a second — ten
thousand inside a minute — evicts every legitimate pending state before a merchant
can finish Shopify's consent screen, so while it lasts nobody completes an install
or a re-authorisation.**

Two things about that, and neither of them is reassurance. It fails **closed**: an
evicted state makes the return leg refuse, so no credential is stored without a
check, and the merchant's repair is to open the app again. And the cap is **not**
the mitigation — it bounds what one process holds and slows nobody down. The
mitigation is a limit on the requests themselves, at the edge in front of this
deployment: a reverse proxy, a CDN or a WAF rule covering `/auth`. Whoever
provisions the host owns it, and [`LIMITATIONS.md`](LIMITATIONS.md), section 2,
counts it with the other things this repository does not ship.

### The session store

One JSON file per store under `SESSION_STORE_DIR`, named after the store domain,
written atomically, directory mode `0o700` and file mode `0o600`. Each record has
exactly four fields and the access token inside it is encrypted; the key is in the
environment and never in the store, so reading the directory alone yields nothing
readable.

Back it up with the rest of production. Losing it is recoverable — the next launch
finds no session and authorises again, with no consent screen because the app is
still installed with the same permissions — but it costs every store one redirect
and it is not the way to find out that backups were not running. **A store whose
grant is narrower than the set this app now declares is the exception: it does see
Shopify's permission screen**, which is not a cost of the lost session but the
step that store had pending anyway
([`DATA-RETENTION.md`](DATA-RETENTION.md), section 2, and
[`RE-AUTHORISATION.md`](RE-AUTHORISATION.md)).

### The retention purge

Sessions unused for `SESSION_RETENTION_DAYS` are deleted.
[`src/sessions/retention.ts`](../src/sessions/retention.ts) owns the number, the
cutoff and `purgeExpiredSessions`, and [`DATA-RETENTION.md`](DATA-RETENTION.md)
cites the constant rather than repeating it — a document that restates a number
drifts from it. The clock is the last time the embedded screen was opened, not the
last invoice: invoicing runs on the backend's own credential, so a store can be
trading happily for months without this app's session being touched once.

### Logs

Nothing this app writes contains an access token, a client secret, an
authorisation code, a session token or any buyer field. That is not a convention:
`npm run check:no-buyer-pii` sweeps for it, and the tests of the token exchange
assert that neither the code nor the credential appears in any message.

What an access made by the embedded settings screen leaves behind is the fact of
the access — when, which store, and what for — and never the datum accessed. The
credential probe of the authorisation entry point sends that same query and writes
no line at all, deliberately and for the reason given in its own docblock
([`src/oauth/installEntry.ts`](../src/oauth/installEntry.ts)); both are declared
in [`PROTECTED-CUSTOMER-DATA.md`](PROTECTED-CUSTOMER-DATA.md), section 6. The
policy and where to read it are in [`STAFF-ACCESS.md`](STAFF-ACCESS.md).

---

## 3. Rotating the application secret

`SHOPIFY_CLIENT_SECRET` signs **three different things**, all of them verified in
this repository:

| Signed material | Verified by |
| --- | --- |
| The query string of browser requests (app launch, authorisation return) | [`src/security/browserRequestSignature.ts`](../src/security/browserRequestSignature.ts) |
| The raw bytes of every webhook body | [`src/security/webhookSignature.ts`](../src/security/webhookSignature.ts) |
| The App Bridge session token of the embedded screen | [`src/security/sessionToken.ts`](../src/security/sessionToken.ts) |

### There is no two-secret window in this app, and that is a fact to plan around

[`src/config/env.ts`](../src/config/env.ts) reads exactly **one**
`SHOPIFY_CLIENT_SECRET`. There is no previous-secret key, no overlap period and no
grace window. The Factuarea backend does have one for its own order-webhook
verifier — a previous secret and a rotation timestamp in its configuration — but
that covers the backend's receiver, not this app's five. Rotation here is a hard
cutover: a restart with the new value, and the old one stops verifying the instant
the process comes up.

### The procedure

1. **Plan it with the backend.** There is one Shopify application, so both
   deployments read the same pair. Rotating for one rotates for both, and the two
   restarts are not simultaneous.
2. Rotate the secret in the Shopify Partner Dashboard.
3. Update `SHOPIFY_CLIENT_SECRET` in this app's environment and restart the
   process. Confirm it came up: a wrong value fails at startup naming the key, which
   is the failure you want.
4. Update the backend's configuration in the same window, using its rotation window
   for its own receiver.
5. Walk one install and one embedded load on a development store.

### What happens during the swap

| | Effect | Recovery |
| --- | --- | --- |
| Webhooks signed with the old secret | Rejected with 401 | Shopify retries. Keep the window short: repeated failures cost subscriptions |
| A launch or an authorisation return signed with the old secret | Rejected with 400 | The merchant reopens the app and it works |
| A session token signed with the old secret | The embedded screen answers 401 | Reloading the screen mints a fresh token through App Bridge |
| Stored store access tokens | **Unaffected.** They are encrypted with `SESSION_ENCRYPTION_KEY`, which is a different key and is not rotated here | — |

If Shopify invalidates a store's access token as a consequence of the rotation, no
operator action is needed either way: the Admin client raises `CredentialRevoked`
on a rejected credential, and the install entry point treats that as "authorise
again" — which is the second of the two reinstall paths and is what makes it safe
for a credential to go bad without anybody watching.

### Rotating `SESSION_ENCRYPTION_KEY`

Different key, different consequence, and it is worth knowing before you do it.
The ciphertext carries a scheme version but no key identity, so a new key cannot
read what the old one wrote. Every stored token becomes undecryptable, which
surfaces as `TokenCipherError` — and the install entry point handles it exactly
like a revoked credential: it authorises the store again. So the rotation is safe
and self-healing, and it costs every store one silent redirect on its next launch.
There is no partial state and nothing to migrate.

---

## 4. Changing the pinned Admin API version

### Where the pin lives

| | What it sets |
| --- | --- |
| `SHOPIFY_ADMIN_API_VERSION` | The version **this deployment** uses. Per-environment, no code change |
| `DEFAULT_ADMIN_API_VERSION` in [`src/contract/constants.ts`](../src/contract/constants.ts) | The version a deployment gets when it declares nothing, and the value the manifest gate compares against |

**Moving the default means moving two files in the same change**:
`DEFAULT_ADMIN_API_VERSION` and the version in `shopify.app.toml`. The manifest gate
fails when they diverge, which is the intended way to find out.

### The rule the pin obeys

Whatever the value, it must exist in
[`src/admin/versionCalendar.ts`](../src/admin/versionCalendar.ts) or **the app
refuses to start**. A version with no written end-of-support date is a version
whose expiry nobody can see coming, and Shopify does not answer an error when a
version expires: it falls forward to the oldest supported one and answers HTTP 200
with another version's fields. Parsing simply stops finding what it looks for — no
exception, no odd status code, not one line in a log.

### Extending the calendar

Append-only, and every entry carries **where its date came from**, inside the
entry. Never compute the end-of-support date from the publication date: the twelve
months are a policy of Shopify's, not a law of nature, and a computed date can only
ever be checked against itself. `test/apiVersion.test.ts` sweeps the calendar file
for the shapes that would do the arithmetic.

Never remove an entry. A version that resolved its date yesterday would start
throwing "not in the calendar" today, and a deployment pinned to it would refuse to
start.

The calendar currently runs from `2024-10` to `2026-10`. Everything up to `2026-07`
is copied date for date from the backend's own calendar; `2026-10` is listed here
and not there, which is written down inside the entry — pinning **this app** there
is fine, pinning the backend there would make the backend refuse to start until its
own catalogue is extended.

---

## 5. When the version watch turns red

`assertFresh` fails when the pinned version has fewer than
`API_VERSION_FRESHNESS_WARNING_DAYS` of support left, and its message names the
version, the date and the file. It also fails on an already expired version, with
no special rule: the days left are negative, which is fewer than the threshold. A
warning that went quiet exactly when the problem materialised would be the worst
possible failure of that module.

**This red arrives by the passage of time, on purpose. It is not a stale test.**
Today's pin, `2026-07`, is supported until `2027-07-01`, so its watch turns red at
the start of April 2027 — a quarter before anything breaks. The pin follows the
Factuarea backend's (`integrations.shopify.admin_api_version`), which moved from
`2026-01` to `2026-07` on 2026-10-04; this app moved with it, because the pin is
the one thing both deployments must share.

### The repair

1. Pick the next version the calendar lists with a later date.
2. Read Shopify's changelog for the versions you are skipping over, and check the
   one query this app sends —
   [`src/admin/documents.ts`](../src/admin/documents.ts) — against them. There is
   exactly one, and it asks for three things: the shop's name, its permanent
   domain and the permissions the store has granted
   (`currentAppInstallation { accessScopes { handle } }`). That is deliberately
   small: raising the pin should be a decision about dates, not a migration. None
   of the three is a buyer field, which is what lets the dossier keep saying that
   this app reads no personal data at all.
3. Move `DEFAULT_ADMIN_API_VERSION` in
   [`src/contract/constants.ts`](../src/contract/constants.ts) **and** the version
   in `shopify.app.toml`, together.
4. Run `npm run verify`. The manifest gate confirms the two agree; the watch goes
   green because the date is further away.
5. Coordinate with the backend, which pins its own version in its own configuration
   and keeps its own append-only calendar. The two deployments call the same API,
   so a divergence means one of them is emitting against a version the other
   believes is dead.

### What NOT to do

**Do not move the date in the calendar.** It silences the warning and fixes
nothing: the app keeps calling a version Shopify no longer serves, which answers
HTTP 200 with another version's fields and fails nowhere, and the only instrument
capable of noticing has been switched off. The dates in that file are written from
Shopify's own published calendar; a date that has been edited to make a test pass
can no longer be checked against anything.

**Do not file it as a flaky or expired test.** It is the warning working. The whole
reason it exists is that the alternative is finding out on an ordinary day, a
quarter later, from a merchant.

---

## 6. "Nothing is being published into my store"

The commonest support call this app will produce, now that Factuarea publishes
back into the store. It sounds like a delivery problem and it almost never is
one.

### Look at the permission block first, not at the queue

**Open the app on that store and read the settings screen.** Its **Permissions**
block says either "All permissions granted" or "Some permissions are missing",
and in the second case it lists, one line each, exactly what is not being
published and why. That block is the answer in one look, and it is the answer the
merchant is already holding.

**The queue log is the wrong place to start, and it will mislead you.** A
publication refused for a missing permission is not queued, not retried and not
delayed: the Factuarea backend reads the permissions the store granted before
emitting, and refuses with a **permanent, typed** failure naming the permission,
because no number of retries can supply a consent the store never gave. So the
queue is empty of that work rather than full of it, and an operator who goes
looking for a backlog finds nothing wrong and concludes, incorrectly, that
everything was sent.

### The order to work through

1. **Permissions.** The block above. If something is missing, the merchant's next
   step is the one the screen already offers — "Authorise this store again" — and
   the whole procedure, including what an operator can and cannot know about who
   has re-consented, is [`RE-AUTHORISATION.md`](RE-AUTHORISATION.md). Stop here:
   nothing further down the list can be diagnosed while a permission is missing.
2. **Whether the merchant means the other direction.** "Nothing is happening"
   sometimes means invoices, which is the reading direction and a different
   problem entirely — it runs on the two read permissions and on the Factuarea
   side of the connection. The settings screen separates the two: the
   **Connection** block is about Factuarea, the **Permissions** block is about
   what the store granted.
3. **Whether the screen could read the permissions at all.** If Shopify did not
   answer, the screen says so rather than guessing, and the state is simply not
   shown. Reload before treating it as a finding.
4. **Only then**, the emission itself, which is a matter for the Factuarea
   backend and not for this app. This app publishes nothing and never did.

### What not to do

- **Do not widen anything on the merchant's behalf.** It is not possible, and
  looking for a way to do it is how somebody ends up editing a stored grant by
  hand — which produces a lane that believes it holds a permission it does not.
- **Do not delete the store's session to "reset" it.** It costs the merchant a
  redirect and changes nothing about the grant.
- **Do not read a missing permission as an outage.** It is a consent that was
  never given, and the person who can give it is the merchant.
