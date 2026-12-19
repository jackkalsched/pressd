# frontend/CLAUDE.md

Source of truth for the web app's own conventions: dark mode, motion, type, the album-page kit,
layout and sidebar, public pages, and what web still lacks next to mobile. Loads when you touch
`frontend/`. Features shared with iPhone (bins, taste overlap, profiles, search, threads, upcoming,
artist page, design rules) are in `.claude/rules/`; the API client and shared rules in
`shared/CLAUDE.md`.
Every family file and what loads it is listed in the root `CLAUDE.md`'s index ("The family"), which
is always loaded.

Run: `cd frontend && npm run dev` (:5173), `npm run typecheck` (`tsc -b`), `npx eslint .`.
Web ports of mobile screens use the full desktop width (For You's pattern), not a phone column.

## Layout and navigation (`components/Layout.tsx`)

- The sidebar (`nav`), also drawn by the small-screen bottom bar: For You, Library, **Your Rankings**
  (`/ratings`; the page's heading stays Rankings since it also shows a friend's library), Stats,
  Social, Charts, then under a hairline Bins and Upcoming. Same icons as iPhone for pages both have
  (`ListMusic`, `CircleUser`, `Users`, `BarChart3`, `Package`, `CalendarDays`; Stats is `ChartPie`).
  The order follows iPhone's side menu (`mobile/CLAUDE.md`): change both.
- At the sidebar's foot, under a hairline and above your own name, **Settings** (lucide `Settings`): a
  button, not a route, opening `SettingsDialog` in `settings` mode as the profile's gear does. The
  bottom bar has no room for it; there the profile's gear is the way.
- Clicking the sidebar or bottom-bar link of the page you're on scrolls `<main>` to the top
  (`Layout`'s `onNav`).
- `page-enter` on route change is keyed in `Layout`. `Layout` remounts between route trees, so
  per-page-load state that must survive it lives at module level.
- `AppGate` (`App.tsx`) sends new accounts to `/username`, then `/tutorial` (see
  `.claude/rules/profiles-social.md`). Every web sign-in site passes `tutorialSeen` and
  `usernameChosen` through to `UserContext`.

## Dark mode

- Every colour class reads a variable named for its light value: `text-(--c-1c1917)`, never
  `text-[#1c1917]`; every JS colour string is `'var(--c-…)'`. `index.css` defines each twice: the
  light value as written, and under `:root.dark` a dark one computed by role (neutrals inverted
  keeping their warmth, pale tints sunk, deep brand colours lifted), with page, cards, ink and green
  matching mobile's values. **A new colour adds its pair there.**
- Solid green fills use `--c-green-fill` (darker and softer in dark than green text).
- Score colours come from `types.ts`'s `songScoreColor` (hsl over `--score-s` / `--score-l`); score
  cells lose their pale fill in dark (`--score-tint-a`).
- `lib/appearance.ts` holds System / Light / Dark per browser (Settings → Appearance); `index.html`
  sets the class before first paint.
- Kept literal on purpose: the share cards (their own light/dark looks, `shared/src/shareTone.ts`), the Google logo, dimmed backdrops, the black Google
  buttons. The landing and public pages follow dark mode too.

## Type (`index.css`)

- Body text **Onest** (`--font-body`, Google Fonts).
- Titles (page and album titles, names, the artist line under an album title, dialog headings) in
  **Pressd Display**, iPhone's own title face (`mobile/CLAUDE.md`): the same files as woff2,
  `public/fonts/PressdDisplay-{Bold,ExtraBold}.woff2` (700, and 800 for `font-black`), untracked.
  `.font-title` / `--font-title` gives the face at the element's own size; a font change goes to both
  apps' files.
- **Page titles use the `title-*` classes** (`index.css`, components layer), each restating one
  iPhone style in points as pixels: `title-tab` (For You, Charts, Social, Library, Rankings: 40, 800,
  +0.5px), `title-screen` (Bins, Upcoming: 28/34, 700), `title-tag` (genre board: 34, 800, +0.5px),
  `title-bin` (32/38, 800), `title-album` (26, 700), `title-name` (a profile: 25/31, 800, +0.2px),
  `title-artist` (700, sized by `artistNameSize`, iPhone's `nameSize` steps), `title-sheet`
  (Settings: 22, 700). Album and profile names step up at `md` (34; 40/48), beside a desktop-sized
  cover or avatar. A change to an iPhone title style changes its class (change both); a new page
  title takes a class, not size utilities.
- **Scores** in **Bricolage Grotesque 800** (`--font-figures`, a subset to digits and number
  punctuation, `public/fonts/BricolageGrotesque-800-figures.woff2`), loaded by `unicode-range` ahead of
  Playfair in `.font-display`: a score's figures are Bricolage while words in that class stay
  **Playfair** (quotes, reviews, notes, and an album named in italic inside a title,
  `.font-title i`). **Every score goes through `.font-display`** to get the figures face.
- Small spaced-caps section labels in **Paperlogy** (`.font-label`, three weights subset to Western
  characters). Clash Display for the wordmark only; Unbounded Bold for the shelf heading only.
- All are SIL OFL, licences beside them in `public/fonts/`. Demo/personal-use fonts (Cardinel, Urban
  Shadow) never ship; `.gitignore` names them.

## Motion (`index.css`, "Interaction feedback")

One vocabulary: every button presses in; `page-enter` on route change; `fade-in` + `pop-in` for
dialogs; `menu-in` for dropdowns; `rise-in` / `grow-x` staggered by a `--i` custom property; `pop`
for a state switched on; `flash` for something the user just made. Use these rather than new
keyframes; all stop under `prefers-reduced-motion`.

- **Hover feedback stays small.** `COVER_LIFT` is a 4% lift and a 1° lean on an ease-out; keep new
  hover scales in that range. The one exception, by request, is the shelf (`.shelf-record`): a hovered
  record lifts 22px out of the row on an overshooting curve, straightening as it rises.
- A horizontal scroller clips vertically, so a rail of `COVER_LIFT` covers needs room inside it
  (`HeatedDiscussions` pads `py-5` and gives it back with `-my-5`).
- `lib/useSlideRows.ts` is the FLIP slide shared by Sort by and drag-to-reorder.

## The album pages' kit (`components/albumView.tsx`)

`CoverWash`, `RevealRow`, `BangSkip`, `StatFigure`, `CompareScores`, `PILL`, `PILL_ACTIVE`,
`SECTION_LABEL`, used by `AlbumDetail` (your or someone's rating, you vs them;
`components/albumCompare.tsx` for `?view=compare`) and `CommunityAlbum` (Pressd average, Compare).
Same layout on all three: sticky cover column, unboxed numbers, the three views as pills top-right.
**A change to one view's look goes through the kit.** Under the title, Average rating previews the
room's top three posts (`ThreadPreview`, see `.claude/rules/threads-reviews-likes.md`), and someone
else's rating shows their review there; with either in it the column isn't pinned, since it can
outrun the window.

- `CommunityAlbum` at `/album/:id/community` (from any copy's id) and
  `/album/community?name=&artist=&deezer=` (by name, for a record not in Pressd yet), over
  `fetchCommunityAlbum` / `fetchCommunityAlbumByName` / `copyAlbumToLibrary`: PRESSD AVG
  (`avg_score`), averaged factors, pooled per-track scores, Rate now / Add to Library, and Compare
  using the `others_*` fields so you aren't counted on both sides. Charts, Trending, recommended
  suggestions, new-release titles and To Listen open it; a rated album you own offers *Compare with
  Pressd* when someone else has rated it.
- Social's fourth tab, Compare, draws `fetchCompare` (`/social/compare`) as `components/CompareCard.tsx`
  (mobile's card: every rater on one 5–10 line, then each score and review; the title opens your copy).
- On someone's copy of a record you don't own, both apps offer Rate it yourself and Add to Library
  (decided from `viewer_copy`).
- `RatingScreen` is mobile's flow (one track at a time with `canJumpTo`, the album factors on one
  screen or a finish step for EPs, the review, autosave, `TopSongTiebreak`, the share card), with
  iPhone's controls in `components/SongScorer.tsx`: the clip (`ListenButton`, an `Audio` element;
  `lib/clips.ts` stops it on the check or Skip), Spotify / Apple Music links, a ghosted 0.0, the
  dragged `ScoreRamp`, Skip and the check (`CheckButton`, its burst in `index.css`'s `check-*`), and
  the factor rows' pulsing stroke (`factor-pulse`). Scores are typed on the page's keyboard
  (`typeKey`; Return moves on) and, below `lg`, the `Keypad`. The track count is the position, with
  "Up next" under it. The desktop difference is a rail holding the tracklist, unboxed, with the running
  average and "on pace for your top / bottom N%" as a tally under it, level with Skip (never on the
  stage, Jack's decision). Delete album is the trash icon beside Save, behind a confirm. While a rating settles it shows the large spinner over
  `useRecalibrationMessage`; neither platform shows that wait for a single (`isSong`). The review's
  Submit / Update is the check too (`CheckButton` with a label), in the projected final's colour.
  **Gap:** iPhone replaces that wait on a first pass with the rating reveal (`mobile/CLAUDE.md`,
  `GET /discover/reveal/{id}`); web has no reveal yet. iPhone also asks about a tied favourite before
  saving and skips the album refetch after; web still asks after the save (a second `PATCH`) and refetches.
- `lib/trackHighlight.ts`: `AlbumDetail` (your copy, only when rated) and `CommunityAlbum` read
  `?track=`; the row with that `data-track-id` scrolls to the middle and plays `flash` once.

## Other web conventions

- **Scores stand bare:** `ScorePill` (`components/covers.tsx`: Charts, genre boards, For You's review
  cards) is the number in its score colour with no tinted cell.
- Web For You's review cards say what was reviewed by its song count: "reviewed a song", "an EP" or
  "an album" (`releaseNoun`, from `/social/top-reviews`'s `track_count`).
- Avatars: web base64s the image into `updateUser` (`SettingsDialog`); mobile posts bytes via
  `uploadAvatar`. Two storage shapes for one field: reconcile before adding a third caller.
- Page views go to Vercel Web Analytics (`<Analytics />` from `@vercel/analytics/react`, mounted once
  in `main.tsx`): visits and routes only, no events or user ids; recording needs Web Analytics
  enabled on the Vercel project.
- `components/CommentThread.tsx` is review comments on one copy (friend-scoped), not a discussion
  thread, despite sharing a name with mobile's `CommentThread`.

## Public pages

The public pages promote the iPhone app as a feature, not a footnote: they inform web visitors
rather than steer them off the web. The landing page opens with a "Now on the App Store!" pill over
the headline, sets an App Store badge (`StoreBadge`, drawn in CSS) level with the Google sign-in,
links it from the nav, and has a full-width band (`#iphone`) where screens from the app
(`public/app/`, simulator screenshots at 720px wide) sit in a sideways carousel that wraps around
(three copies, recentred when scrolling settles), stepped by arrows on desktop and swiped on a phone,
with the badge and, on desktop only, a QR code (`public/app/qr-code.png`, Apple's `apple.co` short
link, so App Store Connect counts scans). The link is one constant, `IOS_APP_URL` in
`lib/iosApp.ts`; `VITE_IOS_APP_URL` overrides it. The legal pages (`/privacy`, `/terms`,
`/guidelines`) share `components/LegalPage.tsx` (`.claude/rules/profiles-social.md`).

## What web still lacks next to iPhone

Closing a gap is UI work in `frontend/src/` only: every mobile-only function already has an endpoint
and a shared-client wrapper.

- **For You:** no `RecommendationBanner`.
- **Account:** no Sign in with Apple (`signInWithApple` / `linkApple`), no `deleteAvatar`.
- **Profile:** mobile unifies library + stats + identity on one page with a score ring; web splits
  Library and Stats into `Library.tsx` and `Stats.tsx` (Library calls only `fetchAlbums`, where
  mobile also calls `fetchSummary`, `fetchArtistStats`, `fetchScatterData`).
- **Compare:** `fetchRankedSongs` is mobile-only.
- **Artist page:** web shows the artist photo (`fetchArtistImage`) only in search's artist rows.
- **Threads:** web's thread doesn't preview a post's first reply under it.

Not gaps: push registration and notification preferences (no web push), What's new (Jack's decision),
contacts matching (no address book on web), `fetchMe` / `fetchProfile` / `fetchUsers` (web reaches the
same state through `UserContext`).

**Dead on web:** `pages/Search.tsx` is routed from nowhere and imported by nothing; it holds the only
web call site of `backfillCovers`. Deleting a finished-but-unmounted page is Jack's decision, so it is
flagged, not removed. (The live search page is `pages/GlobalSearch.tsx`.)
