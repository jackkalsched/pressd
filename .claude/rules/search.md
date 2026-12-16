---
paths:
  - "backend/routers/search_all.py"
  - "backend/search_rank.py"
  - "tests/test_search_*.py"
  - "shared/src/albumSearch.ts"
  - "shared/src/recentSearches.ts"
  - "shared/src/hooks/useAlbumSearch.ts"
  - "frontend/src/pages/GlobalSearch.tsx"
  - "frontend/src/components/SearchSkeleton.tsx"
  - "frontend/src/components/AddAlbumModal.tsx"
  - "frontend/src/hooks/useAlbumSearch.ts"
  - "frontend/src/lib/trackHighlight.ts"
  - "mobile/app/search.tsx"
  - "mobile/app/add.tsx"
  - "mobile/components/SearchSkeleton.tsx"
  - "mobile/lib/catalogPick.ts"
---

# Search

Source of truth for the one search box (`/search/all`, both search screens) and the client-side
album-search ranker. Loads when you touch these files on any side. Every family file is listed in the
root `CLAUDE.md`'s index. The catalog proxies (`/search/{itunes,deezer,mb}`, `/search/resolve`) are in
`backend/CLAUDE.md`.

## Rules (Jack's design)

- One search across **people, albums, artists, songs and bins**, on both platforms; any of them is two
  taps and a few letters from For You. The old routes (Find friends, the friends list, Add an album)
  stay.
- **Never show private fields of another user**: people rows carry only what `/users/search` rows
  carry (`_with_relationship`: id, name, avatar, where you stand).
- **Never split one record into several rows**: records group on `subject_key`, songs on `track_id`.
- **The slow catalog lookup never holds up Pressd's own results.**
- Not a way round the rating flow or `thread_access`: search opens existing pages under their rules.
- No song page (a song opens its record); no search of lyrics, reviews, threads, genres or tags; no
  search service (Postgres name matching).

## Backend (`routers/search_all.py`, `search_rank.py`)

- `GET /search/all?q=&group=&limit=` → `people`, `albums`, `artists`, `songs`, `bins` (one key with
  `group`; `limit` 4, capped at 25; `q` under two characters answers empty; a bad `group` is 422),
  ranked by `search_rank` (a song's label is the most common spelling).
- A record qualifies when the caller owns a copy or anyone has rated one (the SQL applies it, so a
  stranger's To Listen never leaves the database). **Singles are included**, unlike the library.
- Candidates load in two steps (copies whose own text matches, then every visible copy of those records
  by `subject_key`), because the ranker counts raters from what it's handed; the first step is capped
  (`ALBUM_CAP` / `SONG_CAP` 400, `PEOPLE_CAP` 40).
- A song row carries the `art_url` of the copy it points at, so its cover is the record a tap opens.
  `_community_payload` track rows carry `track_id` (null for a title-keyed bucket).
- **Bins group** (`_bins_group`, `BIN_SEARCH_SQL`): the typed phrase matched case-insensitively in title
  or description with one `ILIKE` (no accent or punctuation folding, no per-word matching: a known
  shortfall against `binCardMatches`' rules). Pressd's bins, published community bins and your own
  (private included), never anyone else's private bin, under `can_view`'s rules. Ranked yours, then
  Pressd's, then popularity. `SearchBin` carries `ownerless`, `coverUrl` and `covers` (the uploaded
  cover first, else the mosaic); a row says "N albums · by {name}".
- `POST /search/known` takes up to 50 `{name, artist}` from a catalog search and says which Pressd
  already has, so the client opens that record instead of offering an import.
- People search and contact matching leave out blocked users either way.

## Both screens

- **Opening:** the bare search icon at the top right of For You's masthead/header (where the date
  was; no circle or fill). iPhone `app/search.tsx` is pushed over the tabs, field focused, **Cancel**
  back. Web `pages/GlobalSearch.tsx` at `/search`, autofocused; **Esc** or Cancel goes back (`/for-you`
  with no history); ↑/↓ move a highlight through visible rows in reading order and Enter opens it;
  People / Albums / Artists / Songs as four columns at `lg` (two at `md`, one below), From the catalogs
  full width under them.
- **Typing:** from two characters, a 200ms debounce, `searchAll`; groups People, Albums, Artists,
  Songs, Bins, then **From the catalogs**: `useAlbumSearch`'s hits minus every one `searchKnown` says
  Pressd has (by name|artist; only unchecked hits are asked; an unchecked hit is held back until the
  check answers, and shown if the check fails). Each group shows four; **See all** re-asks that one
  group (`searchAll(q, group)`) in place; **Show less** puts it back. "Nothing on Pressd matches" and
  the error show only once the current query has answered (`!isPlaceholderData`).
- **Waiting** is the one exception to the spinning record: skeleton rows in the results' own shape,
  pulsing (`SearchSkeleton` / `SkeletonRows`; still under reduced motion), until the first answer and
  while the catalogs are checked; no spinner in a heading or the field.
- **Rows** use Add an album's row type (Plus Jakarta on iPhone, `AddAlbumModal`'s `text-sm
  font-medium` / `text-xs` on web; no Playfair italic; scores in the figures face): albums and songs
  show the cover, artists their photo (`['artist-image', name]`, the artist page's cache), people
  their avatar. An album shows your score, Listening / To Listen, or the PRESSD AVG, two decimals.
- **Taps:** a person `/u/{id}` (iPhone `useOpenProfile`); your copy `/album/{id}`; anyone else's
  record its community view; an artist `/artist/{name}?mode=pressd`; a song through `songTarget`,
  which adds `track` only to a rated copy of yours or the community view (the row scrolls into view
  and flashes / takes a green wash over 1.5s). A catalog row previews the record (web: its community
  page by name); its Rate now / Add to library buttons resolve and import as Add an album does (iPhone
  via `mobile/lib/catalogPick.ts`, `useCatalogPick`; web rate → `/rate/{id}`).
- **Recents** before typing: the last `RECENT_MAX` (8) tapped results under `recentKey(user id)`
  (`shared/src/recentSearches.ts`), in the Keychain on iPhone and `localStorage` on web (read
  synchronously so a tap can't be overwritten by the read), with **Clear**; sign-out deletes them.
- Web's orphan `pages/Search.tsx` is a different, older page (`frontend/CLAUDE.md`).

## The album-search ranker (`shared/src/albumSearch.ts`)

Client-side, multi-source. Each source orders results its own way and those orders aren't comparable
(iTunes ranks *Blonde* as a Netflix soundtrack, Deezer as Frank Ocean's), so everything is rescored
against the query. The Last.fm popularity prior exists for one case: the band "Rumours" beats
Fleetwood Mac on pure text match. `POPULARITY_WEIGHT` is a `const`.

Editions of one record collapse into one row (`albumKey` folds deluxe, expanded, edition…), and the
row is the **fullest edition**, by `total_tracks` (Jack's decision: the deluxe is what raters log, so
searching "folklore" offers *folklore (deluxe version)*). Unknown counts keep the better-scored copy.
The row ranks at the best score any of its editions earned.
