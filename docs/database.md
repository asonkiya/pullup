# Database Schema

All tables live in the `public` schema with Row Level Security enabled. UUIDs are generated with `pgcrypto`.

## Enums

| Enum | Values |
|---|---|
| `plan_state` | `open`, `venue_locked`, `active`, `completed`, `cancelled` |
| `departure_status` | `not_left`, `leaving`, `arrived` |
| `travel_mode` | `drive`, `walk` |
| `member_role` | `host`, `member` |
| `rsvp_status` | `pending`, `going`, `maybe`, `not_going` |
| `invite_status` | `pending`, `accepted`, `expired` |
| `swipe_direction` | `right`, `left` |
| `selection_type` | `auto`, `host` |
| `share_status` | `active`, `stopped`, `expired` |
| `share_mode` | `foreground` |

## Tables

### `users`

User profiles, auto-created on signup via the `handle_new_user()` trigger.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | References `auth.users(id)` |
| `display_name` | text | Required |
| `avatar_url` | text | Nullable |
| `phone_e164` | text | Unique, nullable |
| `email` | text | Nullable |
| `push_token` | text | Expo push token, nullable |
| `created_at` | timestamptz | Default `now()` |

**RLS policies:**
- `users_select_own` — can read own profile
- `users_select_coplan` — can read profiles of users who share a plan
- `users_insert_own` — can insert own profile
- `users_update_own` — can update own profile

### `plans`

A plan with its lifecycle state and venue selection.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Auto-generated |
| `creator_user_id` | uuid FK | References `users(id)` |
| `title` | text | Required |
| `state` | plan_state | Default `open` |
| `scheduled_for` | timestamptz | Nullable — when the hangout is planned |
| `anchor_lat` | double precision | Nullable — user's location when searching venues |
| `anchor_lng` | double precision | Nullable |
| `selected_place_id` | text | Provider-specific place ID, set when venue is locked (cleared on re-open) |
| `selected_place_name` | text | Display name of selected venue |
| `selected_place_lat` | double precision | Nullable — destination latitude, stored at lock time for fast lookups |
| `selected_place_lng` | double precision | Nullable — destination longitude, stored at lock time |
| `travel_mode_default` | travel_mode | Default `drive` |
| `vibe` | text | Nullable — maps to venue types (Food, Drinks, Coffee, etc.) |
| `arrival_time` | timestamptz | Nullable — "be there by" time set in LOCKED state |
| `voting_enabled` | boolean | Default `true`. When false, only the host picks the venue |
| `host_pick_candidate_id` | uuid FK | Nullable. The first spot the host liked: the default if the crew doesn't choose another. References `venue_candidates(id)` ON DELETE SET NULL |
| `automation` | boolean | Default `true`. When false, the plan is never auto-started, auto-ended or reminded (App Review demo plans) |
| `created_at` | timestamptz | Default `now()` |

**Indexes:**
- `(creator_user_id, scheduled_for DESC)`
- `(state) WHERE state IN ('open','venue_locked','active')`

**RLS policies:**
- `plans_select_creator` — creator can always read
- `plans_select_member` — members can read (via `my_plan_ids()`)
- `plans_insert_creator` — only creator can insert
- `plans_update_creator` — only creator can update
- `plans_delete_creator` — only creator can delete (cascades to members, candidates, votes, messages)

> **Note:** `plans_update_creator` checks `creator_user_id`, not `plan_members.role = 'host'`. In practice they're always the same person today (the creator is auto-inserted as host), but if you ever support promoting another member to host, this policy will need to widen.

### `plan_members`

Join table linking users to plans with their role and status.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Auto-generated |
| `plan_id` | uuid FK | References `plans(id)` ON DELETE CASCADE |
| `user_id` | uuid FK | References `users(id)` ON DELETE CASCADE |
| `role` | member_role | Default `member` |
| `rsvp_status` | rsvp_status | Default `pending` |
| `departure_status` | departure_status | Default `not_left` |
| `joined_at` | timestamptz | Default `now()` |

