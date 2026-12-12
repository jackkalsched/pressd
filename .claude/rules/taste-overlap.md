---
paths:
  - "backend/taste_*.py"
  - "backend/routers/overlap.py"
  - "worker/taste_*.py"
  - "tests/test_taste_*.py"
  - "tests/test_overlap_router.py"
  - "frontend/src/components/TasteOverlap.tsx"
  - "frontend/src/components/PeopleSheet.tsx"
  - "frontend/src/components/FriendsDialog.tsx"
  - "frontend/src/lib/peopleSheet.ts"
  - "mobile/components/TasteOverlap.tsx"
  - "mobile/components/PeopleSheet.tsx"
  - "mobile/components/FriendsSheet.tsx"
  - "mobile/lib/peopleSheet.ts"
---

# Taste overlap

Source of truth for the percentage between two users: what it means, how it's computed nightly and
live, the people sheet after a rating, the surfaces, and the health check. Loads when you touch an
overlap file on any side. Every family file is listed in the root `CLAUDE.md`'s index.

## What it is for and what the number means (Jack's decisions)

- Its job is to **get people to open each other's profiles, add each other, and talk in the
  discussion boards**, not to judge them. A low number is an invitation to argue about a record,
  never a rejection; no number should discourage adding someone.
- **Always a percentage**, for every pair, never blank or "not enough data". **0% = opposite, 50% =
  no evidence either way, 100% = the same taste.** 50% also covers "lots of evidence, no
  relationship". A no-evidence 50% looks identical to a measured one (same number, same drawing).
- **Relative to each person's own scale** (z-scores against their own mean and spread), so a harsh
  and a generous scorer who agree on better and worse can reach 100%. **Symmetric.** Thin evidence
  moves it a little; pairs sharing no songs but rating the same genres and clusters alike can reach
  the 70s or 20s. **Spread:** most pairs with some evidence between 25% and 85%, thin tails; neither
  bunched at the extremes nor in the middle. **Steady:** no overnight jumps when neither rated
  anything.
- **The percentage is the model's, never an LLM's.** No Claude call computes, chooses or words it.
  Claude's album measurements may enter only as inputs (the album-feature layer).
- **No feature switch**: it ships on push.
- **Success measures** (per user, before vs after their first sheet): friend requests sent, accepted
  friends per user, and the share of rated albums whose rater also posts or replies in that album's
  discussion after `rated_at` (not the review each rating already posts). Hence `requested_at` /
  `accepted_at` on friendships, `Album.rated_at`, and `OverlapEvent`. No third-party analytics.

## Computation: the layered baseline (`backend/taste_baseline.py`)

Jack chose the layered baseline over matrix factorization at the checkpoint **on believability**: its
numbers grow more confident the more two people share, while the factorization pushed pairs sharing
one record to the extremes and left heavy-overlap friends near the middle. Accuracy didn't decide it:
**plain pooling** (every other rater counted the same) predicts held-out songs better than either.
The factorization (`worker/taste_factorize.py`) is kept only to be scored beside it nightly; it's
expected to improve as records gather raters, so the choice is re-made at milestones (health, below).
Configuration: aggregate columns at weight 1.0, the final album score on, the album-feature layer
keeping Claude's six measurements and the audio means; curve `GAMMA = 0.5`, `EVIDENCE_K = 10`
(`backend/taste_overlap.py`). Nothing is fitted, which is why it lives in `backend/` (pure stdlib)
where the live path can run it.

**Nightly** (`worker/taste_nightly.run_nightly`, inside `nightly_predict` right after the artist map
persists; not on `--user` runs; own try/except and `workerrun` row `taste_overlap`):
1. One read transaction, closed before computing: `build_cells` (`taste_matrix`: every user's
   z-scored cells; aggregates 1.0, album score on), `load_album_features` / `taste_vectors`.
2. `baseline_similarity`: every pair, direct + category + feature layers → (r, evidence).
3. `to_percent`: 50 until there is evidence. `displayed` → `smooth`: eases `SMOOTH_ALPHA` (30%) a
   night, jumping if either user's `rated_at` is newer.
4. `reason_for`: a fixed template by band.
5. One bulk write transaction: `tasteitem` (`album:<id>` vectors plus `raters`, a JSON column →
   count), `tasteuser` (a row for **every** user with cells, `[]` without a vector, so freshness is
   defined for everyone), `tasteoverlap` **only for pairs off 50%** (`taste_pairs`).

Rows are replaced only if stamped at or before the night's read, so a newer row from the live path
survives. **A missing `tasteoverlap` row reads as 50%.** It computes **all pairs, growing with
users²**: before a few thousand users it must compute only candidate pairs (shared records or
artists, friends). Not built.

