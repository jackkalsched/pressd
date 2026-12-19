# backend/CLAUDE.md

Source of truth for the FastAPI service: data model, auth, migrations, scoring, recording identity,
carryover, credits, genres, router notes, caching and performance. Loads when you touch `backend/`.
Feature areas that span both clients live in `.claude/rules/` (bins, taste overlap, upcoming and
tracklists, threads, search, profiles, artist and stats).
Every family file and what loads it is listed in the root `CLAUDE.md`'s index ("The family"), which
is always loaded.

## Shape

```
 iOS (Expo)  ─ mobile/lib/api ─┐
 Web (Vite)  ─ frontend/src/api ┤  configureApi: base URL, token storage, 401 handler
                                ▼
                      shared/src/api.ts   snake_case → camelCase, REST + JWT bearer
                                ▼
            backend/main.py  (CORS, routers, init_db() on startup, /health, memory.py's startup event)
              routers/ ── scoring.py ── global_rating.py ── trackkeys.py
                                ▼
                       Postgres (Supabase host)
                                ▲  nightly
            worker/nightly_predict.py ── song_score_model.py, artist_clusters.py,
                                         theme_predictor/ (Anthropic), catalog_predict.py
```

Hubs, by blast radius: `backend.database` and `backend.models` (everything breaks);
`backend.trackkeys` (imported by web, worker, theme_predictor and scripts: break it and every
cross-user grouping silently forks); `backend.scoring` (both workers: predictions and outcomes leave
one scale); `shared/src/api.ts` (both apps); `song_score_model` (the whole ML pipeline).

## Database and migrations

- Postgres only. The backend connects as `postgres`, which owns the tables and has `BYPASSRLS`.
  **Row-level security is on for every public table, with no policies**, so Supabase's
  auto-generated REST API (`anon` / `authenticated`) reads nothing. The last migration in `init_db()`
  enables RLS on any table lacking it, so new tables are covered on the next boot. **Never add
  `FORCE ROW LEVEL SECURITY`**: it would bind the owner too.
- Migrations are a list of idempotent SQL strings in `init_db()` (`database.py`), run on **every
  startup**. No Alembic, no version table. Adding a column = a SQLModel field **and** an
  `ALTER TABLE … ADD COLUMN` line. `_exec_migration` swallows "already exists" and logs everything
  else. Before an `ADD COLUMN` or `CREATE INDEX IF NOT EXISTS`, `_already_applied` asks the catalog
  (no lock) and skips one already applied, and the boot sets `lock_timeout` to 5s: an `ALTER TABLE`
  takes its exclusive lock before discovering the column exists, and Postgres queues every later read
  behind a waiting lock, so two booting backends once stalled every album read. A migration that can't
  get its lock in 5s logs and runs again next boot. Migrations include `DELETE`s and full-table
  `UPDATE`s with `statement_timeout = 0` (P7).
- A one-shot data migration is a `DO` block in `init_db()`, written so a re-run does nothing.
- `_build_engine` sets TCP keepalives so a connection lost while the Mac slept raises about a minute
  after wake instead of hanging in `poll()`.
- Pool: `DB_POOL_SIZE` / `DB_MAX_OVERFLOW`, default 5 + 10 with `DATABASE_URL` (Render, GitHub
  workers) and 2 + 2 when configured from `PG_*` (anything on the Mac). **Supabase's session pooler
  allows 15 clients across the whole project, production included**: never hold a connection across
  an outbound or LLM call.
- `PHONE_HASH_KEY` is the HMAC key phone numbers are stored under: **the same value on Render and in
  local `.env`**, since both write the production database. Unset, adding a number answers 503; there
  is deliberately no fallback literal.
- `MALLOC_ARENA_MAX=2` is a Render env var (glibc reads it only at process start). `backend/memory.py`
  (startup event) holds AnyIO's thread pool to the DB pool's size (`limit_threads`) and calls glibc's
  `malloc_trim(0)` every 60s (`trim_forever`; a no-op off glibc). See P13.
