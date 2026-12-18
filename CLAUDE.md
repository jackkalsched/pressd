# CLAUDE.md

The source of truth for how Pressd works and how to change it. Loads in every session. The rest of
the family (index at the end) loads when you touch the files it covers.

## What Pressd is

A social music rating app, Letterboxd for albums, aimed at the RateYourMusic/AOTY crowd (live at
pressdmusic.com and on TestFlight; user-facing copy says "Pressd", no apostrophe). A user rates every
song on a record, then the record on four external factors, and gets a composite score. They follow
friends, recommend albums, discuss records, and see what everyone is rating.

**Songs unlock one at a time, in track order, on the first pass.** The point is listening front to
back, so don't add jump-ahead affordances without Jack's decision. Once rated, any song or factor can
be edited freely, which recomputes the score. A song already scored on another of the user's records
(the single, the standard edition) arrives pre-filled and counts as done (carryover, `backend/CLAUDE.md`);
a pre-filled song further down stays locked until reached. The first-pass rules live once, in
`shared/src/rating.ts` (`seedDrafts`, `firstOpenIndex`, `canJumpTo`, `nextTrackIndex`).

- **To Listen** — the queue, best-predicted first. **Listening** — mid-album. **Rated** — score, four
  factors, optional review.
- **Recommending** drops an album into a friend's To Listen (`recommended_by`, `recommendation_note`).
  Offered only on a record you have finished rating, in any edition (Jack's decision).
- Surfaces: Library/profile, **Rankings** (the `ratings` keys and web's `/ratings` route keep the old
  name), Charts, For You, Social, threads (one discussion room per record), Bins, Upcoming, Search.

**Web and mobile stay in lockstep on features**; layout and visual design differ per platform. Gaps
that remain are listed in `frontend/CLAUDE.md`.

## Repo map

```
backend/          FastAPI web service            → Render (uvicorn backend.main:app)
frontend/         React 19 + Vite 8 SPA          → Vercel
mobile/           Expo SDK 57 / RN 0.86 iOS app   → TestFlight
worker/           ML pipeline + scheduled jobs   → GitHub Actions (nightly-predict.yml etc.);
                  song_score_model.py is the LightGBM per-song model (train + inference)
ops/launchd/      nightly audio ingest           → launchd on Jack's Mac, from a deploy clone of main
shared/           @pressd/shared: TS consumed by both clients, no build step
theme_predictor/  Claude album analysis; imported by the worker AND the web service
tests/            pytest, backend only; never opens a database connection (tests/conftest.py)
data/bins/        curated bins' source lists (<slug>.csv, .json, .blurbs.json)
corpus/           cached per-album LLM analyses (gitignored, local only)
```

Stack: FastAPI + SQLModel on **Postgres only**. Supabase is just the Postgres host: no SDK, no
Supabase auth. Firebase is used for FCM push and phone verification only. React Query 5 on both
clients, Tailwind 4 on web, expo-router on mobile. Plain REST + JSON, snake_case on the wire,
camelCase at the client boundary (`shared/src/api.ts`).

## Run it

Python 3.13 (`runtime.txt`), Node via npm workspaces. Run everything from the repo root unless noted.

```bash
pip install -r requirements.txt && uvicorn backend.main:app --reload   # :8000 (load_dotenv expects the root)
npm install && (cd frontend && npm run dev)                             # :5173
cd mobile && npx expo start      # never `npx expo prebuild --clean` casually: it wipes native config (mobile/TESTFLIGHT.md)
PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 python3.13 -m pytest tests -q -p no:warnings   # a global pytest_asyncio plugin breaks plain pytest
pip install -r requirements-worker.txt   # worker deps: deliberately NOT on the web service
```

Worker commands are in `worker/CLAUDE.md`; the audio ingest's in `.claude/rules/audio-ingest.md`.

⚠️ **Local `.env` points at the production database** (`PG_HOST`, Supabase pooler), and `init_db()`
runs every migration on startup. Starting uvicorn locally after adding an `ALTER TABLE` applies it to
production. Local `.env` doesn't set `JWT_SECRET` (falls back to a public literal; Render won't start without it).
Render's settings (plan, env vars, start command) live in its dashboard; there is no deploy file.

