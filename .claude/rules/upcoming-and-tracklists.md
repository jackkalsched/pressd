---
paths:
  - "backend/upcoming_releases.py"
  - "backend/tracklist_fill.py"
  - "backend/tracklist_settle.py"
  - "worker/refresh_upcoming_releases.py"
  - "worker/fill_tracklists.py"
  - ".github/workflows/upcoming-releases.yml"
  - ".github/workflows/fill-covers.yml"
  - "tests/test_upcoming_releases.py"
  - "tests/test_tracklist_fill.py"
  - "frontend/src/pages/Upcoming.tsx"
  - "frontend/src/lib/upcoming.ts"
  - "frontend/src/lib/useTracklistFill.ts"
  - "frontend/src/pages/AlbumDetail.tsx"
  - "frontend/src/pages/CommunityAlbum.tsx"
  - "frontend/src/pages/RatingScreen.tsx"
  - "mobile/app/upcoming.tsx"
  - "mobile/lib/useTracklistFill.ts"
  - "mobile/app/album/*.tsx"
  - "mobile/app/rate/*.tsx"
---

# Upcoming releases, tracklists and unreleased records

Source of truth for the upcoming-releases list and pages, how a copy's tracklist is filled and
settled, and what an unreleased record allows. Loads when you touch these files on any side. Every
family file is listed in the root `CLAUDE.md`'s index.

## Building the list (`backend/upcoming_releases.py build()`)

Daily, `.github/workflows/upcoming-releases.yml` (04:40 UTC) → `worker/refresh_upcoming_releases.py`:
1. ListenBrainz fresh releases, `future=true`, in `LB_WINDOW` (90-day) windows out to `HORIZON_DAYS`
   (180): albums, EPs and singles dated after today, one row per release group (live / compilation /…
   kept as `secondary`).
2. Wikipedia "List of {year} albums" pages (this year's and next year's halves), parsed from
   wikitext: a match marks a row `notable`; the rest join as albums.
3. Every artist's Last.fm listeners (`LASTFM_PER_SECOND` 4.5), for the order within a day and the
   second way to be notable.
4. Notable rows: Deezer search (`DEEZER_PER_SECOND` 6, retried when refused) for an importable id,
   tracks and cover; iTunes search (`ITUNES_PER_SECOND` 0.3) for what Deezer lacks.

Rows are ordered date → notable → listeners and stored in `cachedfeed` `upcoming_releases`
(`FEED_KEY`). The run fails (exit 1, `workerrun` `error`) when ListenBrainz gives fewer than
`MIN_LISTENBRAINZ` (100) or Wikipedia fewer than `MIN_WIKIPEDIA` (30).

**Notable** (the pages show only these; Jack's decision): Wikipedia's list (an artist with an article
of their own and a cited announcement) **or** an album or EP (not live / compilation / soundtrack /
remix / demo) by an artist with `NOTABLE_LISTENERS` (500,000) or more Last.fm listeners;
`notable_by` says which rule. No genre, by decision (Wikipedia's genre column is mostly blank).

Sources were chosen by research: ListenBrainz (strong on indie, metal and international) plus
Wikipedia (the notability filter, fills mainstream gaps). Ruled out: Genius's calendar and AOTY / RYM
/ AllMusic (Cloudflare), Spotify (no upcoming data, closed to small apps), Reddit (login wall).
Bandcamp's undocumented discover endpoint is left out for now.

`GET /discover/upcoming?days=&types=&notable=&include_secondary=&limit=` (`discover.upcoming`) reads
the row (30-minute memory copy), drops what's out since, filters, and flags `artist_in_library` (the
caller's albums' credited artists, by `artist_key`).

## The pages

Both ask for notable albums and EPs out to 180 days under `['upcoming', userId]`, and draw a month at
a time as a wall calendar: a release day is a tile of its biggest record's cover (by the artist's
Last.fm listeners) with the date in a corner and "+N" for the rest; other days are grey numbers;
arrows step between months that have releases. Under it, "N releases scheduled", then each release
day's records biggest first: cover, title, artist, "in N days". A tile scrolls to its day.

- **iPhone** (`mobile/app/upcoming.tsx`): reached from For You's NEW & POPULAR heading ("📅 Upcoming →",
  `SectionHead`'s `action`) and the side menu; pushed over the tabs. A record opens `album/[id]` by
  name and artist, with `deezer` when the row has one and `release` / `cover` from the list.