- `created_at` (`PressUser`, `Album`), `requested_at` / `accepted_at` (friendship) and `rated_at`
  (album copy) are `TIMESTAMPTZ` (set by the ORM; `DEFAULT NOW()` for raw SQL), **null for rows older than the column** (never back-stamped).
  Count with `created_at > …`, never `created_at IS NULL OR …`. `create_album` stamps `created_at`
  server-side because it takes an `Album` straight from the body. `rated_at` is the copy's **first**
  move to rated (`albums._first_rating`: previous status not rated *and* `rated_at` null); use it,
  not `date_rated`, which every save rewrites. Declining or unfriending deletes the friendship row.

## Models (`models.py`)

- `Album` is a **per-user copy**, not a record; anything global pools copies. A mapper event keeps
  `Album.subject_key` in step with artist + name on every write, because albums are constructed in
  several places and `PATCH` writes arbitrary fields through `setattr`.
- `Song.track_id` points into the global `Track` (one recording), so audio is analysed once and
  shared. That split is what makes the ML affordable.
- `favorite_*_id`, `top_song_id` are **plain ints, not FKs**: a deleted album should blank the pick,
  not block the delete.
- Session hooks registered from `models.py`: `genre_sync` (one set of genre tags per record) and
  `tracklist_settle` (`.claude/rules/upcoming-and-tracklists.md`).
- Feature tables: `Block` (blocking), `ContactInvite`; bins: `Bin`, `BinEntry`, `BinTrack`, `BinCover`,
  `BinReport`, `BinView`, `SongPrediction`; taste overlap: `TasteItem`, `TasteUser`, `TasteOverlap`,
  `OverlapSheet`, `OverlapEvent`. Each is described in its rule file.
- The `spotify_id` columns are dead (Spotify was removed; no album ever carried one).

## Auth (`deps.py`)

- Every endpoint touching user data depends on `current_user`; identity never comes from a client
  `user_id`. `optional_user` for the few open-but-personalised routes.
- **Profiles are public:** `authorize_view` / `viewable_user_id` let any signed-in user read any
  user's library, copies, ratings and stats (404 for a user that doesn't exist).
- `authorize_friend` (accepted friendship only; pending grants nothing) guards what is a
  conversation between friends: comments on a copy (`comments.py`) and `/stats/analysis` (P10).
- A recommendation note is blanked for anyone but its recipient (`albums._for_viewer`).
- `thread_access` / `authorize_thread`: a thread is readable only by someone who **has rated that
  record** (spoilers). The one exception and the post-author rating lookup are described in
  `.claude/rules/threads-reviews-likes.md`.
- `public_user` (id, name, avatar, bio) is the only shape one user may see of another; `own_user`
  adds the caller's private state and backs `auth_response` and `GET /users/me`. Returning a
  `PressUser` row hands every column (email, provider ids) to the caller.
- `JWT_SECRET` falls back to a public literal for local runs; on Render (`RENDER` set) the web
  service refuses to start without it (`main.on_startup`; not in `deps.py`, which the workers
  import). It is assumed, not verified, that Render sets `FIREBASE_CREDENTIALS_JSON`.