**Constraints:** `UNIQUE (plan_id, user_id)`

**RLS policies:**
- `pm_select` — can see members of plans you belong to
- `pm_insert_self` — can add yourself to a plan
- `pm_update_self` — can update your own membership (departure status, RSVP)

### `plan_pushes`

Queue of reminder pushes written by `run_plan_automation()` and delivered by the
`send-plan-pushes` edge function (see edge-functions.md). Server-only: RLS is on
with no policies.

| Column | Type | Notes |
|---|---|---|
| `id` | bigint PK | Identity |
| `plan_id` | uuid FK | Nullable (a report about a person has no plan), ON DELETE CASCADE |
| `user_id` | uuid FK | Recipient, ON DELETE CASCADE |
| `kind` | text | `tomorrow`, `vote`, `locked`, `host_pick`, `starting`, `leave`, `ended`, `arrived:<user id>`, `report:<report id>` |
| `plan_time` | timestamptz | The plan time the push was for |
| `title` / `body` | text | Push text |
| `route` | text | Where a tap lands, nullable |
| `created_at` | timestamptz | Default `now()` |
| `sent_at` | timestamptz | Set when claimed for delivery |

**Constraints:** `UNIQUE (plan_id, user_id, kind, plan_time)` — also the dedupe.

### `plan_invites`

Shareable invite tokens for joining plans.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Auto-generated |
| `plan_id` | uuid FK | References `plans(id)` ON DELETE CASCADE |
| `token` | text | Unique, used in invite links (`https://heypullup.com/join/{token}`, `pullup://join/{token}`) |
| `inviter_user_id` | uuid FK | References `users(id)` |
| `invitee_contact` | text | Nullable |
| `status` | invite_status | Default `pending` |
| `expires_at` | timestamptz | Required (typically 7 days from creation) |

### `venue_candidates`

Venues that may be selected as the destination for a plan. Populated from three sources: Google Places nearby search, host pre-pick at create, or peer suggestions.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Auto-generated |
| `plan_id` | uuid FK | References `plans(id)` ON DELETE CASCADE |
| `place_id` | text | Provider-specific place ID. Real ID from Google/Mapbox, or synthetic `suggestion:{uuid}` for custom venues |
| `provider` | text | `google` (default) or `mapbox` — which API produced this candidate |
| `name` | text | Display name |
| `lat` / `lng` | double precision | Coordinates |
| `price_level` | smallint | 0–4, nullable |
| `rating` | numeric(3,1) | Google rating, nullable |
| `category` | text | e.g. "Restaurant", "Bar" |
| `source` | text | `nearby_search` (default), `host_picked`, or `suggestion` |
| `eta_seconds` | integer | Travel time from anchor, nullable |
| `photo_urls` | jsonb | Array of photo URLs, nullable |
| `address` | text | Short formatted address, nullable |
| `website_url` | text | Venue website, nullable |
| `maps_url` | text | Maps deep link, nullable |
| `user_rating_count` | integer | Number of Google ratings, nullable |
| `is_open` | boolean | Current open status from Places API, nullable |
| `suggested_by_user_id` | uuid FK | References `users(id)` ON DELETE SET NULL. Populated only when `source = 'suggestion'` |
| `created_at` | timestamptz | Default `now()` |

**Constraints:** `UNIQUE (plan_id, place_id)` — one row per provider ID per plan

**Indexes:**
- `(plan_id, suggested_by_user_id)` — supports joining suggester display names

**RLS policies:**
- `vc_select` — any member of the plan can read candidates
- `vc_insert` — any member of the plan can insert (covers both auto-search and suggestions)

### `venue_swipes`

User votes on venue candidates (Tinder-style).

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Auto-generated |
| `plan_id` | uuid FK | ON DELETE CASCADE |
| `user_id` | uuid FK | ON DELETE CASCADE |
| `venue_candidate_id` | uuid FK | ON DELETE CASCADE |
| `direction` | swipe_direction | `right` (like) or `left` (pass) |
| `created_at` | timestamptz | Default `now()` |