**Env vars** (detail in `backend/CLAUDE.md`). Files: `.env` (root), `frontend/.env.local`, `mobile/.env`.
- Backend/worker: `DATABASE_URL` or `PG_HOST`/`PG_PORT`/`PG_DB`/`PG_USER`/`PG_PASSWORD`, `JWT_SECRET`,
  `TOKEN_TTL_DAYS`, `APP_URL`, `ANTHROPIC_API_KEY`, `LASTFM_API_KEY`, `ADMIN_USER_IDS`,
  `GENIUS_ACCESS_TOKEN`, `THEME_LLM_MODEL`, `APPLE_BUNDLE_ID`, `FIREBASE_PROJECT_ID`,
  `FIREBASE_CREDENTIALS_JSON` (Render) / `FIREBASE_CREDENTIALS_FILE` (local), `SMTP_*`,
  `DB_POOL_SIZE` / `DB_MAX_OVERFLOW`, `PHONE_HASH_KEY`, `MALLOC_ARENA_MAX` (Render),
  `GITHUB_DISPATCH_TOKEN` (the Mac's `.env` only).
- Web: `VITE_API_URL`, `VITE_GOOGLE_CLIENT_ID`, `VITE_IOS_APP_URL`, `VITE_FIREBASE_API_KEY` /
  `_AUTH_DOMAIN` / `_PROJECT_ID` / `_APP_ID`.
- Mobile: `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID`, `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`.
  `EXPO_PUBLIC_*` values are inlined into the shipped bundle: never secrets.

## Hard rules

- **Auth is the invariant.** Identity comes from `current_user`, never a client-supplied `user_id`.
  Reading another user goes through `viewable_user_id` / `authorize_view` (any signed-in user;
  profiles are public). Friends-only reads go through `authorize_friend` (an accepted friendship).
  A thread is readable only through `thread_access` (you rated the record). Another user is only
  ever returned as `public_user`; never return a `PressUser` row. New endpoints get their guard when
  they are written. Detail: `backend/deps.py`, `backend/CLAUDE.md`.
- **Every grouping across users goes through `backend/trackkeys.py`.** Use `album_key` when it must
  be byte-stable (stored unique key on `albumfactors` / `albumprediction`) and `subject_key_album`
  when copies must collapse into one record. A song is its `track_id`: never a title match, never
  `GROUP BY title`. Tracks are created only through `backend/tracklink.py` (`recording_key`).
  Never inline `(name.lower(), artist.lower())`.
- **A record's artists come from the catalog, never the user, and never from splitting a string**
  (`backend/credits.py`). Group per artist with `album_artists` / `song_artists`, not `Album.artist`.
- **`Album` is a per-user copy, not a record.** Anything global pools copies by `subject_key`.
- **Migrations:** a new column is a SQLModel field in `backend/models.py` **and** an idempotent
  `ALTER TABLE … ADD COLUMN` string in `init_db()` (`backend/database.py`). There is no Alembic.
- **A table that gains a user foreign key is added to `delete_own_account`** (`backend/routers/users.py`).
- **Changing a rule that is duplicated across platforms means changing every copy.** Each family
  file names the pairs it owns ("change both"). The cross-cutting ones: `EP_MAX_TRACKS` (≤6, in
  `backend/scoring.py`) / `isEP` in both rating screens; `SINGLE_MAX_TRACKS` (≤2) in `shared/src/types.ts`
  and `is_single_release`; `MIN_RATED_ALBUMS` (10, `backend/scoring.py`) restated in
  `shared/src/types.ts` and both tutorials; `USERNAME_RE` / `cleanUsername` and `backend/usernames.py`;
  the share card's geometry in both `ShareCard.tsx` files (mobile values are web pixels through `u()`).
- **Domain-shaped code goes in `shared/`; platform-shaped code stays in the app** (storage, routing).
  Never bypass `apiFetch`, and don't leak snake_case into UI code.
- **A final album score is always shown to two decimals** (`8.20`), rated, predicted or projected, on
  both platforms. Song scores and factor values show one decimal.
- **`anthropic` is pinned to 0.44.0** in both requirement files: 1.x removed `temperature`, which the
  theme analysis and genre tagger pass. Moving to 1.x is a decision about reproducibility, not a bump.
- **Expo modules:** a module's version must match the app's `expo-modules-core`, not just the SDK, or
  the app crashes at launch. Detail: `mobile/CLAUDE.md`.
- **Fonts:** only SIL OFL fonts ship. Demo/personal-use fonts (Cardinel, Urban Shadow) never ship;
  `.gitignore` names them.
- **One-off backfills and migration scripts are deleted once applied.** The commit and the family
  record what they did; only scripts that run again (ingest, nightly, ops) stay.
- **Comments explain why, not what.** Module docstrings carry design rationale; match that register,
  and update the prose when you change a tuned constant or decision.
- **Commit messages are declarative sentences** describing the behaviour change, not the diff
  ("Pool an album's copies on the record, not the spelling"). No Co-Authored-By lines.
- **Cite code as `file` + function name**, not line numbers (they drift); grep finds the function.

## Verify

The pytest suite (backend only; no database) plus typecheck + lint + running it:

```bash
PYTEST_DISABLE_PLUGIN_AUTOLOAD=1 python3.13 -m pytest tests -q -p no:warnings
python -c "import backend.main"
cd frontend && npm run typecheck && npx eslint .
cd mobile && npm run typecheck && npx eslint .
```

Lint baselines: web **14 problems (10 errors, 4 warnings)**; mobile **104 problems (99 errors, 5 warnings)** (mostly `react-hooks/refs` on
`useRef(...).current`: hold an `Animated.Value` in `useState(() => …)` instead). If your change
doesn't add to those counts, you haven't regressed them. New taste-overlap code gets a test.

CI (`.github/workflows/ci.yml`) runs all of these on every pull request and push to `main`, with no
secrets and no database. Each lint step fails only when its count rises above the baseline; when you
lower a count, lower it in both the workflow and here.

## Where the next feature goes

| Change | Start here |
|---|---|
| A new endpoint | a router in `backend/routers/`, then `shared/src/api.ts`, then **both** clients |
| A new column | a field in `models.py` **and** an `ALTER TABLE` string in `init_db()` |
| A new scoring input | `backend/scoring.py` only: `global_rating.py` and the workers compose through it |
| A new ML stage | `worker/nightly_predict.run_user`; build anything userbase-wide in `main()` |
| A new theme axis | append to `THEME_AXES`, re-analyse every album, refit every model |
| A new push kind | a `notify_<kind>` column, a `NOTIFY_KINDS` entry, a Settings row |
| Closing a web/mobile gap | usually `frontend/src/` only (`frontend/CLAUDE.md` lists them) |

## The family

| File | Source of truth for | Loads when you touch |
|---|---|---|
| `backend/CLAUDE.md` | models, auth, migrations, scoring, recording identity, carryover, credits, genres, routers, caching, performance notes, open backend questions | `backend/**` |
| `worker/CLAUDE.md` | predictions pipeline, new releases, cover/tracklist fills, the Claude integration, external data, deep stats | `worker/**` |
| `frontend/CLAUDE.md` | web dark mode, motion, type, album kit, layout, public pages, web parity gaps | `frontend/**` |
| `mobile/CLAUDE.md` | mobile dark mode, Expo/native constraints, Pressd Display, prefs, side menu, What's new | `mobile/**` |
| `shared/CLAUDE.md` | the API client, shared rules and constants | `shared/**` |
| `.claude/rules/bins.md` | curated and user bins, blurbs, bin records in predictions | bin files, both sides |
| `.claude/rules/taste-overlap.md` | nightly + live overlap, people sheet, health contract | overlap files, both sides |
| `.claude/rules/upcoming-and-tracklists.md` | upcoming releases, tracklist merge and settle, unreleased records | upcoming/tracklist files |
| `.claude/rules/threads-reviews-likes.md` | threads, locked preview, likes, reviews in the feed | thread/feed files |
| `.claude/rules/search.md` | `/search/all`, both search screens, the album-search ranker | search files |
| `.claude/rules/profiles-social.md` | profiles, shelf, banners, phone, contacts, blocking, settings, usernames, first run, push | profile/social files |
| `.claude/rules/artist-and-stats.md` | the artist page's scopes, common ratings, stats and tag boards | artist/stats files |
| `.claude/rules/design-cross-platform.md` | score colours, spinner, covers, PredictedScore, For You order, Heated verdicts, share card | the shared UI files |
| `.claude/rules/audio-ingest.md` | the Mac's nightly ingest, launchd schedule, download queue | `worker/audio_*`, `ops/**` |

**Keep the family current; it is part of the change, not a follow-up.** Whenever a change touches
something a family file describes (an endpoint, module, table, column, constant, scoring rule,
dependency, env var, command, data source, deploy target, known issue), update that file in the same
commit. Deleting code means deleting its lines here. Write the code as it is now; leave history to git.
Put a fact in the one file that loads with the code it describes; if both sides of a pair need it,
put it in a rule whose `paths` cover both. Keep each on-demand file under 35,000 characters.