- Open by design: `routers/public.py` (aggregate marketing charts; nothing per-user may ever go
  there; it duplicates rather than shares `discover.py`'s charts), sign-in (account creation happens there), invite lookup,
  avatar/banner/bin-cover bytes (an `<img>` can't send a header), and the `/search/*` catalog proxies.
- `routers/util.py` requires a signed-in caller, declared once on the `APIRouter`
  (`dependencies=[Depends(current_user)]`), because the original gap was endpoints added without it.
  The apps use `album-color`, `artist-image`, `backfill-covers` and `cover-tone/{album_id}` (the share
  cards' contrast: `cover_tone` reads a copy's cover in three bands with Pillow, behind `authorize_view`,
  fetched only from the catalog hosts in `_COVER_HOSTS` since a copy's art URL is client-writable, and
  memoised per URL in-process); the rest is a maintenance console
  (genre backfills, model download, audio analysis), each also behind `admin_user`: only ids in
  `ADMIN_USER_IDS` (comma-separated; unset means nobody) may call them.

## Account deletion (`DELETE /users/me`, `users.delete_own_account`)

Set-based SQL, one statement per table. Posts are tombstoned (author and body cleared, as
`DELETE /posts/{id}` does) because replies hang off them; votes come off and counters are recounted;
recommendations sent stay with their recipients, unnamed; avatar and banner rows (`UserAvatar`, `UserBanner`) go; blocks either
way; `ContactInvite` rows the user sent; the four taste tables carrying a user id (`tasteitem` is keyed
by copy and the next nightly drops it); bins per `.claude/rules/bins.md`. **A table that gains a user
foreign key must be added here**, or deletion fails on the constraint.

`verify_subject_keys.py` is the reusable fragmentation check (`.claude/rules/threads-reviews-likes.md`).

## Recording identity (`trackkeys.py`, `tracklink.py`)

- `trackkeys.py` is pure stdlib, safe to import anywhere. Catalogs disagree about editions,
  feat-credits and apostrophes; the keys collapse "Take Care", "Take Care (Deluxe)" and "Take Care
  (Deluxe Version)" into one record.
- `recording_key`: the album's **primary** artist (`artist_key`; a song's own credit only when it
  names none of the album's artists and most of the copy's songs are like that, as on a soundtrack)
  plus the title with each `(…)` / `[…]` group and ` - …` tail classified.
  - **Folded** (same recording): remaster/remastered (any year), deluxe, expanded, anniversary,
    edition, bonus, explicit/clean, album/original version, reissue, and credits that *start* with
    feat/ft/featuring/with.
  - **Kept apart** as a `||v:` tag: live, demo, voice memo, acoustic, unplugged, stripped, piano,
    orchestral, instrumental, a cappella, session, rehearsal, alt/alternate, take N, outtake, basic
    track, sped up, slowed, reverb, edit, mono, stereo, and any "<x> remix" / "<x> mix" /
    "<x> version" (Taylor's Version), keeping the naming words so two remixes don't share audio. A
    version word wins over a credit ("(Afrojack Remix ft. Pitbull)" stays a remix).
  - An album name contributes a tag only from a **trailing** qualifier ("Loveworm (Bedroom
    Sessions)" → `v:session`) and only when the title has none; never from a plain word search
    ("Dark Lane Demo Tapes" is original songs), and never from "(Extended Version)" / "(Special
    Version)", which on an album name an edition (`_ALBUM_EDITION`; on a song it stays a mix).
  - NFKD-folded, apostrophes dropped, Unicode letters kept; a punctuation-only title keys on its code
    points.
- `tracklink` adds what one title can't decide: **two songs on one copy never share a track** (the
  second "Karma" is `||alt2`, ordered so every copy agrees), and duration is a tiebreak only, within
  10s (many songs have none; copies of one recording differ by up to 6s).
- The only writers of `Song.track_id`: `link_album` (import, via `albums._link_tracks`),
  `link_unlinked` (worker `build_tracks`) and `link_bin_entries` (bin tracklists), on the same
  `copy_keys` / `resolve`. A split track never inherits a legacy `songaudiofeatures` row:
  `backfill_audio` copies one only when it was analysed after the track was created.
- `_clean`, `album_key` and `track_key` are unchanged legacy keys; `album_key` is a stored unique key
  and must stay byte-stable; `track_key` is legacy.
- Known gaps: an album that is live throughout with bare titles ("MTV Unplugged in New York") shares
  the studio keys; `subject_key_album` / `match_title` still fold "(Taylor's Version)" and "(Remix)"
  into the original on threads and the community view.