**Live** (`backend/taste_live.py`), only when the caller rated since their `tasteuser` row
(`is_stale`): the nightly computation on fewer users. `GET /overlap/sheet` recomputes against that
record's other raters (upserting `tasteuser` and those pairs, and **marking the caller fresh**);
`GET /users/{id}/overlap` against that one person (that pair only; `tasteuser` untouched, so a
profile opened first can't leave the sheet on last night's numbers). It loads these users' rows,
uses the stored `tasteitem` album vectors and the others' stored taste vectors (never
re-standardized), and discounts every column by the whole userbase's raters as the night does: the
caller's songs, factors and album scores counted live; artist, cluster, genre and subgenre counts
read from `tasteitem`'s `raters` (`category_raters`), falling back to the loaded users' count only for
a column new since the night (one rater short until the next nightly). No smoothing.
`tests/test_taste_live.py` pins that it reproduces the night's pairs on the same data. Read, commit,
compute, write: the connection is back in the pool while computing; a failed recompute rolls back
and the stored numbers are served.

## The reason (`taste_overlap.reason_for`)

Encouraging at every percentage, naming something real, chosen by the number's band: `kind` agree /
mixed / split / artist / genre / shared, with `subject_key`, `album`, `artist`, `genre`, and on mixed
`agree_subject_key` / `agree_album`, plus `text`. **Below 40% a reason is a split or nothing**: no
agreement under a low number. Phrased by a stable hash of the pair. **`reason_for` HTML-escapes every
name it interpolates; the only markup is a literal `<i>…</i>` around an album.** Clients draw the line
from the structured fields or tokenise that one tag: never `dangerouslySetInnerHTML` or an HTML
renderer. No grey helper caption explaining the number.

## Endpoints (`backend/routers/overlap.py`, all behind `current_user`)

People appear only as `public_user`; profiles are public, so anyone signed in may ask about anyone.

- `GET /users/{id}/overlap` (`profile_overlap`) → `{percent, reason, connecting_album_id,
  connecting_album, shared_records, shared_count}`. `percent` whole, the stored pair or 50; null only
  for yourself; 404 for a missing user. `reason` plus `album_id`, the **other user's** copy of the
  reason's record (for Compare). `connecting_album` (`{id, name, artist, art_url}`): that copy, else
  their most recent rated copy of a record you both rated, else null. `shared_records` (the first
  `SHARED_SHOWN` (3) as album briefs) and `shared_count` are sent but unused by both apps.