**Constraints:** `UNIQUE (plan_id, user_id, venue_candidate_id)` — one vote per user per candidate

Suggesters get an auto-recorded right-swipe on their own suggestion at insertion time (handled client-side in `app/plan/[id]/suggest.tsx`).

### `venue_selection_events`

Records when and how a venue was selected as the plan's destination.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Auto-generated |
| `plan_id` | uuid FK | ON DELETE CASCADE |
| `venue_candidate_id` | uuid FK | References `venue_candidates(id)` |
| `selected_by_user_id` | uuid FK | References `users(id)` |
| `selection_type` | selection_type | `auto` (60% threshold met) or `host` (manual pick) |
| `created_at` | timestamptz | Default `now()` |

**RLS policy `vse_insert`** (migration `20260610203322`):
- Any member can insert `selection_type = 'auto'`
- Only members with `role = 'host'` can insert `selection_type = 'host'`

### `location_share_sessions`

Tracks when a user is actively sharing their location for a plan.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Auto-generated |
| `plan_id` | uuid FK | ON DELETE CASCADE |
| `user_id` | uuid FK | ON DELETE CASCADE |
| `status` | share_status | Default `active` |
| `started_at` | timestamptz | Default `now()` |
| `expires_at` | timestamptz | Required (typically `started_at + 4h`) |
| `stopped_at` | timestamptz | Nullable |
| `consent_version` | text | Required — bumped if consent copy changes |
| `share_mode` | share_mode | Default `foreground` (only value today) |

**Constraints:** `UNIQUE (plan_id, user_id) WHERE status = 'active'` — only one active session per user per plan

**RLS policies:**
- `lss_select` — any plan member can read all sessions for the plan
- `lss_insert_self` / `lss_update_self` — users can only create/modify their own sessions

**Arriving ends sharing** (`20261119000000_auto_arrive.sql`): a trigger on
`location_points` checks each uploaded fix against the plan's spot, treating
the fix as a circle of radius `accuracy_m`. With `d` the distance to the spot
and `a` the accuracy:

| Fix | Rule | Effect |
|---|---|---|
| At the spot | `d - a <= 30` and `a <= 30` | Starts the session's clock (`near_since`) |
| Away | `d - a > 30` | Clears the clock |
| Unclear | anything else (vague fix, typical indoors) | Nothing |

Two minutes on the clock means arrived, confirmed by the next good fix or by
the per-minute `arrive-due-sharers` cron (a phone standing still sends no
fixes). Arriving sets `departure_status` to `arrived`, stops the session, and
queues an "X is here" push to the crew plus "You're here. Location sharing is
off." to the person. It only applies to a locked plan, no earlier than 3 hours
before it. Setting `arrived` by hand stops the session too.

The app has to send fixes that precise: within 400 m of the spot,
`lib/locationSharing.ts` switches from coarse fixes every 150 m to GPS-grade
fixes every 10 m. The table is in the realtime publication so the app can stop
its GPS when the server ends a session.

### `location_points`

GPS pings from active location share sessions.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Auto-generated |
| `session_id` | uuid FK | References `location_share_sessions(id)` ON DELETE CASCADE |
| `user_id` | uuid FK | ON DELETE CASCADE |
| `lat` / `lng` | double precision | Coordinates |
| `accuracy_m` | double precision | Nullable |
| `captured_at` | timestamptz | Default `now()` |

**Indexes:**
- `(session_id, captured_at DESC)` — supports "latest point per session"
- `(user_id, captured_at DESC)`

**RLS policy `lp_select_co_member`** (migration `20260612040000`):
- Plan co-members can SELECT location_points whose session belongs to a plan they're in AND the session is `active`
- This unlocks the live friend-tracking map on the plan detail; without it, users could only see their own pings

### `eta_snapshots`