- **Open (Q8): three album-grouping keys disagree.** `album_key` (stored, folds nothing),
  `subject_key_album` (folds editions and diacritics), and `global_rating.record_key` (bare
  `.strip().lower()`), the last inlined again in `discover.py`, `public.py` and `social.py`. So
  "Take Care" and "Take Care (Deluxe)" are one thread but two chart rows, while `/discover/heated`
  groups correctly on `subject_key`. Moving the charts to `subject_key_album` re-ranks the boards:
  Jack's decision.
- **Open (Q13):** `routers/util.py` has a local `_artist_key` that also deletes spaces, unlike
  `trackkeys.artist_key`; probably deliberate for exact-matching Deezer hits, unconfirmed.

## Carryover (`carryover.py`)

`GET /albums/{id}`, for the owner, sends `carried_score` / `carried_from_album_*` on each unscored
song whose `track_id` the same user has scored on another of their records (rated or listening; never
another user's). A source counts when both durations are known and agree within 5s; without
durations, a ≤6-track source (single/EP) does, or any source sharing at least `MIN_SHARED_TRACKS` (3)
tracks with this record (which makes it an edition). Positional titles (intro, outro, skit…:
`is_positional_title`) need agreeing durations or that overlap and don't count towards it;
disagreeing durations always refuse. Real editions share 4+ tracks and unrelated pairs at most 2.
Most recent wins. Both rating screens seed it through `shared/src/rating.ts`: the song shows its
score with a "from <album>" note, counts as done, stays editable, Next passes over it. Written to the
new copy on the next save, never back to the source.

## Credits (`credits.py`)

`Album.artist` is the **primary** artist alone; other credited artists are in `Album.extra_artists`,
a JSON list filled by `/search/resolve` from the catalog's structured credit: Deezer's Main
contributors (never Featured), MusicBrainz's artist-credit, and for iTunes (one joined string) the
collection's `artistId` for the primary and the same album on Deezer for the rest (`_itunes_credit`).
A Deezer or iTunes co-artist counts only when the other catalog's printed credit names them too
(`named_in`): Deezer lists band members as Main beside the band. A name contained in the primary's is
the same act (`Ye` beside `Kanye West`). Every identity key stays on the primary. For display and
every per-artist number (artist page, league tables, SAR, bang/skip, scatter, most-rated artist, the
profile's Artists count) a record belongs to **each** credited artist in full (`album_artists`,
`song_artists`, which also reads a joined song credit naming one of them). Never split a credit on
punctuation: AC/DC, Bob Marley & The Wailers, Catfish and the Bottlemen, Tyler, The Creator.
`GROUP_MEMBERS` holds an act filed under its members (Silk Sonic → Bruno Mars with Anderson .Paak,
`expand_groups`, applied in `/search/resolve`; no page of its own). Add a name only by Jack's
decision; Clipse and Rae Sremmurd stay artists.

## Genres (`genres.py`, `genre_sync.py`, the tagger in `routers/albums.py`)

- **`backend/genre_taxonomy.txt` is the source of truth** (Jack, December 2026): 24 main genres at
  the margin (`GENRES`), every subgenre indented under them (`SUBGENRES`, about 1,050 names; one name
  may sit in several branches). "Easy Listening" heads a branch but isn't a main genre. Change the
  taxonomy there; web's `GENRE_COLORS` (`frontend/src/pages/Stats.tsx`) has one colour per main genre: change both.
- An import keeps the catalog's genre (iTunes `primaryGenreName`, Deezer's first genre) only when the
  taxonomy has it (`taxonomy_genre`: synonyms, and a name the taxonomy files under one main genre is
  that genre, so "Disco" is Dance and "K-Pop" is Pop); otherwise it's left empty. Then
  `_queue_genre_tagging` asks Claude Haiku (`_classify_genre_claude`) for a genre and three subgenres
  whenever the album lacks **either** (`_needs_genre_tagging`), filling only what's empty. Haiku is
  shown the whole taxonomy as a cached system block (about 7k tokens) and anything it answers outside
  it is dropped (`taxonomy_subgenre`, `_clean_subgenres`). Last.fm (`backend/generate_genres_lastfm.py`,
  whose own Claude backfill calls the same tagger) is the fallback when Claude returns nothing or
  fails, filtered the same way; a Claude failure must never raise past it.
