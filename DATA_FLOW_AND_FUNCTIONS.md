# PK Spot data flow, projections, and Cloud Functions

This is the operational reference for data interactions in PK Spot. It answers:

- Which document is the source of truth?
- Which fields are normalized or copied elsewhere?
- Which client write or backend event starts a cascade?
- Which Cloud Function performs each step?
- How many logical Firestore reads, writes, and deletes can the step cause?
- Where should a maintainer look when two views disagree?

The reference describes the code on the current `development` branch. The deployed
backend can differ until Functions, rules, indexes, Typesense configuration, and
data migrations are released. Deployment order and outstanding production work
remain in [`DEPLOYMENT_TASKS.md`](DEPLOYMENT_TASKS.md).

### Planned Sessions and Activities boundary (not current implementation)

The private 9 September 2026 child-risk and DPIA/data-flow addenda record a
proposed significant change. The following is an architectural constraint, not
a description of deployed code and not evidence of legal compliance:

```text
adult-only Community Session discovery
  <- server-authorized restricted projection
  <- canonical Community Session
       |-- field-limited public/forwardable share projection
       |     (description + location/time + lifecycle only)
       |-- per-user private Saves -> personal reminders only
       |-- separate restricted adult attendance records
       `-- no participant/save/check-in/activity joins in public output

specific-account private Session grants
  `-- no bearer-link or friendship-derived access

private explicit check-in ----\
                              +--> optional draft/reference for private Activity
manual Activity --------------/     (never automatic publication)
```

Terminology for that planned model: an **Event** is an organized occasion; a
**Session** is a planned training block/meetup independent of an Event; an
**Activity** records what actually happened. `Training log` is planned to
become `Activity log`, with Training, Competition, Workshop, Event attendance
and Other types. Event/Session references are optional and manual Activities
remain possible.

The current branch does not yet satisfy that contract in all paths:

- `event_discovery` is universally readable and therefore cannot carry the
  adult-discovery-only Community Session projection;
- the existing Session planner uses the Event model and a client-visible public
  participation check, which is not proof of server enforcement for the new
  design;
- current `log_entries` support public/follower/friend visibility, with some
  read eligibility derived from follow relationships, and require session
  records rather than optional references;
- Event Save, RSVP, registration and reminder mechanisms already exist and
  must not be reused in a way that turns a private Session Save into attendance,
  an organizer signal or a public count;
- OneID remains disabled and all adult-only consumers must use the same active,
  provider-neutral server-confirmed eligibility predicate. App Check, App
  Attest or Play Integrity provenance alone is not an authenticated age result.

Before launch, verify the canonical read/write paths and every projection:
Firestore, callables, SSR, link previews, Typesense/search, notifications,
calendars, exports, analytics, caches and moderator tooling. Tests must include
signed-out, age-unknown, expired/revoked evidence, blocked/unfriended accounts,
forwarded URLs, role removal, privacy changes, old clients and cross-account
attempts. Saves, attendance, check-ins and Activities must use separate storage
and authorization decisions; a Save must be owner-facing only and must not
produce an organizer-visible identity, count or signal.

The public Terms and Privacy Policy still describe the current product. They
must be reconciled with the implemented Session/Save/attendance/Activity facts
before release, but are intentionally not rewritten by this documentation-only
design review.

## 1. How to read the operation counts

The counts below are **logical document operations performed by PK Spot code**,
not a Firebase invoice prediction.

- `R`, `W`, and `D` mean document reads, writes (create/set/update), and deletes.
- A transaction read or write is still one logical operation. A batch changes
  atomicity and round trips, not the number of document writes.
- A query returning `N` documents is written as `N R`. Empty queries still have
  a minimum billing charge. Queries can also incur index-entry reads.
- Client operations can add reads performed by Firestore Security Rules.
- Realtime listeners are billed when result documents are initially delivered,
  added, or updated, and can be billed again after reconnects.
- Trigger event payloads are not Firestore document reads. Any explicit `.get()`
  or query inside the handler is included.
- Storage downloads/uploads/deletes, FCM sends, Google Maps/Weather/Vision calls,
  Overpass calls, Discord webhooks, IndexNow submissions, and Typesense operations
  are listed separately from Firestore operations.