Computed ETAs from each user's location to the plan's destination. Written by the `compute-eta` edge function.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Auto-generated |
| `plan_id` | uuid FK | ON DELETE CASCADE |
| `user_id` | uuid FK | ON DELETE CASCADE |
| `destination_place_id` | text | Google Place ID |
| `duration_seconds` | integer | Nullable |
| `distance_meters` | integer | Nullable |
| `status` | text | Default `ok` |
| `mode` | travel_mode | Default `drive` |
| `computed_at` | timestamptz | Default `now()` |

**Constraints:** `UNIQUE (plan_id, user_id)` (migration `20260610203323`) — one row per user per plan, updated in place

### `plan_messages`

Group chat messages within a plan.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Auto-generated |
| `plan_id` | uuid FK | ON DELETE CASCADE |
| `user_id` | uuid FK | ON DELETE CASCADE |
| `message_type` | text | Default `text` |
| `body` | text | Message content |
| `created_at` | timestamptz | Default `now()` |

### `content_reports`

Reports of a message, person or plan, and one row per block. See moderation.md.
Written only by `report_content()` and the `user_blocks` trigger; each insert
pushes to the moderators.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Auto-generated |
| `kind` | text | `message`, `user`, `plan`, `block` |
| `reporter_user_id` | uuid FK | ON DELETE SET NULL |
| `reported_user_id` | uuid FK | ON DELETE SET NULL |
| `plan_id` | uuid FK | Nullable, ON DELETE SET NULL |
| `message_id` | uuid | No FK: the report outlives the message |
| `reason` | text | Chosen in the app |
| `content` | text | Copy of what was reported, taken server-side |
| `status` | text | `open` (default), `actioned`, `dismissed` |
| `resolution` | text | What the moderator did |
| `created_at` / `resolved_at` | timestamptz | |

**RLS:** `content_reports_select_own` — reporters can read their own reports. No client writes.

### `user_blocks`

Who has blocked whom. The app hides a blocked person's messages; `notify`
skips their pushes.

| Column | Type | Notes |
|---|---|---|
| `blocker_user_id` | uuid FK | ON DELETE CASCADE |
| `blocked_user_id` | uuid FK | ON DELETE CASCADE |
| `created_at` | timestamptz | Default `now()` |

**Constraints:** PK `(blocker_user_id, blocked_user_id)`; can't block yourself.

**RLS:** select / insert / delete own rows (`blocker_user_id = auth.uid()`).

### `blocked_terms`, `moderators`

Server-only (RLS on, no policies). `blocked_terms(term)` is the word list for
`clean_text()`. `moderators(user_id)` is who gets a push for each report.
### `guest_claims`

One-time codes that let a web guest carry their plans into the app
(`code`, `guest_user_id`, `expires_at`: 30 days). Server-only.
`create_guest_claim()` (guests only) returns the caller's code;
`claim_guest(code)` (accounts only) moves the guest's `plan_members`,
`venue_swipes`, `plan_messages` and the rest to the caller and deletes the
guest. See website.md.

### `invite_view_counts`

Opens of an invite link on the guest page, one row per link per day
(`token`, `day`, `views`). Written by `log_invite_view(token)`, which anyone
can call; read by `funnel_report()` (analytics-queries.md). Server-only.

### `analytics_events`

Funnel and monetization event tracking, written by `lib/analytics.ts` (fire-and-forget — never blocks the UI).

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | Auto-generated |
| `user_id` | uuid FK | Nullable, ON DELETE SET NULL |
| `plan_id` | uuid FK | Nullable, ON DELETE SET NULL |
| `event_name` | text | Required |
| `properties_json` | jsonb | Nullable |
| `created_at` | timestamptz | Default `now()` |

## Helper functions

### `my_plan_ids()`

```sql
SECURITY DEFINER, SET search_path = ''
RETURNS SETOF uuid
```

Returns all `plan_id` values from `plan_members` where `user_id` matches the current auth user. Used in RLS policies to avoid infinite recursion when `plan_members` policies reference themselves.

### `handle_new_user()`

```sql
SECURITY DEFINER, SET search_path = ''
TRIGGER on auth.users AFTER INSERT
```

