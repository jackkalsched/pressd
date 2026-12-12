---
paths:
  - "backend/routers/stats.py"
  - "backend/common_ratings.py"
  - "tests/test_common_ratings.py"
  - "shared/src/artistMetrics.ts"
  - "frontend/src/pages/ArtistPage.tsx"
  - "frontend/src/pages/Stats.tsx"
  - "frontend/src/pages/TagBoard.tsx"
  - "frontend/src/components/artistCompare.tsx"
  - "frontend/src/components/GenreBreakdown.tsx"
  - "frontend/src/components/histograms.tsx"
  - "mobile/app/artist/**"
  - "mobile/app/splits/**"
  - "mobile/app/genre/**"
  - "mobile/components/SongGapChart.tsx"
  - "mobile/components/ArtistChart.tsx"
  - "mobile/components/SimilarArtistComparisons.tsx"
  - "mobile/components/StatsView.tsx"
  - "mobile/components/ScoreKdeCompare.tsx"
---

# Artist page and stats

Source of truth for the artist page's three scopes, the common-ratings rule, and the stats / tag
boards. Loads when you touch these files on any side. Every family file is listed in the root
`CLAUDE.md`'s index.

## The artist page (web `pages/ArtistPage.tsx`, iPhone `app/artist/[name].tsx`)

Three scopes, as pills and `?mode=` in the URL (no param = *mine*):

- **mine**: exactly your rated copies, one row each.
- **Pressd avg** (`mode=pressd`, `population=global`): every copy pooled, ranked site-wide, with the
  popularity ranks. An album row is **one record rated by anyone**, pooled across copies
  (`stats._artist_album_rows`, keyed on `_clean_album` of the title alone, scored as the plain mean of
  copies, the community page's PRESSD AVG), so a row opens the record's community page, not one owner's
  copy.
- **Compare** (`mode=compare`, `both`): the two song averages side by side (no difference under their
  "vs."), then **Where you split** (the songs you and the userbase hear most differently,
  `_artist_song_gaps` → `song_gaps`; web `SongGapChart` in `components/artistCompare.tsx`, iPhone
  `components/SongGapChart.tsx` with See all opening `app/splits/[name].tsx`, a bare page of bars under a
  back button). Where you split has no heading and no average gap: the hottest take (web `HottestTake`,
  at the right end of the averages' row via `ScoreVersus`'s `aside`) then the songs by gap, highest
  first. Web labels the pair YOU (bold, score-coloured) and PRESSD (grey), as column heads beside YOU
  RATE LOWER / HIGHER. Then both distributions as curves, and `fetchSimilarArtistComparisons`.
  Compare's record list shows each of your records' score beside the record's Pressd average
  (`pressd_score` / `pressd_raters`, added in `artist_detail`'s `both` branch); a record opens its
  Pressd page. Where you split stays (Jack's decision, after a week without it).

**Which scope opens:** from a shared surface (search, a record's Pressd page) on *Pressd avg*; from your
own library, stats or rankings on *mine*.

**Common ratings** (`backend/common_ratings.py`): the *Pressd avg* scope's statistics (league table,
song-score-against-external-factors scatter, ranks, percentiles) count only what the userbase has in
common: a song only if `MIN_COMMON_RATERS` (3) different users scored it (`track_id`), a record's factors
only if 3+ users rated a copy, and an artist on the board only with `MIN_COMMON_SONGS` (15) such songs.
The "most rated" ranks still count every rating; *mine* and *Compare* are untouched. Short of 15 common
songs, *Pressd avg* drops its stats, percentiles, distribution and scatter for one line ("Not enough
Pressd ratings for {artist}'s stats yet") above the records.

An ⓘ beside PERCENTILE RANKINGS (both platforms) opens a notecard of what each metric means, from
`shared/src/artistMetrics.ts`, which **restates `stats._artist_payload`'s formulas: change both**.

Both pages list records newest first and nothing else (no discographies: `fetchAotyAlbums`, `refreshAotyArtist` and the `/aoty` router behind them have no
caller left). The artist photo is Deezer's
(`fetchArtistImage`; web shows it only in search rows). Per-artist numbers credit every credited artist
in full (`credits.album_artists` / `song_artists`).

## Stats and tag boards

- Stats ranks genres and subgenres (web `GenreBreakdown`, by count or by average); each row opens a tag
  board: web `pages/TagBoard.tsx` at `/stats/:kind/:tag?user=&owner=`, iPhone `app/genre/[tag].tsx`,
  over `fetchTagRecords`. Both boards lead with the person's picture and show no average and no "#N of
  M overall" line. A profile's genre and subgenre pills open them (web `FriendProfile`, iPhone
  `ProfileBanner`'s `onTagPress`).
- **Singles (≤ 2 songs) are left out** of the boards and the breakdowns behind them
  (`stats._single_ids`), so a bar's count opens that many records.
- Bang vs skip and most-rated artists are on both platforms. Bang/skip thresholds are
  `BANG_THRESHOLD` / `SKIP_THRESHOLD` in `shared/src/types.ts`.
- On a record's Pressd page, genre and subgenre tags link to Charts filtered to the tag instead
  (`design-cross-platform.md`).
- `GET /stats/score-range` has no caller left; `GET /stats/analysis` is the uncached Claude call (P10 in
  `backend/CLAUDE.md`).