- **Web** (`frontend/src/pages/Upcoming.tsx`, `/upcoming`): reached from the sidebar's **Upcoming**
  (`CalendarDays`, after Bins; also in the bottom bar) and "Upcoming →" on For You's New & Popular. The
  calendar runs the full width (Jack's decision): a 7-column grid whose day boxes are square on a
  phone, 4:3 at `sm` and 16:9 at `xl` (`CELL`), so six weeks fit one screen; the cover fills the box
  (cropped), date top-left in white, "+N" bottom-right. The list sits below, two / three / four across
  at `sm` / `lg` / `2xl`. A tile scrolls its day into view in `<main>`. A record links to
  `CommunityAlbum` by name: `/album/community?name=&artist=&deezer=&release=&cover=`
  (`upcomingAlbumPath` in `lib/upcoming.ts`, beside `localDay` / `untilText` / `outLine`, which restate
  mobile's wording: **change both**).

## An unreleased record (`isUnreleased`, `shared/src/types.ts`)

- The record's page (iPhone's community view, web's `CommunityAlbum`) is filled from the catalog when
  it can be (cover, year, a tracklist if Deezer already lists one) and from the list's cover and date
  when not. While unreleased it reads "Out {Weekday, Month D} · in N days" under the artist, has no
  Rate now and no Recommend, and its one button is **Add to Library** (then *In Library*), which
  imports a To Listen copy with `release_date`, the cover and the list's own name and artist (so the
  page finds it again), carrying **whatever tracklist the catalog lists now** (often only the lead
  singles; none → a songless copy). TRACKS is hidden when there are none. An import with no songs
  queues no prediction. A copy with no songs isn't a single, so it shows in the library.
- `_community_payload` sends `release_date` (the latest any copy carries), so a community page opened
  by a copy's id drops Rate now while it's ahead too.
- **Rating waits for release whatever songs a copy has.** Your copy's page has no Rate now / Continue
  / Rate it yourself (and no TRACKS heading without songs) while `isUnreleased(releaseDate)` or it has
  no songs; the rating screen says "Not out yet" (or "No tracklist yet" for a released copy with no
  songs) with Go back, seeding no drafts until the tracklist has settled.

## Tracklists: merge, then settle (`backend/tracklist_fill.py`, `backend/tracklist_settle.py`)

**Rule (Jack's decision): before release a copy may be topped up any number of times; on or after
release day it gets exactly one pull, and is never adjusted again.** A catalog's later correction never
reaches a copy; re-importing is the only way, at the cost of the ratings.

- **Merge** (`plan_merge`, `merge_copy`): songs are only added, matched to what the copy holds by
  recording identity (`recording_key` on the album's own artists, `tracklink`'s two-songs-one-copy
  rule, or `track_id` from another copy; never a bare title), numbered in the list's order with
  anything the list lacks kept after it; never deleted or re-scored. A copy the list adds nothing to
  isn't touched. New songs link through `tracklink.link_album`, so a lead single already rated lands
  on its `Track` and carryover pre-fills it.
- **Settled** = `Album.tracklist_settled_at`: stamped by the pull (`settle`), whatever it added, once
  the copy has songs; and by `tracklist_settle.py`, a session hook (`_settle_on_songs`) that stamps
  any copy given songs while its record is out (an import, a clone, a bin's add, a recommendation),
  so a copy made from a released record is settled from birth. The merge opts out of the hook
  (`MERGING`) and stamps once its pull is done. Songless copies and copies whose release is ahead
  stay unsettled. Rated and settled copies are left alone.
- **Sources** (`donor_for`, `takes_catalog`): first a longer copy of the record of the **same
  edition** (`same_edition`: `_clean` of the names equal, keeping "(Deluxe)" and "(Taylor's Version)"
  apart where `subject_key` folds them, and every linked song of the short copy on it; most-shared
  tracklist wins; a songless copy may take the standard edition); for a released copy only a
  **settled** donor, whose list is a finished pull, so taking it is the pull. Then the catalog
  (`resolve_catalog`: Deezer, then iTunes, `same_album`, own edition first, never a single for a
  non-single).
- **Adding someone's copy** (`POST /albums/{id}/copy`, `copy_album`) clones `donor_for`'s pick
  (the fullest settled copy of the same edition) when there is one, not the copy tapped, so a list
  pulled before the catalog finished (NITROUS gained NEW LIFE after release) doesn't spread.
- **`POST /albums/{id}/tracklist`** (`albums.fill_tracklist`, owner only) writes the caller's own copy
  and nothing else; a settled or rated copy comes back untouched. It tries another copy's songs, then
  the body (a release the client resolved, with `album_name`), then, if the record is out, the stamp;
  a prediction is queued for a To Listen copy that changed. Returns the copy, `tracklist_settled` and
  `tracks_added`. `GET /albums/{id}` sends `tracklist_settled`; other album rows carry
  `tracklist_settled_at` (shared `Album.tracklistSettled`, null from an older server).
- **Clients** (`useTracklistFill`, web's a line-for-line copy of mobile's): when the owner opens an
  unrated, unsettled copy (album page or rating screen), resolve the catalog by name first
  (`resolveReleaseByName`), then one request carrying it; once per copy per session / page load;
  refetch the album only when its songs or settled state changed. **A released copy with songs whose
  lookup failed isn't sent**, so a dropped connection can't spend its one pull.
- **Daily** `worker/fill_tracklists.py` (`fill-covers.yml`, before the cover fill) does the same for
  every unsettled, unrated copy (songless, not out yet, or out but not yet pulled), each record looked
  up once, no connection held across the calls. A clean catalog miss still settles a released copy
  with songs; an errored lookup settles nothing and is retried next night. `workerrun` job
  `fill_tracklists`, exit 0 with `network_failures` counted.