- Firestore triggers are at-least-once and unordered. Idempotent handlers normally
  converge, but a redelivery can repeat their reads and any non-idempotent side
  effects. See the official [Firestore billing guide](https://firebase.google.com/docs/firestore/pricing)
  and [Firestore trigger limitations](https://firebase.google.com/docs/functions/firestore-events).

Symbols used in formulas:

| Symbol | Meaning |
| --- | --- |
| `S` | Spots affected by an operation |
| `E` | Events scanned or returned by a query |
| `E_s` | discovery events linked to one Spot |
| `E_c` | discovery events linked to one community |
| `C` | affected communities |
| `R_e` | RSVP documents on one event |
| `V_s` | reviews on one Spot |
| `H_s` | challenges on one Spot |
| `F_u` | followers, follows, or registrations returned for one user/query |
| `M` | media objects or media items processed |
| `P` | page size in a resumable maintenance operation |
| `U` | documents whose derived data actually changed |

When an exact billed count matters, run Firestore Query Explain against the
production indexes and inspect Function execution logs. This document supplies
the code-level fan-out and the variables to measure.

## 2. System topology

```text
Angular / Capacitor clients
  |-- direct Firestore writes allowed by rules
  |-- HTTPS callable Functions (Auth and optional/required App Check)
  `-- Cloud Storage uploads
            |
            v
Canonical Firestore documents
  spots, events, users, organizations, imports, reports, edits, registrations
            |
            | Firestore / Auth / Storage triggers
            v
Normalized canonical fields and disposable projections
  event_discovery
  spots.upcoming_events
  community_pages + community_slugs
  public_user_profiles
  notification_intents -> users/{uid}/notifications
  aggregate counters and organization indexes
            |
            | separately configured Firestore-to-Typesense extension
            v
Typesense collections used by search and map discovery
```

All v2 Functions inherit `region: europe-west1` and `maxInstances: 10` from
[`functions/src/index.ts`](functions/src/index.ts), unless a Function declares
different options. Every Function is second generation. Storage handlers declare the production bucket and their own memory,
CPU, timeout, and instance limits.

## 3. Source-of-truth and projection catalog

| Data | Source of truth | Derived / denormalized copies | Maintainer rule |
| --- | --- | --- | --- |
| Spot identity and map data | `spots/{spotId}` plus approved Spot edits | search helpers on the Spot, `community_pages` Spot previews, Typesense Spot document | Change canonical Spot data or its edit workflow; never edit a community preview as if it were canonical. |
| Spot ratings | `spots/{spotId}/reviews/{reviewId}` | `spots.rating`, `num_reviews`, `rating_histogram`; community and Typesense previews | The aggregate is rebuilt from all review docs on every review write. A review names its author, so only the author and admins can read it; everyone else sees the aggregate. Edit votes are read the same way. |
| Spot challenges | `spots/{spotId}/challenges/{challengeId}` | `spots.top_challenges` (max 3), `num_challenges` | Challenge documents are canonical; the Spot fields are a card preview. |
| Event | `events/{eventId}` | normalized compatibility/helper fields, `event_discovery/{eventId}`, Spot and community event previews, Typesense Event document | Private/draft data must not be recovered from `event_discovery`; it is deliberately public-only and disposable. |
| Event RSVP | `events/{eventId}/rsvps/{uid}` | `events.rsvp_counts` -> `event_discovery.rsvp_counts` -> `spots.upcoming_events[].rsvp_counts` | Counts are exact recomputed aggregates, not client-maintained increments. Community previews currently carry the field when the page is fully rebuilt, but RSVP-only changes do not trigger their incremental refresh. |
| Event registration | registration doc and `events/{eventId}/admission/state` in one transaction | promotion notification intent; optional reminder relationship | RSVP and registration are distinct. Registration capacity counts do not replace `rsvp_counts`. |
| Community | Spot addresses/landing data, events' `community_keys`, authored community knowledge, and merge docs | `community_pages/{key}`, `community_slugs/{slug}` | Generated sections are disposable; authored cards/links are preserved and merged into regenerated pages. |
| User profile | `users/{uid}` | adult opt-in `public_user_profiles/{uid}`, sitemap/search data | Public projection is field-limited. `getUserProfile` is the viewer-aware read boundary. |
| Private user state | `users/{uid}/private_data/main` and private subcollections | selected public counters such as `visited_spots_count` | Never copy private arrays or notification preferences into public profiles. |
| Explicit check-in | server-owned `users/{uid}/session_records/{id}` occurrence plus `check_in_lookup` / per-Spot reference count | private `visited_spots`, daily `spot_activity_public/{spotId}` bucket | Raw device coordinates are transient callable input only. The public document has no user IDs, exact count, timestamp, or live state. Legacy check-ins retain a server marker so their visited state cannot be removed by a new-style deletion. |
| Private training summaries | `users/{uid}/session_records/{id}` (check-in and manual sessions) | owner-read-only `users/{uid}/training_months/{YYYY-MM}` and `training_spots/{spotId}`; server-only `spot_legend_tallies/{month}_{spotId}_{uid}` for open months | `onSessionRecordWrittenUpdateTrainingSummary` recomputes the affected month in a transaction. Only proximity-verified check-ins (`verified` on the visit, or `check_in_lookup.accepted_for_aggregate` for older visits) produce verified days and tallies; manual sessions and self-reported durations never do. Tallies exist only for the current month and, for two grace days, the previous one. Removing your own visits withdraws a published rank immediately. |
| Private Spot ranks (Local Legend, opt-in) | `spot_legend_tallies` for open months, only for participants | owner-read-only `users/{uid}/training_ranks/{YYYY-MM}` | Participation lives in owner-read-only `users/{uid}/training_settings/local_legend`, written only by `setLocalLegendParticipation`: joining copies the person's open-month tallies from their summaries, leaving deletes all their tallies (published ranks stay as hidden private history). Session triggers write tallies only for participants. `deleteMySpotRank` removes one finished month's rank from the owner's history. `publishSpotRanksNightly` (03:30 Europe/Zurich) ranks each Spot and writes only changed entries. A rank needs two verified days and at least three accounts with a verified day at the Spot that month; otherwise the entry says `too_few_people`. Ranks are Olympic-style with a tie count and never name or count other people. After the grace days the month is published as `final` and its tallies are deleted; the person's own document stays as rank history. |
| Follow graph | `users/{uid}/following`, `followers`, and `follow_requests` | `users.follower_count`, `following_count`, notification intents | Both edge directions are intentionally stored; actions must keep them consistent. Following is for a known age of 16 or older: the rules refuse an edge or request when either account's declared or store band is under 16, and `removeAllFollowsOf` deletes every edge and request of an account that becomes under 16. |
| Organization relationships | Spot `stewardship` / `management`; Event `organizer` | embedded organization snapshot and `organizations/{id}/verified_spots` / `managed_spots` | Organization name/logo changes fan out to every linked Spot, index entry, and organized Event. Event writes also refresh a stale organizer snapshot from the organization. |
| Import provenance | private `imports/{importId}` metadata | sanitized `spots.public_import_provenance` | The Spot projection is the public read path. The callable is a cached compatibility fallback. |
| Media upload | quarantined `media_intake/...` object and metadata | review/status docs, approved Storage object, Spot edit or profile URL, resized derivatives | Intake is not public until scanning/approval and side effects complete. |
| Notifications | deterministic `notification_intents/{intentId}` | `users/{uid}/notifications/{intentId}` plus FCM delivery | The intent is durable/cancelable. The user feed is a projection; FCM acceptance is not proof of display. |
| Safety case | `safety_cases/{caseId}` plus private intake/events | projections from legacy reports/actions, outbox and hold docs | Case actions can deliberately mutate or hold the reported target; inspect the case event trail before repairing target data. |
| Development-only support shop | server-owned `support_orders/{orderId}` | Stripe Checkout Session, signed webhook receipt in `support_shop_webhook_events/{eventId}` | Prices, customer data, payment status, and shipping addresses are server-owned. Customer history is returned only through the App-Check-protected callable and never includes address or email. |
| Sitemap | Firestore sources at generation time | public Storage `sitemap.xml` index with its `sitemap-*.xml` files, and IndexNow submissions | The file is a snapshot, regenerated nightly or by the manual HTTP handler. |
| Weather/OSM | upstream APIs | bounded Firestore cache docs | Cache documents are disposable. A cache hit avoids the upstream request, not the initial cache document read. |
| Search | Firestore documents selected by the installed extension | Typesense collections | The extension's live configuration is external to this repo; JSON schemas and alignment tests are the checked-in field contract, but the deployed source collection must be verified separately. |

### Geographic name enrichment

Geographic labels are optional derived data. They never replace canonical names,
addresses, IDs, slugs or contributor descriptions. Angular renders localized copy
from stored facts and XLIFF; it does not call GeoNames during SSR.

| Functions | Data flow and operations |
| --- | --- |
| `enqueueCommunityPlaceLocalization`, `backfillCommunityPlaceLocalizations` | Every community page write first derives `localized_search_names` from the original name, current localized names, reviewed overrides and region (towns) or the country name in the app languages (countries), writing only when the list changes. Eligible locality and first-level region community writes or explicit admin pagination then enqueue `community_place_localization_jobs`. The backfill scans at most 50 community documents per call. Each enqueue reads the page and job, and writes a job only when needed. The backfill also fills missing or changed `localized_search_names` (`1 W` per changed page). |
| `enrichCommunityPlaceLocalizations` | Processes at most 20 due jobs per hour using transactional leases and delayed retries. Reads a shared `place_names` entry first. A cache miss uses at most four GeoNames requests: town search/details, hierarchy and region details. Shared `region_place_names/{geonamesId}` records cache all region languages, with client access denied. Version 2 records mark a completed hierarchy lookup; rebuilds upgrade older records. Updates community enrichment and any existing parent child-summary entries; preserves overrides and unrelated counts. |
| `queueSpotPlaceNames`, `queueEventPlaceNames`, `backfillEntityPlaceNames` | Canonical country/locality and a coarse geographic key select a private `place_name_sources` document and `place_name_jobs` entry. A source is created once per key; subsequent enqueues are idempotent. When an entity's key changes (or it has none yet), the trigger reads `place_names/{key}` once and writes the server-owned `place_key`, `place_names` (localized town and region) and `localized_search_names`, removing stale values; it queues a lookup only when no names are cached. Writes that keep the key cost nothing. Explicit admin backfill scans 50 Spots or Events per call, reuses cached names first and reports `updated` and `queued`. Draft, private, viewer-restricted and community Events do not seed the cache and carry none of these fields. |
| `enrichEntityPlaceNames` | Uses the same lease/retry processor, with at most 20 jobs per hour. Reuses the public town-name cache before contacting GeoNames. Exact lookup coordinates remain in private source records. |
| `publishEntityPlaceNames` | Projects a completed private source to `place_names/{key}`. Publishes only the key, provider, GeoNames ID, names, optional first-level region labels and provider town centroid. No entity IDs, source coordinates, participant data or job metadata are published. |
| `applyEntityPlaceNames` | When `place_names/{key}` changes, queries Spots and Events by `place_key` (200 per page, at most 5,000 per collection per run) and copies the names onto each one whose fields differ. Unchanged names write nothing. Spot and Event previews, the Event discovery projection and Typesense carry the copied names, so cards render localized towns without a lookup per card. |

Each worker queries at most 20 due jobs, reads the source/job to claim a lease,
and reads them again before committing a result. GeoNames failures store a
sanitized category and a future retry time; ambiguous matches wait for review.
The two workers can make up to 160 provider requests per hour in total before
cache reuse. Concurrent misses or trigger redelivery can repeat a lookup.

A Spot or public Event detail load performs at most one additional single-document
Firestore read per uncached geographic key in the app service cache. No lookup is
performed without enough location information. The client checks the provider town
centroid against the entity and falls back to the recorded name for missing,
ambiguous or distant matches. Public list/write access to `place_names` is denied;
`place_name_sources`, `place_name_jobs` and community jobs remain server-only.

## 4. Client interaction boundaries

The Angular/Capacitor app uses
[`FirestoreAdapterService`](src/app/services/firebase/firestore-adapter.service.ts)
so web and native code share collection paths while using their platform SDKs.
It uses [`FunctionsAdapterService`](src/app/services/firebase/functions-adapter.service.ts)
for SDK callables, direct native calls, and same-origin SSR/public-callable proxying.
Callable Auth/App Check tokens are supplied by the Firebase protocols; each
handler still performs its own authorization checks.

### SSR App Check identity and hosting adapters

SSR uses the same Firebase Web SDK and `FIREBASE_APP` injection boundary as the
browser, but it cannot use browser reCAPTCHA, Android Play Integrity, or Apple
App Attest. A Firebase app ID identifies the SSR client in token claims and
metrics; it is public metadata and is not sufficient proof for minting a token.

The hosting-neutral contract is
`SsrAppCheckTokenMinter.mintToken(appId)`. `CachedSsrAppCheckTokenMinter`
deduplicates simultaneous renders, caches the returned short-lived token, and
requests a replacement five minutes before expiry. The resulting token is
provided to the Web SDK through `CustomProvider` before Firestore initializes.
This path performs **0 Firestore reads and 0 Firestore writes**. One uncached
App Hosting mint normally entails metadata/credential discovery when needed,
an IAM `signBlob` request, and an App Check `exchangeCustomToken` request.

The Node/App Hosting adapter is
`FirebaseAdminAppCheckTokenMinter`. It calls Firebase Admin
`createToken(appId)` using Application Default Credentials supplied by the App
Hosting/Cloud Run runtime. It does not store a service-account JSON key or an
App Check debug token. `PKSPOT_SSR_FIREBASE_APP_ID` selects the dedicated SSR
Firebase Web app. If it is absent, SSR deliberately retains the current
unattested behavior so the provider can be deployed and observed before
enforcement; a configured app ID without a usable token minter fails closed.

#### Cloudflare Workers + static assets adapter

Static assets do not require SSR App Check: Cloudflare can serve them directly.
Only requests rendered by the Angular SSR Worker need a token. Running Angular
or enabling Workers' Node.js compatibility does not give the Worker a Google
runtime identity, so the Worker must supply its own implementation of
`SsrAppCheckTokenMinter`; it must not import the App Hosting
`firebase-admin`/ADC adapter.

The Cloudflare build uses `src/main.cloudflare.ts` and
`provideFirebaseCloudflareClient()` as a compile-time boundary from the normal
App Hosting bootstrap. Wrangler enables `nodejs_compat`, which exposes encrypted
Worker bindings through `process.env`. `PKSPOT_SSR_FIREBASE_APP_ID` selects the
dedicated Cloudflare SSR app; `PKSPOT_SSR_APP_CHECK_BROKER_URL` and
`PKSPOT_SSR_APP_CHECK_BROKER_SECRET` configure its token broker. If the app ID
is absent, SSR remains unattested for the pre-enforcement trial. If the app ID
is present but either broker binding is absent, initialization fails closed.

One `pkspot-web` Worker packages Angular's six-locale SSR output and localized
static assets. Angular's generated server entry redirects unprefixed requests
to the preferred supported locale from `Accept-Language` and resolves
locale-prefixed requests with the matching localized server bundle. This keeps
Git integration, runtime secrets, routing, logs, and deployment ownership in
one Cloudflare project.

The Cloudflare adapter must obtain a trusted signing capability without putting
a private key in the static bundle. Preferred order:

1. Workload Identity Federation or another short-lived identity exchange that
   can authorize the Worker to sign the Firebase custom assertion.
2. A narrowly scoped Google-hosted token broker that authenticates the Worker
   and returns only a short-lived App Check token. PK Spot implements this as
   `mintCloudflareSsrAppCheckToken`: it accepts only the configured dedicated
   SSR Firebase app ID, compares the Worker bearer secret in constant time, and
   returns `{ token, expireTimeMillis }` with `Cache-Control: no-store`. The
   Function is capped at two instances to limit runaway compute while the edge
   caches and deduplicates short-lived tokens.
3. A Cloudflare runtime secret containing signing material only as a last
   resort, with rotation and leak response documented before use.

The adapter returns `{ token, expireTimeMillis }`; the shared cache and Angular
Firebase provider remain unchanged. Keep secrets in Worker bindings, never in
`public/`, the static-assets manifest, client environment files, HTML, logs, or
hydration state. Prefer a separate Firebase Web app such as
`PK Spot SSR Cloudflare` so App Check metrics, IAM changes, rollback, and
credential revocation remain independent from App Hosting. Before switching,
run the same localized Spot/event initial-HTML tests with Firestore enforcement
enabled in a non-production project.

### Direct client writes

| User interaction | Primary writes | Immediate backend cascade |
| --- | --- | --- |
| Create/edit profile | `users/{uid}` and `private_data/main` | signup number on create, public-profile sync, follower/visited counters where relevant, Typesense if the external user projection is enabled |
| Follow public account | both `following` and `followers` edge docs | two full edge-count queries, notification intents, user profile projections after count writes |
| Request/accept private follow | `follow_requests` then both edge docs | request/accept notifications and the same count fan-out |
| RSVP | `events/{eventId}/rsvps/{uid}` and client compatibility arrays in `private_data/main` | RSVP recount, reminders, event projection, Spot preview refresh |
| Subscribe to event updates | `live_update_subscribers/{uid}` | reminder reconciliation |
| Create/update/delete event | `events/{eventId}` | normalization, discovery projection, event notifications, Spot/community previews, waitlist reconciliation, Typesense |
| Review Spot | `spots/{spotId}/reviews/{uid}` | full rating recount -> Spot write -> community/search/notification qualification |
| Add/update challenge | `spots/{spotId}/challenges/{challengeId}` | full challenge query -> Spot card aggregate |
| Propose Spot edit | `spots/{spotId}/edits/{editId}` | edit application/review/voting and outcome notifications |
| Create Spot | `createSpotSubmission` callable | atomic empty Spot + CREATE edit + idempotency claim; edit trigger applies payload |
| Report Spot/user/media | report collection or submission callable | public warning/media removal, safety-case projection, Discord, notification intents as applicable |
| Follow community | `users/{uid}/community_follows/{key}` | future event/digest fan-out; merge migration can move the follow |
| Register push client | `users/{uid}/notification_registrations/{registrationId}` | read by delivery; invalid tokens are disabled by the sender |
| Mark notification read/action | notification document or `performNotificationAction` | action can atomically change follow edges or RSVP/private event arrays |
| Upload media | Storage `media_intake/{uid}/{uploadId}/...` | moderation, release, status/review docs, then Spot edit or profile update |
| Contact message | `contact_messages/{id}` | Discord webhook |
| Confirm/delete a check-in | `confirmCheckIn`, `deleteCheckIn`, `deleteAllCheckIns` App-Check-enforced callables | private session/visited state and deferred Spot-activity rollup |
| Log a check-in duration | `setCheckInSessionDuration` App-Check-enforced callable | private session `ended_at`, then the training-summary trigger |
| Read your own Spot ranks | owner-only `users/{uid}/training_ranks/{YYYY-MM}` document | one cached document read; published nightly, never on demand |

Direct writes cost one client write per changed document before rules-dependent
reads and trigger cascades. The native adapter writes mobile-safe plain coordinate
objects; server normalization adds/maintains GeoPoints and search helpers where
supported.

### Client-visible callables

The current source calls (deployment must be verified separately): `getWeather`, `getOsmAmenityTile`,
`resolveMapShortLink`, `beginAgeAssuranceV3`, `updateAgePolicyV3`,
`externalAgeVerificationAvailability`, `beginExternalAgeVerification`, legacy
`updateAgePolicyV2`, `getUserProfile`, `getPublicImportProvenance`, event
registration/ownership/live-update callables, community edit/merge callables,
Spot creation/edit/duplicate callables, notification migration/actions, media
report/moderation callables, the private check-in callables `confirmCheckIn`,
`deleteCheckIn`, `deleteAllCheckIns` and `setCheckInSessionDuration`, the Local
Legend callables `setLocalLegendParticipation` and `deleteMySpotRank`, and
public/admin safety-case callables.
`backfillTrainingSummaries` is an administrator maintenance callable.
The development-only Stripe shop additionally calls `createSupportCheckout` and,
for a signed-in customer, `listMySupportOrders`. The shop stays disabled for
production and native clients.
`recomputeCheckInActivity` and `publishSpotRanksNightly` are daily schedulers, not client callables.
Callables not used by normal UI are maintenance or administrator tools; they
remain listed in the complete inventory below.

## 5. Spot write normalization and fan-out

### `spots/{spotId}` write

`updateSpotFieldsOnWrite` is the main Spot listener:

1. It ignores `typesense`, maintenance IDs, and writes that only change
   `public_import_provenance`.
2. If coordinates changed or the address is unusable, it calls Google reverse
   geocoding and may write a normalized address.
3. It derives `amenities_true`, `amenities_false`, storage thumbnail URLs,
   `name_search`, `description_search`, default `rating`/`num_reviews`, tile
   coordinates, community/landing fields, `bounds_raw`, `bounds_center`, and
   `bounds_radius_m`.
4. When needed, it performs nine z16 neighboring-tile queries, filters candidates
   to 5 metres, and stores `duplicate_check`.
5. It rebuilds every community candidate derived from the Spot's before/after
   address/landing state. First, if a `community_region_overrides` radius in
   the Spot's region covers it and its locality has no merge or published page,
   it absorbs that locality as a `region_override` merge (see below).
6. It writes the Spot only when a derived value changed, preventing an infinite
   self-trigger loop.

Base normalization cost with no geocode/duplicate/community change: `0 R`,
`0..1 W`. Duplicate detection adds 9 queries and the returned candidate reads.
Community cost for each affected candidate is approximately:

```text
active merge query + country Spot query + existing page read + slug query
+ slug conflict reads/writes + event_discovery query + optional child-page query
+ spot_directory read and its changed pages + 0..1 community page write
```

One Spot write then also reads the summary fields of every published town page
(about 250 documents) to refresh the towns nearby.

The exact count varies with candidate scope, existing aliases, merges, and child
communities. This is intentionally a high-fan-out path; use Function logs and
query result sizes when diagnosing a costly Spot update.

Any Spot update can also wake the separately installed Typesense extension and
`onCommunitySpotRecommendationWrite`. The digest trigger writes only on the
transition from not-qualified to qualified.

### Review, challenge, and organization cascades

- Review write: `(V_s + 1) R + 1 W` to rebuild `rating`, `num_reviews`, and histogram.
  The resulting Spot write then runs the normal Spot fan-out above.
- Challenge write: `H_s R + 1 W` to store count and at most three released,
  media-bearing challenges, ordered by completion and post count. It then runs
  the Spot listener, but community rebuild is skipped when no community source
  field changed.
- Organization identity update: `S_stewarded + S_managed` query reads and
  `2 * (S_stewarded + S_managed) W`: one embedded Spot snapshot and one
  organization index document per relationship. Spot writes then normalize and
  can sync search/community data.

### Spot creation

`createSpotSubmission` reads the idempotency claim and user in a transaction.
For a first attempt it writes exactly three documents: an empty Spot, a CREATE
edit, and `spot_create_submissions/{hash}`. A replay reads the same two documents
and updates only the claim. `applySpotEditOnCreate` applies the CREATE edit and
records hourly diagnostics; deterministic submission IDs prevent duplicate
Spots when the client retries.

## 6. Events, RSVP counts, and embedded previews

### Event normalization

`updateEventFieldsOnWrite` makes the event model additive and backward compatible:

- `publication_state` and legacy `published` are kept consistent.
- Missing defaults are added for visibility, discoverability, kind,
  schedule/lifecycle/priority, attendance, notification policy, and private
  viewer policy.
- An explicit normalized kind adds a closest legacy category for old clients.
- Valid organization owners receive compatible access defaults.
- Legacy exact timing remains available while server-derived timestamp seconds,
  location/bounds/promo helpers, series-role/qualification keys, venue flags,
  time zone, and fallback description are maintained for search.
- Invalid normalized fields are logged; existing invalid choices are not
  silently replaced.

The handler uses the event snapshot in the trigger and performs `0..1 W`.
That write is loop-safe because only changed fields are written.

### Public discovery projection

Every canonical event write invokes `syncEventDiscoveryOnEventWrite`:

- globally discoverable, public, published events with a name/start/end become
  `event_discovery/{eventId}`;
- private, limited, draft, deleted, or incomplete events delete that projection;
- legacy timestamp-shaped maps are converted back to Firestore `Timestamp`s;
- the projection copies only `EVENT_DISCOVERY_FIELDS`, including `rsvp_counts`.

The function reads the current event in the same transaction that writes the
entry, because triggers can run out of order.

Cost: `1 R + 1 W` or `1 R + 1 D` per canonical event write. The projection is disposable and
must never become a write source.

### Worked RSVP cascade

Suppose the event has `R_e` RSVP documents, links to `S` unique Spots, and affects
`C` community keys.

1. Client writes one RSVP document: `1 W`.
2. `countEventRsvpsOnWrite` reads all `R_e` RSVP docs and writes one exact
   `{going, interested, notgoing, total}` aggregate to the event:
   `R_e R + 1 W`.
3. `onEventRsvpNotificationWrite` reads the event for Going/Interested, then
   reads one subscription and up to three deterministic reminder intents; it
   writes/cancels at most three intents. Removing an RSVP reads up to three
   intents and updates only unsent ones.
4. The event write invokes normalization (`0..1 W`), notification-source logic,
   waitlist reconciliation (normally no-op), and the discovery projection:
   `1 W` to `event_discovery/{eventId}`.
5. `syncSpotUpcomingEventsOnEventWrite` notices `rsvp_counts`. For every affected
   Spot it reads that Spot, queries all `E_s` discovery events linked to it,
   sorts/filter them, retains at most two, and writes the Spot only if different:
   `S * (1 + E_s) R + 0..S W`.
6. Each changed Spot preview may wake Spot normalization and the Typesense
   extension. The Spot listener normally performs no write because
   `upcoming_events` is not a community-source/helper field.

Therefore the core application-code formula for an RSVP that changes every
linked preview is:

```text
Reads  = R_e + reminder reads + S * (1 + E_s)
Writes = 1 RSVP + 1 event aggregate + 1 event_discovery + up to 3 intents + S Spots
```

Community event preview incremental refresh deliberately does **not** include
`rsvp_counts` in its change detector, so an RSVP-only update does not rewrite
community pages. A later full community rebuild will copy the then-current RSVP
aggregate into its event preview. Event and Spot event cards should be compared
against the canonical event first when debugging a mismatch.

### Spot event preview repair

`backfillSpotUpcomingEvents` reads all `E` discovery events once, deduplicates
their linked Spot IDs, then for each Spot performs `1 + E_s R` and `0..1 W`.
It does not scan every Spot. It deletes the maintenance trigger on completion.

### Community event previews

On relevant discovery changes, `rebuildCommunityEventPreviewsOnEventWrite`
uses the union of before/after community keys. Per community it reads `E_c`
linked discovery documents plus the page (`E_c + 1 R`) and writes the page only
when the two-event preview changed (`0..1 W`). It includes published,
non-expired events starting within six months, ordered by start.

### Event registration and waitlist

`registerForEvent` transactionally reads event, user, admission state, existing
registration, and any membership/access documents needed for visibility and
eligibility. It writes the registration and admission state (`2 W`).
`cancelEventRegistration` reads the same base documents plus at most one
waitlisted registration and writes the cancellation, optional promotion, and
state (`2..3 W`). Promotion creates a deterministic notification intent.
Capacity/lifecycle changes can drain the waitlist in pages of at most 200,
up to 25 transactions; each page reads event, state, and returned waiters and
writes every promoted registration plus the state.

## 7. Community pages

Community pages combine generated and authored data:

- generated: membership, priority-sorted Spot previews, standout/category picks,
  top-rated/dry sections, counts, bounds, tiles, breadcrumbs, child communities,
  event previews, aliases, and merge redirects;
- preserved authored data: links, public-safe info cards, resources,
  organisations, athletes, events, selected image, and Maps place ID;
- private signed-in link-card details: `community_pages/{key}/private_info/link_cards`;
- the list of all Spots: `community_pages/{key}/spot_directory/{page}`, generated,
  public to read one page at a time.

A community is published only after `COMMUNITY_PAGE_MIN_SPOTS`. Generated legacy
sections retain at most 10 Spots, standout picks at most 4, category/fallback
picks at their constants, child communities at most 200, and event previews at
most 2. Spot ordering uses the shared `getSpotPriority` policy.

`places` holds the parkour gyms (only the type "parkour gym", at most 12), the
parkour parks and the other indoor options (at most 6 each), from A to Z.
`counts.gyms` and `counts.parks` count all of them. The pick section "parkour"
repeats some of them for apps up to 1.3.3. `nearby_communities` holds up to 6
published towns within 50 km, the nearest first.

Every Spot of a community is in its `spot_directory`, from A to Z with 100 Spots
per document. The website shows one document per page (`/map/communities/<slug>`,
then `/page/2` and so on), so that each Spot has a plain link in the HTML from
the server. `scripts/live-checks/community-spot-links.mjs` checks this. The
directory is written before the page itself, and only its changed documents.

### Incremental Spot rebuild

For every before/after community candidate, the generator queries all Spots in
that country and filters membership in memory. It reads existing merge/page/slug,
event preview, and possible child-community data, then conditionally writes the
page and aliases. It subsequently refreshes the affected country page's embedded
children and the towns nearby on all town pages. A location/address/landing change can therefore rebuild both old and
new locality/country candidates.

### Full rebuild

`rebuildAllCommunityPages` performs:

```text
N_spots R
+ N_merges R
+ per generated community: existing page/slug/conflict/event/child/directory reads
+ N_existing_pages R
+ per written/deactivated community: page, alias and changed directory writes
+ country child refresh and nearby town reads/writes
+ 1 maintenance warning write or delete
+ 1 trigger status write
```

Before rebuilding, the manual trigger reconciles region override merges, which
adds two country Spot queries per country with an override.

This is not a cheap per-request operation. It is a maintenance job and should be
run with the production checklist and logs open.

### Community region overrides

`community_region_overrides/{targetKey}` (server-only) stores a country, a
first-level region, a fixed centre, and `radius_km` for one locality community.
Every locality of that region whose Spot centre lies within the radius, and
that has no explicit merge and no published page of its own, is stored as an
ordinary `community_merges` record with `source_origin: "region_override"` and a
redirect placeholder page. All merge readers therefore work unchanged. The
nearest centre wins where radii overlap, and override targets are never
absorbed. The country check means an override never crosses a border.

- Saving or removing an override reconciles its country (two country Spot
  queries, page reads per locality, and one merge write batch per added or
  released locality), then runs the full rebuild.
- Spot writes and import completion only add localities. A Spot write reads the
  overrides of its country (one query) and runs the country reconcile only when
  its unmerged locality falls inside a radius.

### Import completion and provenance

An import write first compares its sanitized public provenance. When it changes,
two Spot queries find legacy `import_id` and `source` links. For every block of
up to 200 unique Spots a transaction re-reads the import and each Spot and writes
only changed projections. Approximate cost for `S` unique linked Spots:

```text
Reads  = query results (up to 2S, deduplicated in memory) + S + ceil(S/200)
Writes = 0..S
```

Provenance-only Spot writes are ignored by normal Spot/community normalization,
but may still wake external infrastructure configured directly on the collection.

When an import reaches `COMPLETED`/`PARTIAL`, the Spots may still lack `landing`,
because their own triggers look up the address first. The community rebuild waits
for it while Spots keep finishing, and gives up 60 seconds after the last one or
after 5 minutes in all. It then removes `community_rebuild_deferred` from every imported Spot, reads the
Spots again, queries each affected country once, regenerates affected pages, and
writes one maintenance result. A Spot that gets its `landing` after that rebuilds
its community itself; if it happens during the rebuild, a full rebuild is requested. Deferred writes prevent every imported Spot from rebuilding
communities independently while the chunk is loading.

## 8. Users and social aggregates

### Profile creation and public projection

- New `users/{uid}`: `assignSignupNumberOnCreate` transaction reads the fresh
  user and `counters/users`, then writes both (`2 R + 2 W`). A retry with an
  assigned number exits.
- Every user write: `syncPublicUserProfileOnWrite` transaction reads the user
  and existing public projection (`2 R`) and writes/deletes at most one public
  profile. Only adult opted-in public fields are projected.
- `getUserProfile`: always reads the target (`1 R`). Owner/public reads stop
  there. Every other read adds the target's `user_age` (`1 R`): an account
  with a known age under 16 is not found by anyone but its owner and admins.
  Restricted signed-in viewers add the viewer read and, depending on
  audience, follower and reciprocal-follow reads: maximum `5 R` total.

### Counts and explicit check-ins

- Like write: `L_post R + 1 W` for `posts.like_count`.
- Follower write: `F_u R + 1 W` for `users.follower_count`.
- Following write: `F_u R + 1 W` for `users.following_count`.
- Legacy `users/{uid}/check_ins` documents continue to maintain old visited
  markers. New check-ins do not use that direct client write path.
- `confirmCheckIn` requires Auth and App Check, reads the user, Spot, dedupe,
  hourly-rate, private-data, per-Spot count, integrity record, and up to 20
  recent sessions. It writes or extends one private `source: check_in` session,
  a lookup, per-Spot reference count, dedupe/rate state, an aggregate
  contribution, and a rollup request. The client location is used only in the
  transaction to apply the 50 m / 50 m-accuracy check and is never written.
  The prior accepted Spot and server time enforce the impossible-travel check;
  no prior device coordinate is retained.
- `deleteCheckIn` removes one opaque occurrence from the private session and
  deletes its lookup/contribution. It reads the per-Spot and legacy marker plus
  a bounded legacy-check-in query, decrements the new-style reference count,
  and removes `visited_spots` only after the last new-style occurrence while
  preserving a legacy marker. `deleteAllCheckIns` repeats that same deletion
  for the user's lookup documents. Neither operation changes an authored
  training-log entry.
- `recomputeCheckInActivity` runs once daily at 03:30 Europe/Zurich. For each
  affected Spot it scans accepted contributions in the last 30 days, counts
  distinct accounts, and writes only `2–4`, `5–9`, `10–24`, or `25+` to
  `spot_activity_public/{spotId}` when at least two accounts qualify. It deletes
  the public summary otherwise and deletes expired contribution documents. The
  public summary is a one-time `get` client read, never a listener.
- Training summaries: every session write triggers one transaction per affected
  month: one range query over that month's sessions (about `S_month R`), up to
  one lookup read per older check-in visit without a `verified` flag, then
  `1 W` for the month plus `1 W` per affected Spot tally. Afterwards it reads all
  of the person's month summaries (`M R`) and writes `1 W` per affected Spot in
  `training_spots`. If the month has published ranks it reads that document
  (`1 R`) and rewrites it only when a rank must be withdrawn.
- Spot ranks: the nightly job reads every open-month tally once (`T R`), writes
  `1 W` per tally whose published rank changed plus `1 W` per affected person's
  `training_ranks` month, and on finalization `1 W` per ranked person and one
  delete per tally. Clients read their own rank documents (`1 R` per month).
  Account deletion removes check-ins through the regular deletion path, then
  the private training collections, summaries, rank history and tallies.
- Private-data write: computes unique visited IDs from the trigger payload and
  performs `1 W` to `users.visited_spots_count`.

The count functions currently recount full subcollections rather than using
distributed counters. Their cost grows linearly with the relationship count.

### Age assurance

Age-policy callables read the authenticated user and platform signal/evidence
documents, then write `users.age_policy` plus short-lived challenge/evidence
state as applicable. The v3 flow keeps ranges/evidence strength, not exact
birthdays, in the product model. The OneID implementation is an unreleased,
disabled-by-default foundation with unresolved review blockers tracked in
`DEPLOYMENT_TASKS.md`; this description is not evidence of production readiness.
The configured OneID hosted product can offer multiple methods and fallbacks.
Only threshold scopes are requested; underlying document/bank/mobile/eID steps
stay with the provider. New records label the configured product as external
verification rather than guessing a bank evidence category. Structured backend
logs contain stage/outcome/safe error code only. Owner-only status recovery handles
browser closure and lost responses; no callback query value grants client eligibility.

The optional OneID boundary creates a private,
single-use attempt bound to the Firebase UID and sends only opaque state to
OneID. Its HTTPS callback validates OIDC issuer/audience/nonce and PKCE, obtains
the authoritative `age_over_18` result server-to-server, and stores only the
outcome, policy metadata, and a hashed transaction reference. A browser redirect
cannot grant access. `cleanupAgeAssuranceChallenges` deletes expired challenge
documents; `invalidateAgeAssuranceApprovals` is an admin dry-run/apply maintenance
path. Legacy `updateAgePolicy` and `updateAgePolicyV2` remain exported for
released-client compatibility.

A parent can withdraw the approval for the app in the store. To match that
notice to an account, `finishAppleAgeAssurance` and `updateAgePolicyV3` keep a
SHA-256 of the store's identifier (Apple app transaction ID, Play install ID)
in the server-only `age_store_links`, only for accounts the store does not
report as 18 or older. Apple's notice arrives at `appStoreServerNotifications`;
Google's list is imported with `scripts/import_revoked_install_ids.cjs`. The
restriction ends with the next bound store signal that carries an age range.
The links are deleted with the account.

Every account declares an age band (under 13, 13–15, 16–17, 18+), written
only by `setAgeDeclaration` to the owner-only `user_age/{uid}.age_declaration`.
The server combines the band, platform evidence and, for a declared 18+ band
only, location evidence into the `user_age/{uid}.age_eligibility` decision,
which also keeps the last IP region; the lower age always wins. Because
`users/{uid}` can be read by others before the profile privacy cutover, it
only carries the server-computed `adult_features` flag, which every 18+
feature reads through one shared rule (`src/db/utils/age-eligibility.ts`).
`setAgeDeclaration`, `refreshAgeEligibility`, protected actions, the
restrict-list pass and `syncPublicUserProfileOnWrite` (when `age_policy`
changes) keep the flag current. Location evidence is a Worker-signed IP
region token, plus, for calls whose App Check app id is a native app, the
store country, optional coarse GPS (reduced to a country or US state on the
server and discarded) and platform age-law flags. The store country and
coordinates are never stored; the store country is used only in the native
evaluation that receives it. A restricted store country or a platform
age-law flag is a residence signal and locks 18+ features (decision
`suspended`: flag cleared, profile private, public community events
unlisted); web and action checks keep the lock until a native refresh sees
the store country clear or verified evidence arrives. A restricted IP or GPS
region alone only pauses new 18+ actions (decision `paused`: the flag and
existing public content stay). `age_regions/{code}` is a default-allow
restrict list; `onAgeRegionWritten` and the daily `dailyAgeMaintenance` job
pause stored self-declared decisions whose last IP region became restricted
(also when an entry's start date passes) and lift IP pauses when an entry
expires. A native refresh returns the start date of an entry for the store
country within 90 days, without storing it. An account that declares under 13 is suspended through
`moderation_state` and deleted by `dailyAgeMaintenance` after 30 days.
An `age_regions` entry can also carry `minimum_account_age` (a minimum
above 13 set by law where a person lives, for new accounts from one date and
for existing accounts from an optional later one). For every band from 13 up,
`refreshAgeEligibility` checks the residence (the store country, or the IP
region for accounts the app never checked) and stores only the result in
`user_age/{uid}.minimum_age_check`: the source, the lowest allowed band and,
while a minimum applies, the entry code. An account whose declared or store
band is below it gets the same 30-day suspension, with
`deletion_reason: "regional_minimum_age"`; sign-up refuses such a band before
creating an account. While no entry has a minimum, the app sends no region
evidence for bands 13 to 17 (the evidence-free call reports
`minimum_account_age_rules`), so nothing about where such an account is gets
collected.
Following is for people aged 16 and over, everywhere. A known age under 16
(the declared band or an Apple or Google band, whichever is lower) means no
follows, followers or follow requests in either direction: the Firestore
rules refuse them, `setAgeDeclaration` and `syncPublicUserProfileOnWrite`
remove the existing ones (`removeAllFollowsOf`), and `getUserProfile` does
not return the profile to other people. Accounts without a known band keep
their follows, because released apps cannot ask for one.
Declaring under 16 withdraws Local Legend and deletes its data. The
admin-only switch document `age_settings/self_declaration` (`enabled: true`;
missing means off) keeps self-declared access off until release; while it is
off no location evidence is evaluated. Functions and the Firestore rules read
the same document, so switching off refuses new 18+ exposure at once, and
`onAgeSelfDeclarationSwitchWritten` then clears self-declared flags.

## 9. Media Storage pipeline

### Moderated intake

Normal uploads enter `media_intake/{uid}/{uploadId}/{filename}` with destination
and target metadata. `processMediaIntakeUpload`:

1. parses and validates path/metadata;
2. writes `media_upload_reviews/{uploadId}` as scanning and
   `media_upload_status/{uploadId}` as processing (`2 W`);
3. downloads the object, validates type/content, strips reliance on client
   claims, hashes it, and invokes the media safety provider;
4. on allow, writes one approved Storage object, applies one target side effect,
   updates review and status (`2 W`), and deletes the intake object;
5. for a Spot, it first reads the upload status (`1 R`). Older clients create
   an individual APPEND edit; reserved submissions defer attachment until all
   files have an outcome. The status trigger transaction reads the submission,
   its statuses and approved reviews, then creates one deterministic APPEND edit
   containing approved files. The edit application merges media transactionally
   so concurrent submissions cannot overwrite each other;
6. for a profile, it updates the user (`1 W`), which refreshes the public profile;
7. on a flagged result, it writes review/status plus one scanner report and,
   for reportable matches, one restricted safety incident. Those writes invoke
   report/safety-case projections and notifications.

Object-finalize triggers can run more than once. Review IDs, upload IDs, released
object metadata, and side-effect existence checks provide convergence. Spot edit
existence checks currently scan all edits for that Spot when replay repair is
needed (`E_spot R`).

### Image and video derivatives

- Eligible image finalize: download one object, generate 200/400/800 derivatives
  (optionally 1600 in maintenance), save each derivative without EXIF/GPS, and
  move the original under `resized_originals/`. Derivative finalizes are ignored.
- Video finalize: download original, create compressed MP4 and thumbnail, upload
  two objects, then delete original. `comp_` files are ignored by the video
  handler; the thumbnail can enter the image-resize handler unless excluded by
  its path/name rules.
- These operations have no normal Firestore cost. Maintenance backfills list
  Storage objects and write one summary/delete one trigger document.

`markMediaUploadSafe` is an admin-only release path. It reads the review and
approved/quarantine objects, prevents release of reportable matches, applies a
missing target side effect, updates review/status/report, creates a moderation
action, and deletes quarantine. The exact operation count depends on audit vs.
intake and whether the approved object or side effect already exists.

`markMediaUploadFalsePositive` records an administrator's false-positive decision
and resolves the scanner report transactionally, without writing Storage, target,
profile, or publication state. The review becomes `dismissed`. Incident escalation
links the review and report to one incident; normal release and preview are then
blocked. Release holds a review lock so it cannot race those decisions. Automated
retries and audits retain manual decisions and incident holds.

## 10. Notifications

### Durable intent and feed projection

Producer triggers create deterministic `notification_intents/{intentId}` docs.
Every intent write invokes `onNotificationIntentWrite`:

- unchanged feed-relevant fields: `0 R / 0 W`;
- create/update: `1 R` for recipient private preferences + `1 W` to
  `users/{uid}/notifications/{intentId}`;
- delete: `1 W` to mark the feed projection inactive.

`onImmediateNotificationIntentCreate` also calls the same projection helper and
immediately claims due intents. Because the generic write trigger runs too, a
new due intent can cause two preference reads/feed writes; the deterministic
same-data projection makes this convergent but it is still logical work.

### Delivery

`sendDueNotificationIntents` runs every minute. Each run performs two queries,
each limited to 100: stale `processing` intents and due `pending` intents. It
rewrites every stale result to pending. Each due intent:

1. transactionally reads and claims the intent (`1 R + 1 W`);
2. conditionally reads event/subscription/community-follow validity;
3. reads recipient private preferences (`1 R`);
4. queries up to 500 enabled notification registrations (`N_reg R`);
5. sends FCM batches grouped by locale/platform;
6. disables each invalid registration (`0..N_invalid W`);
7. writes final sent/skipped/retry/failed state (`1 W`).

The intent is tried at most three times, five minutes apart. FCM acceptance is
stored in privacy-safe delivery diagnostics but does not prove OS display, click,
or action handling.

### Producers and fan-out

- Follow/report/edit/community-info triggers generally read 0..3 source/target
  docs and create/cancel one deterministic intent.
- RSVP reminders support offsets 24h, 2h, and 30m. One RSVP relationship can
  read one subscription plus three existing intents and write at most three.
- Event source changes read all RSVP recipients and, when updates are allowed,
  all live-update subscriptions, then create/cancel/re-time intents per recipient.
- Community event discovery expands merge keys, queries every matching follow
  document in pages of 500, reconciles existing event intents, and writes at
  most one intent per unique recipient.
- A newly qualifying Spot similarly queries followers and writes one digest item
  per unique recipient after reading each recipient's time zone.
- The 15-minute digest job reads at most 500 due items. For each item it re-reads
  the Spot and every relevant follow. It creates at most one intent per
  user/week and updates every consumed item.

### Notification actions

`performNotificationAction` starts with three transaction reads: intent, user
feed projection, and undo state. The selected action adds event/user/edge reads
and atomically writes the relationship or RSVP, compatibility private arrays,
undo record, and feed action state. Those edge/RSVP writes invoke the same count,
reminder, and projection cascades as direct client actions.

## 11. Reports, moderation, and safety cases

Legacy report sources are:

- `spots/{spotId}/reports/{reportId}`
- root `reports/{reportId}` for media/scanner reports
- legacy `media_reports/{reportId}`
- `user_reports/{reportId}`
- `moderation_actions/{actionId}`

New authenticated Spot and media reports use a canonical open-report claim keyed
by `(uid, target)`. A retry or edit updates that record; a withdrawal, resolution,
or dismissal makes a later new report possible. During the compatibility window,
direct older-client Spot writes are folded into that same canonical record and
the extra documents are marked `superseded`. Only the canonical-acceptance
transition sends the moderation intake signal and creates its safety case.

Report reasons and private details are never exposed to other users. A Spot's
public warning is rebuilt from all active reports using a fixed severity order;
one report update costs the claim/report transaction, `R_reports`, and one Spot
projection write. Withdrawing closes only a pending linked safety case as
reporter-withdrawn; it never restores moderated or scanner-removed media.

Safety administration is intentionally variable and potentially destructive:
case decisions can create moderation actions, update subject documents, remove
or hold media, restrict user/public profiles, archive subcollections under
`safety_case_holds`, write event/outbox records, and later restore held data.
Use the case event trail, hold document, source report, and moderation action as
a unit. Never estimate a decision as a single write; inspect the selected action
and subject kind in [`safetyCaseAdminFunctions.ts`](functions/src/safetyCaseAdminFunctions.ts).

Maintenance paths (`backfillSafetyCases`, `runSafetyDataCleanup`, reporter
identity backfill, report-warning migration, Typesense resync, metrics aggregation,
and security-metadata cleanup) deliberately scan entire collections or bounded
expiry queries. Their result counts and maintenance docs are the authoritative
per-run totals.

## 12. Imports, search, caches, and sitemap

### Import chunks

One chunk processing attempt reads its import (`1 R`), marks the chunk processing
(`1 W`), writes one deterministic Spot per valid row (`S W`), then transactionally
re-reads import and chunk (`2 R`) and writes both completion counters (`2 W`).
Failure writes the chunk, reads import, and writes import (`1 R + 2 W`). Stable
Spot IDs make retries overwrite rather than duplicate. Each Spot write invokes
normalization, but `community_rebuild_deferred` suppresses incremental community
regeneration until import completion.

### Public import provenance compatibility

`getPublicImportProvenance` has a per-warm-instance 15-minute, 1,000-entry cache.
On a cache hit it performs `0 R`. On a miss it queries up to one Spot by
`import_id`, then if empty up to one by `source` (`1..2` query reads/minimum
charges). If the Spot lacks the projection, it reads the import (`+1 R`). The
rate limiter is also per instance, not a globally exact quota.

### Typesense

Checked-in contracts:

- `typesense_spots_v2`
- `typesense_events_v1` aligned to the public `event_discovery` shape
- `typesense_communities_v1`
- `typesense_users_v1` sourced from public profiles when enabled

The schemas live in [`typesense/`](typesense/) and are verified against Firestore
field maps by
[`typesense-alignment.spec.ts`](src/db/schemas/typesense-alignment.spec.ts).

### Production extension inventory (observed 2026-09-17)

The currently installed `typesense/firestore-typesense-search@2.1.0`
extensions all use the Typesense Cloud Zurich host
`g5re3ouiqm0j8bc9p-1.a1.typesense.net`, Firestore database `(default)` in
`eur3`, and run their own Functions in `europe-west6`. Their admin API key is
external secret state and is deliberately not recorded here.

`search.pkspot.app` is the Cloudflare-proxied stable hostname for that same
Cloud cluster. It returned `GET /health` as HTTP 200 through Cloudflare's Zurich
edge on 2026-09-17. The checked-in production and CI client configurations use
this hostname; already-released clients still use the direct Cloud hostname
until their normal update path reaches them.

| Extension instance | Firestore source | Typesense collection | Field selection |
| --- | --- | --- | --- |
| `firestore-typesense-search` | `spots` | `spots_v2` | Explicit public/search helper allowlist: name, search text, thumbnails, rating, address, amenities, type, access, geometry, report state and force-sync fields. |
| `firestore-typesense-events` | `event_discovery` | `events_v1` | Unset, so the extension receives every field from the public disposable discovery projection. |
| `firestore-typesense-search-communities` | `community_pages` | `communities_v1` | Unset, so the extension receives every field from the generated public community page. |

There is no production user-index extension. Any future `users_v1` sync must
read only `public_user_profiles`, and index only profiles with explicit
`public_search == true`; it must never read from `users` or private
subcollections.

The custom Functions replacement will preserve those source boundaries and use
explicit typed projections rather than forwarding arbitrary Firestore fields.
It must remain idempotent for at-least-once, unordered Firestore events and
support a checkpointed backfill and reconciliation pass. The managed Firebase
Extensions service is being sunset, so this is planned migration work rather
than an assumption that the installed instances can be reconfigured forever.

Community localization needs distinct display and search contracts. Add
`place_localization.names: object` and `place_name_overrides: object` to the
Typesense collection as returned, `index: false` fields, alongside the existing
`place_localization.region.names` object. This preserves each locale-to-name
mapping so clients can choose the active locale, with reviewed overrides taking
precedence. Add a separate bounded `localized_search_names: string[]` indexed
field containing only the approved localized locality and region strings used
for matching. It must not replace canonical names/slugs or index the full
localization object.

### Weather and OSM caches

- `getWeather`: one cache read; fresh hit returns. Expired hit adds one delete.
  Miss calls the selected upstream and writes one cache document. Alert attachment
  can add alert-cache reads/writes. Cleanup runs every five minutes, queries two
  cache collections with a 150 limit each, and deletes every returned doc.
- `getOsmAmenityTile`: one initial cache read, then a transaction/lease read-write
  on stale/miss; a successful upstream fill writes one cache document. Failure
  writes backoff state and can return stale data. Daily cleanup runs at most four
  queries of 300 and deletes all results.
- `resolveMapShortLink`: no Firestore operations. It performs at most six HTTPS
  requests (initial plus five redirects), validates every hop, and returns only
  supported Google/Apple Maps destinations.

### Sitemap

Both sitemap handlers use the same generator. Each run streams:

```text
all Spots + opted-in public user profiles + all community pages
+ all event_discovery docs
```

That is `N_spots + N_public_users + N_communities + N_discovery_events` document
reads, followed by one write/make-public operation per sitemap file and batched
IndexNow network submissions for only the new, changed, or removed URLs
compared against the private `internal/sitemap-indexnow-manifest.json` snapshot
in Storage. Static pages and opted-in user profiles go into
`sitemap-pages-<n>.xml`, communities into `sitemap-communities-<n>.xml`,
events into `sitemap-events-<n>.xml`, and Spots into `sitemap-spots-<n>.xml`,
each below the protocol limits; `sitemap.xml` is their index and is written
last, and unreferenced child sitemap files are deleted once they have aged past
the 48-hour retention window for cached indexes. `<lastmod>` is
omitted when a page has no true update timestamp. The web
redirects all `/sitemap-<group>-<n>.xml` files to Storage, so its release goes
live before a generator that starts emitting split files. It emits only the
canonical `pkspot.app` host from the sitemap helper constants;
`origin.pkspot.app` is not a data source.

## 13. Maintenance and debugging rules

1. Start from the canonical document, not the UI that exposed the mismatch.
2. Follow the exact trigger chain in this document and compare update timestamps,
   source IDs, and aggregate values at every projection hop.
3. Check whether the relevant Function version is actually deployed. A local
   source fix does not repair production projections by itself.
4. Search Function logs by canonical document ID, trigger path, intent ID,
   upload ID, import ID, or safety case reference. Do not log raw Auth action
   codes, pasted map URLs, notification tokens, emails, or private report text.
5. For a projection mismatch, first decide whether the source changed, the
   projection trigger failed, or a later stale write won. Firestore trigger order
   is not guaranteed.
6. Prefer the documented idempotent backfill/maintenance trigger. Do not hand-edit
   many projections unless the generator cannot reconstruct them.
7. Before running maintenance, estimate formulas using production counts and
   verify retry/resume behavior. A maintenance document records intent; it does
   not authorize a production deployment or data mutation.
8. After repair, verify the canonical document, every intermediate projection,
   Typesense if applicable, and one old-client-compatible read shape.

### Common mismatch trails

| Symptom | Compare in this order |
| --- | --- |
| Event page RSVP count differs from Spot card | RSVP subcollection -> `events.rsvp_counts` -> `event_discovery.rsvp_counts` -> matching `spots.upcoming_events[]` |
| Event missing from search/map | canonical publication/visibility/discoverability/timing -> `event_discovery` -> Typesense Event document -> client filters |
| Community ordering/count wrong | canonical Spot rating/access/report/media -> Spot helper/landing fields -> regenerated `community_pages` sections -> Typesense community document/client fallback |
| Spot search differs from Spot detail | canonical Spot -> normalization helper fields -> Typesense Spot doc -> search filter/sort parameters |
| Notification visible but push missing | producer source -> intent active/status/send time/preferences -> feed projection -> registration query -> delivery diagnostics -> OS/client click handler |
| Media upload stalls | intake object/metadata -> review -> status -> safety result -> approved object -> Spot edit/profile side effect -> derivative object |
| Attribution missing | Spot `public_import_provenance` -> import link and private import source -> compatibility callable/cache |
| Public profile stale | `users/{uid}` privacy/age/public flags -> `public_user_profiles/{uid}` -> Typesense/sitemap |

## 14. Complete deployed Function inventory

This inventory is generated conceptually from the exports in
[`functions/src/index.ts`](functions/src/index.ts). The regression test at
[`backend-data-flow-documentation.spec.ts`](src/backend-data-flow-documentation.spec.ts)
fails when an exported Function is not named in this document. Functions that
share a row use the same module/domain; individual handlers can have different
authorization and data-dependent operation counts, so follow the source link
before invoking an administrator or maintenance callable.

### Spots, ratings, challenges, and organizations

| Export | Trigger/interface | Primary interaction and cost shape |
| --- | --- | --- |
| `updateSpotFieldsOnWrite` | write `spots/{spotId}` | Main normalization/community path in section 5; 0..1 Spot write plus data-dependent geocode, duplicate, and community work. |
| `updateAllSpotsWithTypesenseFields` | create `maintenance/run-backfill-typesense-fields` | Reads all Spots, writes each runtime Spot for which the helper returns fields, then deletes trigger: `N R + 0..N W + 1 D`. Unlike incremental normalization it does not diff returned fields against persisted values. |
| `backfillAllSpotsWithLandingFields` | create `maintenance/run-backfill-landing` | Reads all Spots, writes each runtime Spot for which the helper returns fields, retains/updates trigger status: `N R + 0..N W + 1 W`. |
| `auditReservedSpotSlugs` | create `maintenance/run-audit-reserved-slugs` | One point read per reserved slug, one `in` Spot query, one status write. |
| `detectDuplicateSpots` | create `maintenance/run-detect-duplicate-spots` | Paged full Spot scan; nine tile queries per geolocated Spot; one Spot write per runtime Spot; state start/end and trigger delete. |
| `updateAllSpotAddresses` | create address maintenance doc | Reads all Spots, may call geocoder and write each; writes progress/result and cleans trigger as implemented. |
| `computeRatingOnWrite` | write `spots/{spotId}/reviews/{reviewId}` | Transaction: `(V_s + 1) R + 1 Spot W`; stores rating 0 when no review is left, and skips a deleted Spot. |
| `setTopChallengesForSpotOnWrite` | write `spots/{spotId}/challenges/{challengeId}` | `H_s R + 1 Spot W`; embeds at most three. |
| `syncVerifiedSpotOrganizationSnapshots` | update `organizations/{organizationId}` | Two Spot queries; two writes per linked relationship. |
| `previewSpotDuplicateResolution` | admin callable | Reads report/source/candidate Spot and related metadata; dry preview only. |
| `resolveSpotDuplicate` | admin callable | Transactional/checked merge, report resolution, source cleanup, and downstream Spot normalization; cost depends on selected duplicate plan. |

Source modules: [`spotFunctions.ts`](functions/src/spotFunctions.ts),
[`spotAddressFunctions.ts`](functions/src/spotAddressFunctions.ts),
[`spotRatingFunctions.ts`](functions/src/spotRatingFunctions.ts),
[`spotChallengeFunctions.ts`](functions/src/spotChallengeFunctions.ts),
[`organizationFunctions.ts`](functions/src/organizationFunctions.ts), and
[`spotDuplicateFunctions.ts`](functions/src/spotDuplicateFunctions.ts).

### Spot creation and edits

| Export | Trigger/interface | Primary interaction and cost shape |
| --- | --- | --- |
| `createSpotSubmission` | authenticated callable | Reads claim+user; first call writes Spot+edit+claim, replay updates claim; section 5. |
| `recordSpotCreateGuardBlock` | authenticated callable | Transaction reads/writes claim and writes one hourly metric. |
| `getSpotCreationDiagnostics` | admin callable | Reads hourly metrics plus two bounded claim queries. |
| `cleanupSpotCreateSubmissions` | daily schedule | Reads at most 400 expired claims and 100 metrics; deletes all results. |
| `applySpotEditOnCreate` | create `spots/{spotId}/edits/{editId}` | Validates/applies eligible create/update edits, writes Spot/edit/user statistics/metrics as needed; source- and review-policy-dependent. Never lets an edit change `source_posts` (admin-written Instagram post links), and keeps the stored credit fields (`attribution`, `source_page_url`, `attribution_text`) of every media item an edit keeps. Every applied edit stamps `time_updated`, which the sitemap and community pages read; ratings and other background writes do not touch it. |
| `reviewVerifiedSpotEdit` | organization/admin callable | Reads edit/Spot/reviewer relationship and writes decision plus applied Spot changes where approved. Refuses (`aborted`) an approval that would overwrite a field changed after the edit was written. |
| `listOrganizationSpotEdits` | organization/admin callable | Reads the pending edits of one organization, or the pending and rejected edits of one Spot, that the caller may review. Firestore rules cannot allow this list for every organization in `review_organization_ids`. |
| `setSpotOrganizationRelationship` | organization/admin callable | Transactionally updates Spot relationship and organization index documents. |
| `evaluateSpotEditVotesOnVoteWrite` | write edit vote | Reads edit/votes/eligibility as needed; finalizes and may apply the Spot edit. |
| `evaluatePendingSpotEditVotesOnSchedule` | hourly schedule | Reads pending vote-eligible edits and evaluates each with the same policy. |
| `backfillEditTargetMetadata` | admin maintenance callable | Paged edit scan; dry-run by default; writes missing target metadata when applied. |
| `backfillEditTargetMetadataOnCreate` | create maintenance doc | Same backfill with maintenance state/trigger lifecycle. |

Source modules: [`spotCreationFunctions.ts`](functions/src/spotCreationFunctions.ts),
[`spotEditFunctions.ts`](functions/src/spotEditFunctions.ts), and
[`editMaintenanceFunctions.ts`](functions/src/editMaintenanceFunctions.ts).

### Events and discovery

| Export | Trigger/interface | Primary interaction and cost shape |
| --- | --- | --- |
| `updateEventFieldsOnWrite` | write `events/{eventId}` | Normalizes canonical/compatibility/search fields and refreshes a stale organizer organization snapshot; 0..1 organization read; 0..1 Event write. |
| `syncEventDiscoveryOnEventWrite` | write `events/{eventId}` | One event read and one discovery set/delete. |
| `countEventRsvpsOnWrite` | write `events/{eventId}/rsvps/{uid}` | `R_e R + 1 Event W`. |
| `syncSpotUpcomingEventsOnEventWrite` | write `event_discovery/{eventId}` | `S * (1 + E_s) R + 0..S Spot W`. |
| `backfillSpotUpcomingEvents` | create maintenance doc | `E R + sum(1 + E_s) R + 0..S W + 1 D`. |
| `updateAllEventsWithTypesenseFields` | create maintenance doc | Also refreshes stale organizer snapshots: `N_event R + 0..N_event organization R + 0..N_event W + 1 D`. |
| `syncEventOrganizationSnapshots` | update `organizations/{organizationId}` | One Event query by `organizer.organization.id`; one write per stale organizer snapshot. |
| `backfillEventModel` | admin callable | Paged canonical event normalization, dry-run capable; per page up to `P R + P W`. |
| `backfillEventTiming` | admin callable | Paged timing normalization, dry-run capable. |
| `backfillEventTimingOnCreate` | create maintenance doc | Same timing repair with maintenance state. |
| `resolveEventTimeZone` | public callable | No Firestore write; resolves time zone for validated coordinates through backend logic. |
| `rebuildEventDiscovery` | admin callable | Reads at most `P+1` events and writes/deletes up to `P` projections. |
| `rebuildEventDiscoveryOnCreate` | create maintenance doc | Resumable wrapper around the same pages plus progress writes. |
| `submitEventOwnershipClaim` | authenticated callable | Reads event/claimant/organization context and creates claim plus audit/notification state. |
| `respondToEventOwnershipClaim` | owner/manager callable | Reads claim and authority; writes response/ownership changes and notification state. |
| `reviewEventOwnershipClaim` | admin callable | Reads claim/event and writes reviewed ownership/audit changes. |
| `applyEventOperationalChange` | manager callable | Transactionally updates canonical operational fields and operation metadata. |
| `publishEventLiveUpdate` | manager callable | Creates a published live-update document and subscriber notification fan-out source. |
| `onEventLiveUpdateCreate` | create `events/{eventId}/live_updates/{updateId}` | Queries subscribers/relationships and creates deterministic notification intents. |
| `createCommunityEvent` | verified-adult App-Check callable | Reads the caller profile and, in a transaction, active public listings; writes one RSVP-only Community event and its immutable slug. |
| `updateCommunityEvent` | verified-adult organizer App-Check callable | Transactionally verifies user ownership and rewrites the constrained Community event fields without changing tier, owner, slug, or prior broadcast choice. |
| `cancelCommunityEvent` | verified-adult organizer App-Check callable | Transactionally verifies ownership and marks the Community event cancelled. |
| `createFormalEvent` | verified-adult organization-leader/admin App-Check callable | Reads the caller/profile and organization authority where supplied; atomically writes an organization Event with immutable owner/organizer and slug. |
| `submitEventSuggestion` | authenticated App-Check callable | Validates input and writes one private `event_suggestions/{id}` review record. |
| `listEventSuggestions` | admin App-Check callable | Pages the private status-filtered suggestion queue; returns dates as ISO strings. |
| `reviewEventSuggestion` | admin App-Check callable | Transactionally records rejection or creates one public Event and slug on approval, retaining country and source links. |
| `onEventSuggestionEmailCreate` | create `event_suggestions/{suggestionId}` | Sends staff email to support through Resend; stores retry/idempotency delivery state in `event_suggestion_email_delivery`. |
| `demoteCommunityEventsWhenProfileBecomesPrivate` | update `users/{uid}` | When unlisted authoring is enabled, converts affected public Community events to unlisted and removes discovery/broadcast fields. |

Source modules: [`eventFunctions.ts`](functions/src/eventFunctions.ts),
[`eventDiscoveryFunctions.ts`](functions/src/eventDiscoveryFunctions.ts),
[`eventModelMaintenanceFunctions.ts`](functions/src/eventModelMaintenanceFunctions.ts),
[`eventTimingMaintenanceFunctions.ts`](functions/src/eventTimingMaintenanceFunctions.ts),
[`eventTimeZoneFunctions.ts`](functions/src/eventTimeZoneFunctions.ts),
[`eventOwnershipClaimFunctions.ts`](functions/src/eventOwnershipClaimFunctions.ts), and
[`eventLiveUpdateFunctions.ts`](functions/src/eventLiveUpdateFunctions.ts), and
[`eventAuthoringFunctions.ts`](functions/src/eventAuthoringFunctions.ts).

### Event registration

| Export | Trigger/interface | Primary interaction and cost shape |
| --- | --- | --- |
| `registerForEvent` | authenticated callable | Base 4 transaction reads plus conditional membership/access reads; 2 writes. |
| `cancelEventRegistration` | authenticated/manager callable | Base 4 reads, conditional authority and one waitlist query; 2..3 writes. |
| `onEventRegistrationPromotion` | update registration | Reads event and creates one intent for waitlisted -> registered. |
| `reconcileEventWaitlistOnEventUpdate` | update Event | On admission changes, up to 25 pages of 200 waiters; writes each promotion plus state. |

Source: [`eventRegistrationFunctions.ts`](functions/src/eventRegistrationFunctions.ts).

### Communities

| Export | Trigger/interface | Primary interaction and cost shape |
| --- | --- | --- |
| `rebuildCommunityPagesOnImportWrite` | write `imports/{importId}` | Provenance sync on metadata changes; terminal imports wait for the `landing` of their Spots, clear deferred flags and rebuild affected communities (up to 9 minutes, 1 GiB). |
| `rebuildCommunityEventPreviewsOnEventWrite` | write `event_discovery/{eventId}` | Per impacted key `E_c + 1 R + 0..1 W`. |
| `patchCommunityPageOnWrite` | write `community_pages/{key}` | Applies requested legacy merge patch, then runs full rebuild and status write. |
| `rebuildAllCommunityPages` | create `maintenance/run-rebuild-community-pages` | Full high-fan-out rebuild described in section 7. |
| `runCommunityRebuildRequest` | create `community_rebuild_requests/{id}` | Takes the lease in `maintenance/community-rebuild-state`, runs the full rebuild, runs again while newer requests arrive (within 4 minutes), then deletes its request. Retries for up to an hour when the run fails or another run holds the lease. |
| `getCommunityMergeAdminState` | admin callable | Reads target/source pages, Spot groups, aliases, and merge state to preview choices. |
| `mergeUnpublishedLocality` | admin callable | Validates pages/groups, writes merge/redirect/aliases/authored-card changes, then queues the full rebuild. |
| `unmergeUnpublishedLocality` | admin callable | Reads merge/source aliases, restores source and aliases, removes merge, then queues the full rebuild. |
| `setCommunityRegionOverride` | admin callable | Writes `community_region_overrides/{targetKey}`, reconciles `region_override` merges for its country, then queues the full rebuild and answers with `rebuildSeq`. |
| `removeCommunityRegionOverride` | admin callable | Deletes the override, releases its `region_override` merges and placeholders, then queues the full rebuild. |
| `saveCommunityKnowledge` | authenticated callable | Creates or updates a community knowledge edit; approved path can update public/private card data. |
| `reviewCommunityEdit` | admin/reviewer callable | Reads edit/community authority and writes decision plus public/private community content. |

Source modules: [`communityFunctions.ts`](functions/src/communityFunctions.ts) and
[`communityEditFunctions.ts`](functions/src/communityEditFunctions.ts).

### Imports and provenance

| Export | Trigger/interface | Primary interaction and cost shape |
| --- | --- | --- |
| `processImportChunkOnCreate` | create import chunk | `1 import R + S Spot W + 2 transaction R + 3..4 status W`; failure path differs; section 12. |
| `retryFailedImportChunksOnCreate` | create `chunks/retry` | Reads every failed chunk, re-runs the chunk cost, deletes retry doc. |
| `getPublicImportProvenance` | public callable | Warm cache hit 0 reads; miss 1..2 Spot queries and optional import read. |
| `backfillPublicImportProvenanceOnCreate` | create maintenance doc | Two-phase paged Spot scan; one import read per unique import in page; 0..P Spot writes plus one checkpoint write per page. |

Source modules: [`importFunctions.ts`](functions/src/importFunctions.ts),
[`importProvenanceFunctions.ts`](functions/src/importProvenanceFunctions.ts), and
[`importProvenanceMaintenanceFunctions.ts`](functions/src/importProvenanceMaintenanceFunctions.ts).

### Media and Storage

| Export | Trigger/interface | Primary interaction and cost shape |
| --- | --- | --- |
| `processMediaIntakeUpload` | finalize `media_intake/...` | Moderation/release pipeline in section 9. |
| `beginSpotMediaSubmission` | authenticated, App Check callable | Reserves an immutable Spot submission and per-file received statuses before upload; ownership and target are checked by intake. |
| `failSpotMediaSubmissionUploads` | authenticated, App Check callable | Marks only the caller's reserved transfers that have not started scanning as failed. |
| `onSpotMediaSubmissionUploadStatus` | write `media_upload_status/{uploadId}` | Waits for all submitted files to finish, verifies scanner approvals, then creates one deterministic Spot edit containing approved photos. Replays are idempotent; later manual releases create a separate edit. |
| `expireSpotMediaSubmissions` | every 30 minutes | Expires transfers inactive for one hour so disconnected clients cannot strand approved siblings. Delayed approvals are attached in a subsequent edit. |
| `markMediaUploadSafe` | admin callable | Releases eligible quarantine/audit media and repairs target/report/action state. |
| `markMediaUploadFalsePositive` | admin callable | Closes an ordinary scanner false positive without publishing or changing its target. |
| `runMediaIntakeBackfill` | create maintenance doc | Lists intake objects, processes up to requested limit, writes summary, deletes trigger. |
| `reconcilePublishedMediaReviews` | create maintenance doc | Two review queries, object existence/metadata checks, repair writes, summary, trigger delete. |
| `runMediaModerationAudit` | create maintenance doc | Lists configured public prefixes, downloads/scans each eligible object, writes audit review/report/incident records and summary. |
| `processImageUpload` | eligible Storage object finalize | Storage-only download, 3 derivative writes, original move; no Firestore. |
| `backfillStorageImageSizes` | create maintenance doc | Lists source/archive prefixes, creates missing derivatives, writes summary, deletes trigger. |
| `processVideoUpload` | video Storage finalize | Storage-only download, compressed video+thumbnail uploads, original delete. |
| `cleanupAllOrphanedMedia` | admin callable | Disabled with a failed-precondition response. Exact filename checks cannot safely distinguish derivatives, recovery candidates and deliberate removals; use the read-only reference audit. |

Source modules: [`mediaModerationFunctions.ts`](functions/src/mediaModerationFunctions.ts),
[`imageProcessingFunctions.ts`](functions/src/imageProcessingFunctions.ts),
[`storageFunctions.ts`](functions/src/storageFunctions.ts), and
[`mediaCleanupFunctions.ts`](functions/src/mediaCleanupFunctions.ts).

### Reports and safety cases

| Export | Trigger/interface | Primary interaction and cost shape |
| --- | --- | --- |
| `onSpotReportCreate` | create nested Spot report | Reads reporter/Spot context, writes public warning fields, sends Discord. |
| `submitSpotReport` | authenticated callable | Transactionally creates or edits the caller's canonical open Spot report, then refreshes the neutral public warning. |
| `getOwnReportForTarget` | authenticated callable | Returns the caller's private open Spot-report projection for the target. |
| `withdrawOwnSpotReport` | authenticated callable | Closes the caller's open report, releases its claim, rebuilds the public warning, and closes only a pending safety case. |
| `listMyReports` | authenticated callable | Returns the caller's safe open/history projections across Spot and media reports. |
| `resolveSpotReport` | admin callable | Transitions report status, preserves evidence, and rebuilds the affected Spot warning. |
| `submitMediaReport` | public callable | Validates/rate-limits context and writes canonical report plus private submission metadata. |
| `getOwnMediaReport` | authenticated callable | Returns the caller's private open media-report projection for one target. |
| `withdrawOwnMediaReport` | authenticated callable | Transitions the caller's report to withdrawn without reversing scanner or moderator media action. |
| `onMediaReportCreate` | create `media_reports/{id}` | Legacy media report handling; may transactionally remove media from Spot/event. |
| `onRootMediaReportCreate` | create `reports/{id}` | Root media/scanner report handling with the same target-removal policy. |
| `cleanupMediaReportSubmissionMetadata` | daily schedule | Bounded expiry queries; strips/deletes private submission metadata. |
| `onUserReportCreate` | create `user_reports/{id}` | Reads reporter/target context and sends Discord; safety projection is separate. |
| `handleModerationAction` | admin callable | Reads report/target, writes action and target/report status; remove/delete/merge behavior is action-dependent. |
| `createSafetyIncident` | admin callable | Reads source report and creates restricted incident. |
| `getModerationMediaPreview` | admin callable | Reads report/review metadata and returns short-lived controlled preview access. |
| `updateSafetyIncident` | admin callable | Reads incident and writes status/classification/retention audit changes. |
| `submitSafetyCase` | public callable | Rate-limit read/write plus case/private intake/event/access/outbox transaction. |
| `exchangeSafetyCaseAccessLink` | public callable | Transaction reads access+case, consumes token, writes session/private/event state. |
| `getSafetyCaseView` | public session/auth callable | Reads authorized case, private intake, and events needed for redacted view. |
| `addSafetyCaseMessage` | public session/auth callable | Validates access and writes case event plus case update. |
| `appealSafetyCaseDecision` | public session/auth callable | Reads parent/intake and writes appeal case, private copy, events, access/outbox, parent link. |
| `cleanupSafetyCaseSecurityMetadata` | daily schedule | Four bounded expiry queries; strips intake request metadata and deletes expired token/session/limit docs. |
| `listSafetyCases` | admin callable | Bounded filtered case query. |
| `getAdminSafetyCase` | admin callable | Reads case, private intake, related outbox/hold/source details. |
| `updateSafetyCase` | admin callable | Writes admin case metadata and audit event. |
| `decideSafetyCase` | admin callable | High-variance decision/hold/target/action/outbox transaction described in section 11. |
| `restoreSafetyCaseDecision` | admin callable | Reads hold/target and restores held documents/media/profile state plus audit records. |
| `onSpotReportSafetyCaseCreate` | create nested Spot report | Deterministic safety-case projection. |
| `onRootReportSafetyCaseCreate` | create root report | Deterministic safety-case projection. |
| `onLegacyMediaReportSafetyCaseCreate` | create legacy media report | Deterministic safety-case projection. |
| `onUserReportSafetyCaseCreate` | create user report | Deterministic safety-case projection. |
| `onModerationActionSafetyCaseCreate` | create moderation action | Creates/updates linked case event/action state. |
| `backfillSafetyCases` | admin callable | Full scans of all legacy source collections, plus per-source case existence reads/writes. |
| `aggregateSafetyCaseMetrics` | daily schedule | Reads cases in metric window and writes one daily aggregate doc. |
| `runSafetyDataCleanup` | admin callable | Full user and review scans; removes legacy sensitive fields and archives review text. |
| `backfillReportReporterIdentities` | admin callable | Full grouped/legacy/user report scans and identity normalization writes. |
| `migrateSpotReportsToPublicWarnings` | admin callable | Full report scan, one Spot read per reported Spot, conditional warning writes, one state write. |
| `resyncReportedSpotsToTypesenseOnCreate` | create maintenance doc | Queries reported Spots, writes a force-sync field to each, writes state, deletes trigger. |

Source modules: [`spotReportFunctions.ts`](functions/src/spotReportFunctions.ts),
[`mediaReportSubmissionFunctions.ts`](functions/src/mediaReportSubmissionFunctions.ts),
[`mediaReportFunctions.ts`](functions/src/mediaReportFunctions.ts),
[`userReportFunctions.ts`](functions/src/userReportFunctions.ts),
[`moderationActionFunctions.ts`](functions/src/moderationActionFunctions.ts),
[`safetyIncidentFunctions.ts`](functions/src/safetyIncidentFunctions.ts),
[`safetyCaseSubmissionFunctions.ts`](functions/src/safetyCaseSubmissionFunctions.ts),
[`safetyCaseAdminFunctions.ts`](functions/src/safetyCaseAdminFunctions.ts),
[`safetyCaseProjectionFunctions.ts`](functions/src/safetyCaseProjectionFunctions.ts), and
[`safetyDataMaintenanceFunctions.ts`](functions/src/safetyDataMaintenanceFunctions.ts).

### Users, profiles, Auth, and age policy

| Export | Trigger/interface | Primary interaction and cost shape |
| --- | --- | --- |
| `assignSignupNumberOnCreate` | create `users/{uid}` | `2 R + 2 W` transaction if unassigned. |
| `syncPublicUserProfileOnWrite` | write `users/{uid}` | `2 R + 0..1 W/D` transaction. When a store band newly puts the account under 16, also removes its follows, followers and requests (`4 queries + 2 D` per edge). |
| `getUserProfile` | public callable | `1..5 R` depending on viewer/audience; a target with a known age under 16 is `not-found` for everyone but its owner and admins. |
| `backfillPublicUserProfiles` | admin callable | Reads all users and all existing projections; apply writes desired profiles, deletes stale, writes state. |
| `activateUserProfilePrivacyCutover` | admin callable | Reads projection state and writes cutover state after exact confirmation. |
| `deleteAccount` | authenticated callable, sign-in within 5 minutes | Deletes the caller's Auth user, then their data: data-export files under `user_data_exports/{uid}/` in Storage and the `user_data_exports/{uid}` state, planned sessions, training data, external age limit, reciprocal follow edges (`(F_following + F_followers) R + same number D`, in batches of 450), App Attest keys and challenge, and `users/{uid}` last. A failed cleanup is left to the sweep. |
| `cleanupOnUserDocumentDelete` | `users/{uid}` deleted | Looks the uid up in Auth (`0` R/W when it still exists) and otherwise runs the same cleanup as `deleteAccount`. Covers older apps and the callable fallback, which delete the Auth user and then `users/{uid}` on the client, so the daily sweep can no longer find them. |
| `cleanupDeletedAccounts` | daily schedule | Pages through `users` document IDs (`N` R), looks them up in Auth in batches of 100, and runs the same cleanup for at most 100 users without an Auth record per run. Covers console and Admin SDK deletions, client deletions that stopped before removing `users/{uid}`, and interrupted cleanups. |
| `exportMyUserData` | App Check authenticated callable | Self-service GDPR/FADP export for the caller only, also when suspended. Refuses deleted accounts. A transaction on `user_data_exports/{uid}` claims a 15-minute build lease (rate limit: one new export per 24 h; a repeat gets a new link to the same file; if that file is missing, a second transaction rebuilds it early, but only while the state still points to the missing file). The finished build publishes in a third transaction, only while the state still names it; otherwise it deletes its archive. Follow notifications are exported without the other person, and a reporter's cases keep their own text but not the reported account's ID or path; media held by a moderation decision is skipped, and a build that contains media held after it started is discarded and built once more. A build reads every source in `USER_DATA_EXPORT_SOURCES` (`userDataExport.ts`, up to 10,000 documents per area, including collection-group queries on `user_id` and `user.uid`), streams approved media from Storage into a ZIP at `user_data_exports/{uid}/{exportId}.zip`, and returns a 1-hour V4 signed URL. A lifecycle rule deletes exports after 7 days. Account deletion (`deleteAccount` and its fallbacks) first marks the state `deleting`, then removes the files and the state, before the rest of the account cleanup. |
| `finishUserDataExportDeletions` | daily schedule | Reads up to 500 `user_data_exports` states with status `deleting`; for each older than 24 h, deletes the account's export files and the state again. |
| `onCheckInCreate` | create legacy user check-in | Private-data `arrayUnion` plus a permanent server-only legacy-Spot marker. |
| `syncVisitedSpotsCountOnPrivateDataWrite` | write private data | One public user counter write. |
| `updateAgePolicy` | legacy authenticated callable | Reads/writes legacy age policy for old clients. |
| `updateAgePolicyV2` | App Check authenticated callable | Reads/writes v2 policy/evidence-compatible profile state. |
| `beginAgeAssuranceV3` | App Check authenticated callable | Reads user/policy and writes short-lived challenge/evidence state. |
| `updateAgePolicyV3` | App Check authenticated callable | Reads user/challenge/platform signal and writes v3 policy/profile privacy consequences. |
| `externalAgeVerificationAvailability` | App Check callable | Returns whether the server-side OneID fallback is configured; no identity data. |
| `beginExternalAgeVerification` | App Check authenticated callable | Creates one opaque, expiring UID-bound OneID OIDC attempt and returns the hosted URL. |
| `externalAgeVerificationStatus` | App Check authenticated callable | Returns only the caller’s latest attempt status; clears expired attempts and interrupted callbacks without granting eligibility. |
| `oneIdAgeVerificationCallback` | OneID HTTPS redirect/callback | Validates PKCE and signed OIDC response, obtains only `age_over_18` server-to-server, then transactionally consumes the attempt and updates policy/audit state. |
| `cleanupExternalAgeVerificationAttempts` | daily schedule | Deletes bounded expired external attempts, including temporary nonce and PKCE verifier material. |
| `invalidateAgeAssuranceApprovals` | admin callable | Dry-run/apply scan of affected users; conditional policy writes. |
| `cleanupAgeAssuranceChallenges` | daily schedule | Reads bounded expired challenges and deletes them. |
| `setAgeDeclaration` | App Check authenticated callable | Transaction: reads `users/{uid}`, `user_age/{uid}` and the restrict list (cached); writes `user_age/{uid}` and, when the flag changes, for a minor band or when a stored minimum-age check puts the new band below the minimum (suspension), `users/{uid}` (`2 R + 1–2 W`). A suspended account cannot change its band. A first or lower band that leaves the account under 16 also removes its follows, followers and requests (`4 queries + 2 D` per edge). |
| `refreshAgeEligibility` | App Check authenticated callable | Without evidence it only returns the switch and whether any entry has a minimum account age (restrict list, cached); the client sends evidence for bands 13 to 17 only while one exists (or the account is held under one) and for 18+ only while switched on. Verifies the IP token, reads the restrict list (cached), both user documents (`2 R`) and, only while an entry's minimum applies to new accounts but not yet to existing ones, the Auth creation time. Checks the minimum account age for every band from 13 up and starts, switches or lifts a minimum-age suspension; for 18+ while switched on it also evaluates location evidence. Writes only when the decision, platform flag, minimum-age check or hold changed (`0–2 W`). |
| `onAgeRegionWritten` | write `age_regions/{code}` | For an effective `verification_required` entry, pages through matching self-declared `user_age` records (`N R`) and suspends them, skipping any changed since the read (`≤ 2N W`). |
| `onAgeSelfDeclarationSwitchWritten` | write `age_settings/self_declaration` | Only when the switch goes from on to off: pages through `users` with `adult_features` (`N R`, plus `1 R` for the switch per page), and for each without verified evidence clears the flag, makes the profile private and unlists its public community events (`1 W` plus one per event). Retries until no changed account is skipped. |
| `confirmAgeAfterHold` | App Check authenticated callable | Undoes a declared under 13 or a minimum-age suspension during its 30 days with fresh, request-bound evidence (a parent-set or checked Apple or Google range of 13+, or of the regional minimum, or OneID), never a chosen range. Transaction: reads `users/{uid}`, `user_age/{uid}` and the restrict list (cached); writes `user_age/{uid}` (new declaration, correction note, hold cleared) and `users/{uid}` (moderation restored) (`2 R + 2 W`). |
| `dailyAgeMaintenance` | daily schedule | Deletes accounts whose 30-day age suspension (under 13 or below a regional minimum) ended (`user_age` query; each account is claimed in a transaction that sets `deletion_started_raw_ms`, after which the suspension can no longer be lifted or undone, and one recovered since the query is skipped; then Auth deletion and the usual cleanup) and emails each verified address once after deletion; sends the one reminder in the 7 days before deletion (`user_age` range query; marks `deletion_reminder_sent_raw_ms` only once the provider accepted it or there is no verified address, so a failed attempt is tried again the next day); holds accounts whose stored store signal says under 13; repeats the self-declared revocation while the switch is off, then the restrict-list pass for every effective entry, catching entries whose start date has passed. |
| `onUserAgeNotice` | write `user_age/{uid}` | Emails the verified login address when an under-13 or minimum-age suspension starts or ends, or a residence lock turns 18+ features off. Reads the Auth record, `users/{uid}` and `users/{uid}/private_data/main` (`ui_locale`, `time_zone`) (`2 R`); sends plain text through Resend with an idempotency key; stores nothing. |
| `fixSpotLocations` | create legacy fix doc | Full Spot repair migration for coordinate shape; writes affected Spots. |
| `fixLocaleMaps` | create legacy fix doc | Full Spot locale-map migration; writes affected Spots. |
| `backfillSignupNumbers` | create legacy fix doc | Reads users/counter and assigns missing sequence numbers. |
| `recalculateUserEditStats` | create legacy fix doc | Reads users/edits and rewrites aggregate user edit stats. |

Source modules: [`userSignupFunctions.ts`](functions/src/userSignupFunctions.ts),
[`userProfileFunctions.ts`](functions/src/userProfileFunctions.ts),
[`accountDeletionFunctions.ts`](functions/src/accountDeletionFunctions.ts),
[`userFunctions.ts`](functions/src/userFunctions.ts),
[`ageAssuranceFunctions.ts`](functions/src/ageAssuranceFunctions.ts), and
[`fixFunctions.ts`](functions/src/fixFunctions.ts).

### Social and contact

| Export | Trigger/interface | Primary interaction and cost shape |
| --- | --- | --- |
| `countPostLikesOnWrite` | write post like | Full likes query + one post write. |
| `countFollowersOnWrite` | create/delete follower edge | Full followers query + one user write. Edge updates (such as a name refresh) are skipped. |
| `countFollowingOnWrite` | create/delete following edge | Full following query + one user write. Edge updates are skipped. |
| `syncFollowEdgesOnUserWrite` | write `users/{uid}` | No-op unless `blocked_users` gained IDs or `display_name` changed. Then 1 R of the current user. Block: one transaction that rereads the user and deletes 6 D per ID still blocked (both edge directions and both follow requests). Rename: full followers + following queries, then 1 W per edge with the current name on the other user's copy. |
| `refreshFollowerNameOnCreate` | create follower edge | 1 R of the follower's user + 0..1 W, so an edge written with an outdated name gets the current one. |
| `onContactMessageCreate` | create contact message | No Firestore reads/writes beyond trigger; sends sanitized Discord webhook. |

Source modules: [`postFunctions.ts`](functions/src/postFunctions.ts),
[`followEdgeFunctions.ts`](functions/src/followEdgeFunctions.ts) and
[`contactMessageFunctions.ts`](functions/src/contactMessageFunctions.ts).

### Notifications

| Export | Trigger/interface | Primary interaction and cost shape |
| --- | --- | --- |
| `onFollowRequestNotificationCreate` | write follow request | Reads requester and creates/cancels one intent. |
| `onNewFollowerNotificationWrite` | create/delete follower | Reads recipient relationship/profile (up to 3) and creates/cancels one intent. Edge updates are ignored. |
| `onFollowingNotificationWrite` | create/delete following | Reads followed user and conditionally creates one private-account acceptance intent. Edge updates are ignored. |
| `onEventRsvpNotificationWrite` | write RSVP | Event + subscription + up to 3 intent reads; up to 3 intent writes/cancels. |
| `onEventNotificationSubscriptionWrite` | write live subscriber | Reads event/RSVP/registration relationship and reconciles reminders. |
| `onEventNotificationSourceWrite` | write Event with auth context | Reads all RSVPs and optional subscriptions; per-recipient update/reminder intent work. |
| `onSpotEditNotificationWrite` | write Spot edit | Reads Spot and optional organization; creates one outcome intent. |
| `onSpotReportNotificationWrite` | write Spot report | Creates reporter outcome intent when report status changes. |
| `onMediaReportNotificationWrite` | write legacy media report | Creates reporter outcome intent when status changes. |
| `onRootMediaReportNotificationWrite` | write root report | Creates reporter outcome intent when status changes. |
| `onModerationActionNotificationCreate` | create moderation action | Creates report outcome intent if not already represented. |
| `onCommunityInfoNotificationWrite` | write community edit | Creates author outcome intent. |
| `onNotificationIntentWrite` | write intent | Preference read + feed projection write when projection fields changed. |
| `onImmediateNotificationIntentCreate` | create intent | For due intents, feed sync then delivery claim/process. |
| `sendDueNotificationIntents` | every minute | Two queries <=100; stale reset; due processing in section 10. |
| `performNotificationAction` | authenticated callable | Base 3 transaction reads plus action-specific graph/event reads/writes. |
| `reconcileMyEventNotifications` | authenticated callable | Private data + two candidate queries; 3 relationship reads and subscription/reminder work per candidate, max 250. |
| `getMyEventNotificationMigrationState` | authenticated callable | Private data + two candidate queries + 3 relationship reads per candidate, max 250. |
| `onCommunityEventDiscoveryWrite` | write event discovery | Merge expansion, follow fan-out, intent reconciliation, one intent per recipient. |
| `onCommunitySpotRecommendationWrite` | write Spot | On qualification transition, follow fan-out + time-zone read + one digest item per recipient. |
| `sendCommunitySpotDigests` | every 15 minutes | <=500 item reads; Spot+follow validation per item; one intent/group and one write/item. |
| `migrateCommunityFollowsOnMerge` | write active community merge | Reads target page and every source follow; transaction read target + set/delete per follow. |

Source modules: [`notificationFunctions.ts`](functions/src/notificationFunctions.ts) and
[`communityNotificationFunctions.ts`](functions/src/communityNotificationFunctions.ts).

### Weather, OSM, map links, and sitemap

| Export | Trigger/interface | Primary interaction and cost shape |
| --- | --- | --- |
| `getWeather` | App Check callable | Cache read, optional delete/upstream/cache write, optional alert-cache work. |
| `cleanupExpiredWeatherCache` | every 5 minutes | Two queries <=150, delete every result. |
| `getOsmAmenityTile` | App Check callable | Cache read + lease transaction; optional Overpass and success/failure cache write. |
| `cleanupExpiredOsmAmenityCache` | daily schedule | Up to four queries <=300, delete every result. |
| `resolveMapShortLink` | App Check callable | No Firestore; bounded, allowlisted redirect requests. |
| `generateSitemapOnSchedule` | daily 03:00 UTC; run its Scheduler job for an on-demand rebuild | Full projection/source streams, Storage write, IndexNow. |

Source modules: [`weatherFunctions.ts`](functions/src/weatherFunctions.ts),
[`osmAmenityFunctions.ts`](functions/src/osmAmenityFunctions.ts),
[`mapLinkFunctions.ts`](functions/src/mapLinkFunctions.ts), and
[`sitemapFunctions.ts`](functions/src/sitemapFunctions.ts).

### Development-only Stripe support shop

| Export | Trigger/interface | Primary interaction and cost shape |
| --- | --- | --- |
| `createSupportCheckout` | App Check callable; optional authenticated user | Validates a trusted donation or sticker-pack choice, creates one `support_orders` document, creates a Stripe Checkout Session, then records the session ID. A signed-in caller's UID is recorded only for their future history. |
| `listMySupportOrders` | signed-in App Check callable | Queries the caller's `support_orders` by `user_id` and `created_at`, returning at most 100 non-PII summaries. It intentionally omits Stripe customer email and postal address. |
| `listSupportOrders` | admin App Check callable | Reads up to 100 paid physical orders by `paid_at`; returns shipping address and email solely to the authenticated fulfilment administrator. |
| `markSupportOrderFulfilled` | admin App Check callable | Transactionally reads one paid physical order and writes the server-owned fulfilment status and actor/timestamp. |
| `stripeSupportWebhook` | signed Stripe HTTPS webhook | Retrieves the Stripe session, transactionally reads/writes the order and a webhook receipt. Payment confirmation, failure, and customer/shipping fields are webhook-owned rather than browser-controlled. |

Source modules: [`supportShopFunctions.ts`](functions/src/supportShopFunctions.ts),
[`supportShopCheckout.ts`](functions/src/supportShopCheckout.ts), and
[`SupportShopSchema.ts`](src/db/schemas/SupportShopSchema.ts). The callable and
webhook reject or ignore all requests while `SUPPORT_SHOP_ENABLED` is false.

## 15. Non-exported and external behavior

Not every important interaction is a Function export:

- Firestore and Storage Security Rules can perform dependent reads or reject a
  client request before a trigger exists. See [`firestore.rules`](firestore.rules)
  and [`storage.rules`](storage.rules).
- The installed Firestore-to-Typesense extension is external deployment state.
- Angular SSR/public callable proxying can add an HTTP hop but not an extra
  Firestore interaction by itself.
- PostHog and browser/native error reporting are diagnostic side effects. Product
  correctness must not depend on their delivery because privacy tools and ad
  blockers can suppress them.
- Generated image/video Storage objects can themselves fire object-finalize
  handlers; every handler has path/name/content guards to stop recursion.
- Disabled social-card exports (`generateSocialCards`, `onUserProfileUpdate`)
  are intentionally not deployed and therefore not part of the 150-export
  contract.

When adding a Function, projection, aggregate, or client write path, update this
document in the same change. Include the canonical source, trigger, fan-out
variables, retry/idempotency behavior, compatibility impact, and repair trail.

### Additional v1.2 support and Apple assurance functions

| Export | Boundary | Data flow |
| --- | --- | --- |
| `onContactMessageEmailCreate` | contact creation trigger | Sends support email through Resend; records delivery state in `contact_email_delivery`. Support delivery deployed; sender receipt deploy tracked separately. |
| `onRootReportStaffEmailCreate`, `onLegacyMediaReportStaffEmailCreate`, `onSpotReportStaffEmailWrite`, `onUserReportStaffEmailCreate` | report creation triggers | Send one support email per new canonical report (media, scanner, Spot, profile) through Resend, alongside Discord; restricted scanner matches carry no media link. Delivery state lives in `report_email_delivery`. |
| `beginAppleAgeAssurance` | authenticated iOS App Check callable | Creates a short-lived age challenge and checks registered App Attest key state. Disabled pending device validation. |
| `finishAppleAgeAssurance` | authenticated iOS App Check callable | Verifies the bound App Attest response, consumes the challenge, and stores only key/counter and derived policy/evidence. Disabled pending device validation. |
| `appStoreServerNotifications` | public HTTPS endpoint for App Store Server Notifications V2 | Verifies Apple's signature on the notification and on the app transaction inside it. On `RESCIND_CONSENT` (a parent withdrew approval) it finds the accounts linked in `age_store_links` by the hashed app transaction ID, sets `needs_parental_consent` and a private profile, and writes one count-only line to `age_consent_revocation_events`. Every other type is acknowledged and ignored. |

### Planned sessions

Planned meetings use `planned_sessions/{id}` and private
`users/{uid}/session_plans/{id}` indexes, separate from performed SessionRecords
and the legacy Event model. The `plannedSessions` callable owns all reads and
writes. Every private read checks an explicit invitation and reciprocal blocks;
community link reads expose only meeting details. Only verified adults may use
community discovery or opt into its visible attendance. Private attendance is
shared with the host only after an explicit opt-in. Invitations require mutual
following and do not imply attendance. Ending mutual following also ends private
invitation access.

Private saves have no public counters or host notifications. The reminder trigger
queues generic notification intents from the private plan. The dispatcher checks
access, current revision, cancellation, participation and reminder preferences
again before sending. Edits refresh private indexes and queue generic updates;
account deletion removes owned meetings and private plans. Analytics redact
session-specific routes and suppress save-outcome events. Planning and saving do
not create check-ins, Spot activity statistics or activity-log entries; the log
editor only offers a user-confirmed prefill.

| Export | Boundary | Data flow |
| --- | --- | --- |
| `schedulePlannedSessionReminder` | `users/{uid}/session_plans/{id}` write trigger | When a saved private plan enables reminders, reads the current session and idempotently queues a generic reminder intent. It skips cancelled or past sessions and never derives reminders from RSVPs or public counters. |
| `refreshPlannedSessionPlans` | `planned_sessions/{id}` update trigger | Pages through matching private session plans, refreshes their start time and revision from current session state, and idempotently queues generic update intents only for saved plans. It never exposes saver identities to the host. |

### On-demand share cards

| Function | Trigger and data flow |
| --- | --- |
| `prepareShareCard` | App Check-protected Share action. Reads canonical public presentation and source image metadata, applies a private rate limit, and acquires a `share_cards` lease. Reuses a matching card or renders a PNG into private `share_cards/` Storage. Rechecks source eligibility before publishing metadata. Does not write to canonical entities. |
| `shareCardImage` | Read-only HTTP endpoint. Resolves an optional slug, reads canonical public eligibility and card metadata, and checks source media generations. Serves the stored image or bundled fallback; private/missing entities return 404. Never renders or writes. |
| `invalidateSpotShareCard` | Spot write. Changed public presentation invalidates stale card metadata and deletes its stored image. |
| `invalidateEventShareCard` | Event write. Same invalidation, including loss of public discovery eligibility. |
| `invalidateCommunityShareCard` | Community write. Same invalidation, including unpublishing or merging. |
| `invalidateProfileShareCard` | User write. Same invalidation, including loss of public-search eligibility. |
| `cleanupShareCards` | Daily schedule. Scans old card objects, checks current references and eligibility, removes invalid/orphaned images and metadata, and deletes expired rate-limit documents. |

Preparation uses bounded canonical/card/rate-limit document reads and transactional
writes, plus Storage metadata checks for at most three selected images. Rendering
adds source downloads and one PNG upload. Invalidation uses canonical/card reads,
then a metadata delete and Storage delete when stale. Cleanup costs scale with the
number of old Storage objects examined. Retries can repeat those operations.
No entity, Typesense or sitemap write is triggered by preparation. Image responses
are not cacheable at the origin; external recipients may retain their own previews.

### Contact receipt and health probe

| Export | Boundary | Data flow |
| --- | --- | --- |
| `onContactMessageReceiptCreate` | New `contact_messages/{messageId}` | Independent Resend acknowledgement, validated recipient, hashed recipient cooldown in `contact_receipt_limits`, and delivery state in `contact_receipt_delivery`. Provider idempotency uses the message ID; events older than 23 hours require review. Automatic retries are disabled; no historical backfill. |
| `monitoringHealth` | Token-authenticated HTTP GET/HEAD | Reads the Firestore health probe document. Returns uncached health status, never cached success on a failed read. It is an operational canary, not a client write path. |
