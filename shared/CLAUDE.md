# shared/CLAUDE.md

Source of truth for `@pressd/shared`: the single API client and the domain rules both clients
import. Loads when you touch `shared/`. TypeScript source consumed by `frontend/` and `mobile/`
directly, with no build step.
Every family file and what loads it is listed in the root `CLAUDE.md`'s index ("The family"), which
is always loaded.

## The API client (`src/api.ts`)

- The only API client. Each app calls `configureApi` with its base URL, token storage and 401
  handler (`mobile/lib/api.ts`, `frontend/src/api`). The wire is snake_case; every function transforms
  to camelCase here, so UI code never sees snake_case.
- Every call goes through `apiFetch`; never a bare `fetch`. Sign-in (`postAuth`) is the one exception:
  it aborts after 20s, and there a 401 means a refused provider token, not a stale session.
- A new endpoint gets its wrapper here, then is used by **both** clients.
- `LIKE_QUERY_KEYS`: every list that shows a like, refreshed after a like or thread up-vote.
- `shelfWith`: moving an album already on the shelf to a new slot.
- **Client degradation (known gap):** `apiFetch` handles **401 only**; everything else is a per-call
  `if (!res.ok) throw`. No timeouts except sign-in, so a hung request hangs the query. React Query is
  `retry: 1` on both platforms (`frontend/src/main.tsx`, `mobile/app/_layout.tsx`), which retries a
  429 once, immediately. Cheapest fix: a `retry` / `retryDelay` function in those two `QueryClient`
  configs that backs off and skips 4xx.

## Shared rules (one copy for both platforms)

- `src/rating.ts`: the first-pass unlock rules (`seedDrafts`, `firstOpenIndex`, `canJumpTo`,
  `nextTrackIndex`), carryover seeding included, and `typeKey` (a key on a score: a digit that can't
  extend it starts a new one). Songs unlock in track order: don't add jump-ahead.
- `src/shareTone.ts`: the story and top-songs share cards' light/dark look from a cover's tone
  (`shareTheme`, from `GET /util/cover-tone/{id}`), their score colours and the story's tracklist grid
  (`storyRows`). Both `ShareFormats.tsx` draw from it.
- `src/mentions.ts`: @-mentions in threads (`splitMentions`, `activeMention`, `insertMention`,
  `replyDraft`); `MENTION_RE` restates `backend/mentions.py` (**change both**;
  `.claude/rules/threads-reviews-likes.md`).
- `src/clips.ts`: a track's 30-second preview from the iTunes Search API, asked by the device (both
  rating screens' listen button).
- `src/types.ts` constants, each restating a backend value (**change both**):
  - `MIN_RATED_ALBUMS` (10) ↔ `backend/scoring.py`; also quoted by both tutorials and both For You
    countdowns ("3 more albums until picks unlock", ten pips).
  - `EP_MAX_TRACKS` (6) ↔ `backend/scoring.py`; `SINGLE_MAX_TRACKS` (2) ↔ `is_single_release`
    (both rating screens derive `isEP` / `isSong` from these).
  - `TOTAL_FACTOR_POINTS` (60) / `MIN_FACTOR_POINTS` (5) ↔ `weights_from_points`.
  - `BANG_THRESHOLD` (8.0) / `SKIP_THRESHOLD` (6.5) ↔ `worker/deep_stats.py`'s `BANG` / `SKIP`.
  - `USERNAME_RE` / `cleanUsername` ↔ `backend/usernames.py`.
  - `APP_STORE_URL` (web's `IOS_APP_URL` defaults to it).
  - `songScoreColor`, `overlapScore`, `isUnreleased`, `recommendedToday`: see
    `.claude/rules/design-cross-platform.md` and `upcoming-and-tracklists.md`.
- `src/covers.ts` (`coverUrl`, `coverFallbacks`): cover sizing, in the design rule.
- `src/binSort.ts`: bins' sort, search, sections and progress cells (`.claude/rules/bins.md`).
- `src/albumSearch.ts`, `src/hooks/useAlbumSearch.ts`, `src/recentSearches.ts`: search
  (`.claude/rules/search.md`).
- `src/artistMetrics.ts`: the artist page's metric notecards (`.claude/rules/artist-and-stats.md`).
- `src/whatsNew.ts`: the What's new slides (`mobile/CLAUDE.md`).
- `src/hooks/useRecalibration.ts`: the rating screens' wait messages (design rule).

Domain-shaped code belongs here; platform-shaped code (localStorage vs SecureStore, routing) stays in
the app.