- `GET /overlap/sheet` (`serve_sheet`) → null, or `{sheet_id, album {id, name, artist, art_url},
  fallback, raters, people: [{user, percent, top_song, bottom_song, from_album}]}` (`fallback` always
  false, `from_album` always null, kept for old builds). `raters`: every other user with a rated copy
  of the record, friends and pending included (the heading's count). Serves the newest `owed` sheet
  under **48h** (`SHEET_TTL`) and supersedes every other owed one, and an owed sheet whose album was
  deleted or is no longer rated: its only write to sheets. Otherwise **read-only**: asking again, or
  from the other device, serves the same sheet. People: other users with a rated copy (any edition) —
  never yourself, a friend, or anyone with a request pending either way; `pick_people` takes two from
  the top quarter and one from the bottom. Songs from their copy (`scoring.top_bottom_songs`). Nobody
  left: null, and the sheet is superseded. Never strangers who haven't rated the record.
- `POST /overlap/sheet/{id}/events` `{action, target_user_id}` → `{ok: true}` (404 for someone else's
  sheet). `shown` (posted once on screen) clears it (`status` shown, `shown_at`), logged once across
  devices; `not_now` also clears it; `add`, `open_discussion`, `open_profile` are logged
  (`OverlapEvent`).
- `GET /overlap/friends/{id}` (`friends_overlap`) → `[{user, percent, relationship}]`: that profile's
  accepted friends, each with the **viewer's** overlap with them; you first with `percent` null when
  you're in their list; the rest highest first, then by name; `relationship` `self` / `friends` /
  `sent` / `received` / `none` (`Store.relationships`).
- **Profile and friends-list refreshes run after the reply** (`refresh_after_reply`, a background
  task on its own session, deduplicated per caller and set of others, `mark_fresh=False`); both answer
  from stored pairs, and the next open reads the result. Inline, a recent rater would reload their
  whole library on every open. The sheet still refreshes inline.

**Owing a sheet:** the first rating of a copy (`albums._first_rating`) inserts an `OverlapSheet`
(status `owed`) in the same commit, unless the record is a single (≤ 2 tracks) or the user already
rated it in another edition (`albums._owes_sheet`). `delete_own_account` clears the four taste tables
carrying a user id.

## Surfaces (both platforms)

**Colour:** a percentage is coloured on the score scale through `overlapScore(percent)`
(`shared/src/types.ts`: 0% at a 1, red; 100% at a 10, green), drawn by each platform's score colour
(web `songScoreColor`, mobile `scoreColor`): the pill, the sheet and the friends list. Never a fixed
green.

**Profile pill** (web `components/TasteOverlap.tsx` in `FriendProfile`; iPhone
`mobile/components/TasteOverlap.tsx` through `ProfileBanner`'s `overlap` slot): asks `fetchOverlap`
(`['overlap', viewer, id]`) on anyone's profile but your own; under the bio, a small outlined pill (web `OverlapPill`),
your own avatar then the percent in Playfair-figures on the score scale, with "taste overlap". A
figure to read, not a link. Web shows the reason as its tooltip (plain text: drop the `<i>` tags,
unescape entities); iPhone doesn't draw the reason. Drawn for friends and strangers alike; the
friend button beside it says the relationship.

**The people sheet** (web `components/PeopleSheet.tsx`, iPhone `mobile/components/PeopleSheet.tsx`):
- One mount each, `PeopleSheetHost` (web in `Layout`; iPhone in `app/_layout.tsx`), the only observer
  of `['people-sheet', userId]` (`lib/peopleSheet.ts`, `staleTime: Infinity`): asks once per page load
  / launch (a sheet owed from the other device), and again when the rating flow invalidates the key as
  its share card closes (`closeFlow`). It opens over the album page the flow lands on, never inside the
  flow, and waits behind the one-time prompts (iPhone: until username, tutorial, phone prompt and
  notifications ask are settled, and off `HELD_ON` screens).
- The cover and "{raters} people rated *album* too" ("1 person"); one row per person: avatar and name
  opening their profile, the percent, **Add** (then Requested), best and worst song drawn as For You's
  review previews draw them (green up / `#e0492b` down `Triangle`, one decimal); then **Not now** and
  **Open the discussion** (`resolveThread`, then `threadPath` on web; `/thread/[subject]` on iPhone). Rows on iPhone
  draw the songs as `ReviewCell` does. Web: a dialog (`fade-in` + `pop-in`), people side by side on desktop.
  iPhone: a bottom sheet (dimmed backdrop, grab handle, drag down or tap outside to close).
- `shown` is posted on first render (web, once per sheet per page load via a module-level set, since
  `Layout` remounts) or the Modal's `onShow` (iPhone, once per launch). Closing it any way but a
  profile or the discussion posts `not_now`; Add, a profile and the discussion post their own actions
  with `target_user_id`. Closing clears the cached sheet so a remount can't reopen it.

**Friends list**, behind the **Friends** figure (iPhone `FriendsSheet` from `ProfileBanner`'s figure
`onPress`; web `FriendsDialog` from `FriendProfile`'s stat row): a row opens the profile and shows the
bio in one line; on someone else's list each row but yours ends in the profile button's words — **Add**
or **Accept** (both `addFriend`, which accepts a pending request), **Requested** or **Friends** — to
the right of the overlap. Your own list has none.

## Health (`worker/taste_health.py`, the `taste-health` job in `nightly-predict.yml`)

Runs after `predict` whatever it did, needing only `DATABASE_URL`. Scores the shipped baseline
(default weights, `GAMMA`, no γ search) against the checkpoint's factorization (rank 8, reg 5, bias
reg 5, aggregates 0.25, album score off, measures 1) and plain pooling on `taste_evaluate`'s hold-out,
and writes one `workerrun` row, job `taste_health`. **Jack's morning brief reads its `detail_json`, so
its keys are a contract — add, never rename:** `users`, `users_sharing_50`, `accuracy` {baseline,
factorization, pooling, held_out}, `spread` (the baseline's raw p10–p90 over pairs with evidence,
`in_band`, `pairs`, `pairs_off_50`), `user1` {highest, lowest, most_shared}, `milestones_crossed`,
`checkpoint_due`, `overlap_stage` (the latest `taste_overlap` row's `status`, `finished_at` and
`age_hours`, or null). The job goes red when that stage errored, has been `running` over 6h, or last
ran over 36h ago: the stage's only alarm. **Milestones** (`users_1000/2500/5000/10000`;
`sharing50_50/100`, users sharing ≥ 50 songs by `track_id` with someone) fire once, the first night
absent from every earlier `ok` row; a due one puts `taste_evaluate`'s full report in the row as
`report_md`. The decision is Jack's; nothing switches. Nothing per-user leaves the database (public
repo).

New taste-overlap code gets a test beside the others in `tests/`.