- `canonical_genre` / `canonical_subgenre` stay lenient (they rewrite to the taxonomy's spelling when
  they can and pass anything else through), because copies and the record hooks run through them and
  must never blank a record's older tags. Stored genres from before the taxonomy (Hip-Hop, Disco,
  Funk, Afrobeats) are rewritten by `python -m backend.normalize_genres` (`--dry-run` first); one the
  taxonomy hasn't (Latin) stays until that record is re-tagged.
  Re-tag what's off the list with `python -m backend.generate_genres_lastfm --off-taxonomy --overwrite`
  (`--list-only`, then `--dry-run`, then with `--backup`): one copy per record whose tags aren't all
  from the taxonomy, so one Haiku call per record. In December 2026 all 1,141 such records were re-tagged by hand onto the taxonomy (old tags in `tags_backup_offtaxonomy_2026-12-17.json`, main checkout).
- **"Alternative" is a qualifier, never a genre** (`QUALIFIERS`, `genre_qualifier`):
  `canonical_genre("Alternative")` is None, the tagger is told the catalog said it so it picks the
  genre it qualifies, and a bare "Alternative" subgenre is tied to the genre ("Alternative Rock") by
  `canonical_subgenre(raw, genre)`.
- **One set of genre tags per record** (Jack's rule): every copy of a `subject_key` carries the same
  `genre` and `sub_genre1–3`, kept by session hooks (`_before_flush` / `_after_flush`), not at the
  writers. A new copy takes the record's tags (a record nobody holds keeps the catalog's); a copy
  whose tags change through the ORM writes them to every other copy in the same flush; a copy renamed
  onto another record takes that record's. So the tagger runs once per record.

## Scoring: three frameworks, never conflate them

### 1. A rated album, on the user's own distribution (`scoring.py`)

`compute_album_score` = the song mean plus each of four factors **z-scored and weighted**:

- theme, replay_value, production, distinctness share a fixed **60-point budget** stored per user
  (defaults 25/15/15/5, each ≥5). Weight = points / **100** (`weights_from_points`), so the weights sum
  to 0.60: the song mean is the level, the factors the adjustment, which is why the 1–10 clamp is
  load-bearing.
- Each factor is z-scored against the user's own distribution **shrunk toward the userbase prior**
  (`shrink_to_prior`, `SHRINKAGE_K = 5` album-equivalents), which stops a two-album library producing
  a near-zero SD that pins every score to the clamp.
- **EPs are ≤6 tracks** (`EP_MAX_TRACKS`): no factors, score = song mean. Restated as `isEP` in both
  rating screens: change all.