Auto-creates a row in `public.users` when a new auth user signs up. Extracts `display_name` from `raw_user_meta_data`, falling back to the email prefix.

### Moderation functions

| Function | Who | What |
|---|---|---|
| `report_content(kind, reported_user_id, plan_id, message_id, reason)` | authenticated | Files a report. The caller must share the plan (or any plan) with what they report |
| `clean_text(text)` | server | Replaces listed words with `***`. Runs in triggers on `plan_messages.body`, `plans.title`, `users.display_name` |
| `mod_remove_content(report_id)`, `mod_eject_user(user_id)`, `mod_dismiss(report_id)` | SQL editor | Act on a report (moderation.md). `moderation_queue` lists open reports |
| `is_moderator()` | authenticated | Whether the caller is in `moderators` |
| `mod_list_reports(status default 'open')` | moderators | Reports with reporter, reported person and plan title. Open ones oldest first, up to 100. Raises for anyone else |
| `mod_act(report_id, action)` | moderators | `remove`, `eject` or `dismiss` an open report, through the three tools above. Won't eject a moderator. Raises for anyone else |

## Cascade behaviour

Deleting a `plans` row cascades to:
- `plan_members`, `plan_invites`, `venue_candidates`, `venue_swipes` (via `venue_candidates`), `venue_selection_events`, `location_share_sessions`, `location_points` (via session), `eta_snapshots`, `plan_messages`

`analytics_events.plan_id` is `ON DELETE SET NULL` — analytics rows survive plan deletion.

So `delete from public.plans;` is a clean wipe of all plan data while leaving `users` accounts untouched.

## Migrations

| File | Description |
|---|---|
| `0001_initial_schema.sql` | Full initial schema: all tables, enums, RLS policies, triggers, `my_plan_ids()`, `handle_new_user()` |
| `20260610203321_add_vibe_to_plans.sql` | Add `vibe` column to plans |
| `20260610203322_auto_select_policy.sql` | Allow any member to insert auto venue selections; only host for manual |
| `20260610203323_eta_snapshots_unique.sql` | Unique constraint on `(plan_id, user_id)` in `eta_snapshots` |
| `20260610203324_invites_update_policy.sql` | Allow members to update invite status |
| `20260611015929_add_eta_to_venue_candidates.sql` | Add `eta_seconds` to venue_candidates |
| `20260611025540_lifecycle_features.sql` | Add `departure_status` enum on plan_members, `arrival_time` on plans |
| `20260611034934_add_push_token.sql` | Add `push_token` to users |
| `20260611160342_venue_rich_data.sql` | Add `photo_urls`, `address`, `website_url`, `maps_url`, `user_rating_count`, `is_open` to venue_candidates |
| `20260612030000_venue_suggestions.sql` | Add `suggested_by_user_id` to venue_candidates + index |
| `20260612040000_location_points_co_member_select.sql` | Replace `lp_select_own` with `lp_select_co_member` (unlocks live friend tracking) |
| `20260624082429_rename_google_place_id_to_mapbox_id.sql` | Renamed `google_place_id` column (intermediate rename, superseded below) |
| `20260625041146_toggle_place_provider.sql` | Renamed column to `place_id` (generic); added `provider text not null default 'google'`; updated unique constraint |
| `20260625043103_add_plan_destination_coords.sql` | Added `selected_place_lat`, `selected_place_lng` to `plans`; backfilled from `venue_candidates` |
| `20261212000000_moderation.sql` | Word filter, `content_reports`, `user_blocks`, moderator pushes and tools |
| `20261212010000_funnel_report.sql` | `funnel_report()`, `invite_view_counts`, `log_invite_view()` |
| `20261213000000_guest_claim.sql` | `guest_claims`, `create_guest_claim()`, `claim_guest()`: web guests keep their plans in the app |
| `20261219000000_moderation_screen.sql` | `is_moderator()`, `mod_list_reports()`, `mod_act()` for the in-app moderation screen; report pushes open `/moderation` |