- **Singles are ≤2 tracks** (`is_single_release`; a copy with no tracklist isn't one). A single is a
  **song** (Jack's decision): `PATCH /albums/{id}` sets its score straight to its songs' average, no
  factors, no library rescore. Singles count toward artist stats but stay out of the library
  (`GET /albums/?exclude_singles=true`, asked for by Library, Rankings, profile and genre pages under
  `['albums', status, id, 'library']`), out of `GET /stats/summary`'s `total_albums_rated`, out of
  the stats boards (`stats._single_ids`), and off userbase-wide charts.
- **The factor budget has no UI.** `PUT /users/{id}/factor-weights` exists and recomputes; both
  rating screens read the weights (`fetchFactorWeights`); nothing writes them, so every user is on
  25/15/15/5. Re-add an `updateFactorWeights` wrapper when the UI lands.

### 2. The global Pressd rating, on the userbase distribution (`global_rating.py`)

The same album shows a different number to the userbase than in a library, by design. It pools the
**raw inputs** of every copy and runs `compute_album_score` once, as if the userbase were one
listener; it never averages finished per-user scores (each is on its owner's scale). Song scores are
averaged **per track first** (`track_id`), then across tracks, so a 16-track deluxe can't outvote the
standard. Factors are averaged across copies with a complete set. Track count comes from the
**longest** copy; a release is a single only if **all** copies look like one. Memoised 60s
(`_CACHE_TTL_S`), cleared by `invalidate_cache()` on any song rating or album finish.

### 3. Predicted scores

Built by the worker (`worker/CLAUDE.md`), composed through `backend.scoring` so a prediction and its
outcome share one formula. **Served** behind `MIN_RATED_ALBUMS = 10` (`scoring.py`):
`predictions_unlocked` makes `/discover/picks` return `[]`, and album list, detail and the community
payload blank every `PREDICTION_FIELDS` column (`_hide_predictions`). Rows stored before the gate are
hidden, not deleted.

## Journeys

**Submit a rating.** `GET /albums/{id}` (carryover) → `shared/src/rating.ts seedDrafts` →
`POST /songs/batch-rate` (writes scores, **no recompute**) → `PATCH /albums/{id}` (`update_album`:
status + factors, and `top_song_id` when the phone asked about a tie first; the album is scored at
once against the **cached** averages, `scoring.score_one_album` over `cached_prior` (re-read every
10 min) and `cached_user_stats` (as of the user's last rescore); `invalidate_cache()`;
`_queue_song_repredictions`, which fails on Render, Q11) → returns album + songs, which the phone
uses as the final score (no refetch). **After the reply** (Jack's decision: the rater never waits on
it) `_rescore_library` runs `recompute_user_scores` for the rater's library (one aggregate query and
one `UPDATE … FROM (VALUES …)` of the scores that moved, `write_scores`: a list of parameter sets is
a round trip per album on psycopg2, and the moving prior drifts nearly every score), which also
settles the just-rated album against its new averages and refreshes the caches; an autosave of an
unrated album skips it. So the score shown on finishing can differ slightly from the one stored a
moment later, most for a small library. Nightly,
`rescore_library_scores` makes every user's scores exact against the day's prior; other users' stored
scores lag by the day's drift in the shared prior meanwhile (negligible at two decimals). Charts
recompute from raw ratings and are unaffected.

**Charts** (`discover.charts`): selects every rated album, facets/filters/groups in Python twice
(today and yesterday, for movement), ranks by `compute_global_ratings()`. A record charts only with
`MIN_CHART_RATERS` raters in the period (`{"week": 3, "all": 5}`), applied to yesterday's board too
so a record crossing the bar reads as new, not a climb. The public charts don't apply it. Filters:
period, genre, **subgenre** (any of a copy's three slots, exact match; `facets.subgenres` lists every
one, most-carried first), decade, year, artist.

**Compare tab** (`social.get_compare`): accepted friends → every rated album of the caller and
friends, keeping albums with the caller's score and ≥1 friend's; the widest spread is flagged
"disagreement". Scoped to the friend set, but live and uncached on every Social open.

**Picks** (`discover.picks`): `ORDER BY predicted_score DESC` over `albumprediction` (the whole
catalog, per user), `[]` below `MIN_RATED_ALBUMS`, excluding anything rated or in the library.

**Pass it on** (`discover.recommend_suggestion`, `?exclude=albumId:friendId,…`): the caller's rated
albums with score ≥ 8.0 **and** in their own top quarter, with a tracklist; accepted friends with ≥
`MIN_RATED_ALBUMS` rated; `albumprediction` > 7.5 for that friend on `album_key`; drop friends owning
the record in any edition (`subject_key`); a random pair avoiding recent ones; null when none. **The
friend's predicted score is never sent** (it's built from their ratings): the response is the album
and `public_user` only. Client side: `.claude/rules/design-cross-platform.md`.

**Rating reveal** (`discover.rating_reveal`, `GET /discover/reveal/{album_id}`, owner only): the
copy's rank among the caller's rated albums (singles out), accepted friends with a rated copy by
`subject_key` (blocks out), up to `REVEAL_SUGGEST` (12) friends by Pass it on's rule for this one
record, highest predicted first (the scores themselves are never sent; the reveal shows three and
refills as each is sent), and up to `REVEAL_WALL` (30) of the caller's covers.
Client side: `mobile/CLAUDE.md`.

**Recommend** (`albums.recommend_album`): refuses without a tracklist; fills in whatever the
recipient's shell copy is missing but leaves anything they've engaged with alone.

## Router notes

- **`routers/albums.py`**, the largest. `import_album` dedups, inserts (through `create_copy`, also
  used by bins), then `_link_tracks` → `tracklink.link_album`. An existing copy returns
  `already_existed: True` and only backfills a missing cover. `GET /albums/{id}` also returns `owner`
  (`public_user`) and `viewer_copy` (`{id, status, score}`: the caller's copy in any edition, by
  `subject_key`, or null), which both clients use to decide what someone else's copy offers.
  ⚠️ **`GET /albums/` returns albums without songs**; only `GET /albums/{id}` carries them, so
  anything needing per-song state for a listed album must fetch it. Each listed album does carry
  `songs_rated` / `songs_total` (`_song_progress`: one grouped count, plus carryover on the owner's
  unfinished Listening copies), which both Listening shelves show as `5/12`. `_first_rating` / `_owes_sheet`
  (taste-overlap sheet), `_notify_rating` / `_notify_review` (push; likes are `push.notify_like`), `fill_tracklist` (merge).
- **Open (Q15):** `GET /albums/{id}/report` (`album_report`) has no client since the web report
  component was deleted. It does real work (per-song bang/skip, album rank, distribution, artist
  snapshots). Shelved or superseded by the share card? Jack's decision; don't delete it unasked.
- **Open (Q9):** `PATCH /songs/{id}` has no client. It's the only rating path that recomputes an
  album score inline and invalidates the global cache; `POST /songs/batch-rate` does neither, safe only
  because `PATCH /albums/{id}` always follows it. Keep or remove: Jack's decision.
- **Open (Q11):** three background threads in `albums.py` can't fully work on Render.
  `song_score_model` imports `sklearn`/`scipy` unguarded and neither is in `requirements.txt`, so
  `_queue_song_repredictions` always raises (caught and printed); `_queue_predictions` guards its
  import (`predict_single`), so only its song-model stage no-ops; `_queue_genre_tagging` works.
  Probably intended since the worker split; unconfirmed.
- `routers/stats.py`: `/stats/score-range` has no caller left. `/stats/analysis` is an uncached Claude
  call (P10); no client calls it.
- `PUT /albums/{id}/review` edits a review later; both it and the rating flow's `publishThoughts`
  post into the thread through `threads.sync_review_post`.

## Search proxies (`routers/search.py`)

Deliberately two-phase: `/search/{itunes,deezer,mb}` return **identity only**, one HTTP call per
source, because they back autocomplete; `/search/resolve` fetches the tracklist for the one album
picked (iTunes costs one more call for its `artistId`, three for a collaboration). Results memoised
600s, max 500, per process. MBIDs ride on a search result and are dropped at import (no `mb_id` on
`Album`; only `ArtistMeta.mb_artist_id` persists one); cross-user dedup runs on `trackkeys`. MB's
real contribution is `release_date` for announced albums, flagged `upcoming`. Archive covers are stored
as the `front-500` thumbnail (both `search.py` resolve and the `util.py` backfill).

## Artist photos (`routers/util.py`)

Deezer only, no fallback (it covers nearly the whole library); cached in `ArtistMeta` for 30 days. The
matcher guards four Deezer behaviours that each silently return the wrong artist: imposter rows with
the same name (take `max(nb_fan)`); "no picture" served as a real URL whose md5 is the empty string's;
rate limiting delivered as **HTTP 200 with an error body** (3 attempts with backoff, since caching a
miss blanks the artist for 30 days); punctuation suppressing hits ("J.I.D." finds nothing: strip it
from the query, keep it for the match). fanart.tv was rejected.

## Caching

| Cache | Where | TTL | Scope |
|---|---|---|---|
| global ratings board | `global_rating.py` | 60s | process |
| search results | `routers/search.py` | 600s, max 500 | process |
| new releases | `CachedFeed` row, memory copy re-read every 30 min | rebuilt 6h, served ≤3 days | shared |
| upcoming releases | `CachedFeed` `upcoming_releases`, memory copy every 30 min | rebuilt daily | shared |
| Apple JWKS, FCM creds | `auth.py`, `push.py` | — | process |
| artist photos | `ArtistMeta` | 30d | shared |
| album LLM factors | `albumfactors` | forever | shared |
| taste overlap | `tasteoverlap`, `tasteuser`, `tasteitem` | nightly + live path | shared |

Everything in-process is correct only because the backend is **one process** (P5). The ratings board
stays in memory on purpose: it's invalidated on every rating, so a stored copy would be rebuilt as
often and cost a round trip per read. `CachedFeed` is keyed by feed name; a new slow-changing feed is
a new key, not a table. Hottest paths: `/discover/charts`, `/social/compare`,
`/albums/{id}/report`.

## Performance and risk notes

| # | Current | Risk | Cheapest fix |
|---|---|---|---|
| P1 | A rating rescores only the rater; the prior is still one scan over every rated album's four factors per rating | LOW | — |
| P2 | `/discover/charts` reads every rated album and groups twice in Python, uncached | HIGH | memoise on the filter tuple with the 60s TTL + invalidation hook |
| P3 | `/discover/picks` does `NOT EXISTS` on `lower(trim(…))` with no functional index | MEDIUM (`albumprediction` grows users × catalog) | functional index, or store `album_key` on `Album` |
| P4 | `/albums/{id}/report` aggregates the whole song table then filters in Python | MEDIUM | `.where(Song.album_id.in_(...))` |
| P5 | Ratings board and search cache are per-process | HIGH at a 2nd instance | move the board to shared storage before scaling out |
| P6 | `quick_build` (new releases fallback) has no single-flight; runs only after the worker failed 3 days | LOW | — |
| P7 | Many migration statements every boot, incl. `DELETE`s and full-table `UPDATE`s | LOW–MED | a `schema_version` table |
| P8 | Render's pool (5 + 10) equals the whole project's 15 pooler clients | HIGH at scale | size against limit ÷ instances, or the transaction pooler |
| P10 | `GET /stats/analysis`: uncached, untimed, unbounded Claude call in a blocking `def`, reachable for a friend's library | MEDIUM, latent | delete, or cap + cache |
| P13 | Render Starter (512 MB) OOM'd: glibc gave each pool thread its own arena holding the high-water mark of heavy reads (Pressd-wide artist page, charts, trending, stats summary, friends overlap). `memory.py` + `MALLOC_ARENA_MAX` hold it | MEDIUM | if it recurs: aggregate those reads in SQL, else a bigger instance |

## Analytics seams

No product analytics exists (`@react-native-firebase/analytics` ships in the mobile bundle unused;
web counts page views only via Vercel Web Analytics). If added: invite→signup at the invite acceptance
in `users.py` (`Invite.accepted_at`); recommend→rate at `albums.recommend_album`
(`recommended_by` / `recommended_at`); rating-funnel drop-off is the gap between `batch-rate` and
`PATCH /albums`; discovery→library is `/discover/picks` → `POST /albums/import`. The share card is
rasterised client-side to a bare PNG (no server image, deep link or event), so the main growth
mechanic is unmeasured; a `GET /share/{album_id}.png` plus an `/a/{id}` landing route would fix
measurement and attribution together.
