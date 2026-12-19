---
paths:
  - "shared/src/covers.ts"
  - "shared/src/types.ts"
  - "shared/src/hooks/useRecalibration.ts"
  - "backend/routers/discover.py"
  - "frontend/src/pages/ForYou.tsx"
  - "frontend/src/pages/Charts.tsx"
  - "frontend/src/pages/Library.tsx"
  - "frontend/src/pages/RatingScreen.tsx"
  - "mobile/components/RatingReveal.tsx"
  - "frontend/src/components/VinylSpinner.tsx"
  - "frontend/src/components/PredictedScore.tsx"
  - "frontend/src/components/RateNowButton.tsx"
  - "frontend/src/components/SpotlightCard.tsx"
  - "frontend/src/components/HeatedDiscussions.tsx"
  - "frontend/src/components/AutoCarousel.tsx"
  - "frontend/src/components/TrendingBoard.tsx"
  - "frontend/src/components/PassItOnCell.tsx"
  - "frontend/src/components/RecommendModal.tsx"
  - "frontend/src/components/ShareCard.tsx"
  - "frontend/src/components/ShareFormats.tsx"
  - "frontend/src/lib/shareStats.ts"
  - "frontend/src/components/covers.tsx"
  - "frontend/src/components/CoverImg.tsx"
  - "frontend/src/components/AlbumCard.tsx"
  - "frontend/src/lib/passItOn.ts"
  - "frontend/src/lib/tagLinks.ts"
  - "mobile/app/(tabs)/index.tsx"
  - "mobile/app/(tabs)/charts.tsx"
  - "mobile/app/(tabs)/profile.tsx"
  - "mobile/app/rate/*.tsx"
  - "mobile/components/VinylSpinner.tsx"
  - "mobile/components/PredictedScore.tsx"
  - "mobile/components/SpotlightCard.tsx"
  - "mobile/components/HeatedDiscussions.tsx"
  - "mobile/components/AutoRail.tsx"
  - "mobile/components/PassItOnCell.tsx"
  - "mobile/components/RecommendSheet.tsx"
  - "mobile/components/ShareCard.tsx"
  - "mobile/components/ShareFormats.tsx"
  - "mobile/components/CoverImage.tsx"
  - "mobile/components/GenreLinks.tsx"
  - "mobile/lib/passItOn.ts"
---

# Cross-platform design rules

Source of truth for visual rules both apps share: score and overlap colours, decimals, the spinner,
predicted scores, covers, For You's order and cards, Heated verdicts, drifting rails, tag links and the
share sheet. Loads when you touch these files on either side. Every family file is listed in the root
`CLAUDE.md`'s index. Each platform's own styling system is in `frontend/CLAUDE.md` / `mobile/CLAUDE.md`.
**Where a rule names two files, change both.**

## Numbers and colours

- **A final album score is always two decimals** (`8.20`), rated, predicted or projected; song scores
  and factor values one decimal. The tutorial's demo numbers follow it.
- **Scores are coloured on the fixed 1–10 scale** (`songScoreColor`, red → green), never against the
  owner's own spread: library badges too (web `AlbumCard`, iPhone Profile's and a friend's `AlbumCell`).
  Web uses `songScoreColor` from `shared/src/types.ts`; iPhone `scoreColor` / `useScoreColor`.
- **A taste overlap is coloured on the score scale** via `overlapScore(percent)` (0% → 1 red, 100% →
  10 green), drawn by each platform's score colour so it follows dark mode. Never a fixed green.
- Every score is drawn in the figures face (web `.font-display`, iPhone `fonts.display`).
- **Titles are one face on both:** Pressd Display (iPhone `fonts.display` / `displayBlack` from
  `mobile/assets/fonts/PressdDisplay-*.ttf`; web the same files as woff2 in `frontend/public/fonts`).
  Web's `title-*` classes restate iPhone's page-title styles (`frontend/CLAUDE.md`, Type): a change to
  one platform's title size, weight or tracking changes the other's.

## Waiting: the spinning record (`VinylSpinner`, one per platform)

Drawn from the vinyl-loader design (its numbers live in the code; the drawing is duplicated in the two
files). Each spinner picks one of 1b–1f at random when it appears (the record under a still light, a
tonearm, a pressing plate, grooves filling, the record out of a Pressd sleeve); under reduced motion it
is 1b standing still. **At `SMALL_MAX` (28) or below — a button's or a row's wait, mobile's `'small'`
included — it is no record**: three dots in the surrounding colour (web `currentColor`, `busy-dot` in
`index.css`; mobile the `color` prop, else muted ink), pulsing in turn, still under reduced motion. A
fixed `variant` keeps the record at any size. Each is drawn at the reference disc (120) and scaled into
the `size` square, so footprint never depends on variant. Web's keyframes are `vl-*` in `index.css`;
mobile runs each keyframe list as one `Animated` value (`useCycle`). Sizes: 64 for a whole screen, 44–48
for a list or sheet, 32 for a section, a button's own small size inside one. **Never `Loader2
animate-spin` on web or `ActivityIndicator` on mobile**; mobile's takes `ActivityIndicator`'s props
(`size` small/large/points, `color` ignored) and centres itself the same way. The one exception is
search's skeleton rows (`search.md`).

While a rating settles, both rating screens show it large over `useRecalibrationMessage`
(`shared/src/hooks/useRecalibration.ts`): two status lines, then `RECALIBRATION_NUDGES` (reviews,
friends, recommending, the room, the charts, the shelf) shuffled, cycling every 3.6s, never "Almost
there…", no subtext. Not shown for a single. On iPhone a first pass shows the rating reveal instead
(`mobile/CLAUDE.md`); edits keep this wait. Web has no reveal yet.

## Predicted scores (`PredictedScore`, one per platform)

The number in its caller's own font and size, filled with a gray → green → red → green → gray gradient
drifting on a 6s ease-in-out loop, and a small white four-point sparkle flashing at its top-right every
3.4s. A settled score stays flat-coloured, so the two never read alike. Colours per appearance in the
component (`STOPS`; `scheme` forces one on a fixed background). Pauses off screen, on an unfocused
screen / hidden tab and in the background; stands still with no sparkle under reduced motion. Swapping
it in moves nothing.
- iPhone: a plain Text with the gradient masked over it (`@react-native-masked-view/masked-view` +
  `expo-linear-gradient`, panned by Reanimated on the UI thread; versions pinned, `mobile/CLAUDE.md`).
- Web: an inline-block span inheriting the caller's font, text cut out of the gradient with
  `background-clip: text` three times its width, `background-position` animated (`predicted-drift`,
  `predicted-sparkle`, the `--predicted-0/1/2` pairs under `:root` / `:root.dark`); an
  IntersectionObserver and `visibilitychange` pause it.
- Used on For You's Rate this next (web's featured card `FeaturedNext` and the row's `~7.59` without a
  sparkle at that size), the album page's predicted figure ("predicted" under it; on your own To Listen
  copy with **Rate Now** at the row's right, `RateNowButton` on web, rolling to "Begin Rating" on hover),
  and a bin row's PREDICTED. **A new predicted number goes through it**; a number inside a sentence stays
  text. The library's To Listen cover badge (`~7.26`) stays plain text (Jack's decision).

## Covers (`shared/src/covers.ts`)

`coverUrl(url, displayPx)` asks each host for the size actually drawn (Deezer and Apple render any
size; the Cover Art Archive has 250/500/1200 thumbnails); `coverFallbacks` lists the stable
`coverartarchive.org` addresses to try when an Archive storage machine stops answering. Web draws
covers with `CoverImg` (and `covers.tsx`'s `Cover`), iPhone with `CoverImage`: **a new cover goes
through one of them, never a bare `<img>` / `Image`.** The share card is the exception (it rasterises
the stored full-size image). How missing covers are found: `worker/CLAUDE.md`.

## For You

**Order (both platforms, Jack's decision; change both screens together):** a friend's recommendation
and Pass it on; Pick this back up; **What are pressers talking about** (three reviews from the latest day
anyone reviewed, ranked by engagement — likes + replies on the thread post — then recency,
`/social/top-reviews`); New & Popular; the picks countdown and Rate this next; Trending; Heated
discussions; Bins. Reviews sit high because reading them is what gets people liking, replying and
writing their own.

- **Rate this next** (web): the day's record as a featured card (`FeaturedNext`: SpotlightCard's look
  stood upright, the blurred cover as its colour, the cover tilted, PREDICTED over the figure at the foot
  beside its button), then a row of the rest of the queue and picks, never the featured one twice. A
  friend's recommendation leads it only on the local day it was sent (`recommendedToday`,
  `shared/src/types.ts`), then joins the daily rotation, still marked "Recommended by". On iPhone Rate
  this next is a plain row with no cell behind it.
- **Picks countdown:** "3 more albums until picks unlock" with ten pips, from `MIN_RATED_ALBUMS`.
- **"Pick this back up"** needs per-song state, so it fetches the album itself (`GET /albums/` has no
  songs).
- **Web layout:** the right column (Friends this week, on Pressd green: avatars from the feed, ratings
  with or without a review) is floated at `lg` (`railCards`, drawn again after the feed below `lg`), and
  every section is `flow-root`, so each sits beside the column or full width under it; the reviews go one
  card at a time (each `TopReviewCard` is `flow-root`). Web For You has no greeting or streak card.
- **`SpotlightCard`** (one per platform): Pass it on and Pick this back up. No border and no box button:
  the blurred cover is the card's colour and the whole card is the target. A new single-record card goes
  through it. Web sets the two side by side; iPhone stacks them with a smaller cover and a two-line
  title.
- **Pass it on** (`lib/passItOn.ts` per platform, `PassItOnCell`): counts an "open" (iPhone Keychain:
  launch or return after 30 min; web `localStorage`: a page load, or the tab visible again after 30 min
  hidden). Due when opens ≥ `nextAt` (a random 3–5 after the last showing), not already today; asks
  `/discover/recommend-suggestion?exclude=…` (backend in `backend/CLAUDE.md`), then opens
  `RecommendSheet` / `RecommendModal` with the friend preselected. A null answer still starts a new gap.
- **Rows that drift** (web `components/AutoCarousel.tsx`, iPhone `components/AutoRail.tsx`; New &
  Popular and Heated Discussions): they scroll themselves and loop, with weight: thrown by a drag, swipe
  or trackpad, the row carries on at the hand's speed and settles back to its drift over `SETTLE_MS`
  (2100) rather than stopping. Items are drawn twice (the copy `inert`); it eases to a stop when reached
  for (hover, focus, a finger) and back after; still on an unfocused screen and under reduced motion.
  Web: arrows glide one item at a time; a mouse can drag and throw it (a drag is never a click). iPhone:
  no arrows; it slides by a transform with a horizontal-only `PanResponder`, **never a ScrollView moved
  by `scrollTo`** (iOS keeps every touch from a ScrollView it thinks is scrolling, so no card could be
  tapped); New & Popular fades its edges (`fade`, a `MaskedView` gradient).
- **Heated Discussions shows a verdict, not tags:** *Divided*, *Loved*, *Liked*, *Lukewarm* or *Hated*,
  a coloured badge with no text — crossed swords for *Divided*, otherwise a face by the room's mean
  (laughing ≥ 8, smiling ≥ 7.25, meh ≥ 6.5, angry below). The word is in the tooltip / accessibility
  label; a glow under the cover and a meter of where the room's scores fall complete it. The meter's band
  is strongest at the room's mean and fades to nothing at the spread's edges, its glow softer in dark
  (web `--meter-band` / `--meter-glow`). iPhone has no blur, so its glow is coloured shadows, one per
  colour stop. **The verdict is the server's `mood`** (`discover._mood`, `LOVED_MEAN` 8.0, `LIKED_MEAN`
  7.25, `LUKEWARM_MEAN` 6.5, `CONTROVERSIAL_SPREAD` 1.0), never a client threshold, and *Divided* wins
  whatever the mean. The old `controversial` / `loved` / `hated` flags are still sent for old builds.
  Colours and icons are duplicated in the two `HeatedDiscussions.tsx` files. Rails of `COVER_LIFT`
  covers need vertical room (`frontend/CLAUDE.md`).
- **Trending on Pressd** stays a plain ranked list (`TrendingBoard`): no rank gets special treatment.
  Scores stand bare (`ScorePill`).

## Tag links (Charts)

An album's genre and subgenre tags are links: on a person's copy, to that person's tag board
(`artist-and-stats.md`); on a record's Pressd page, to Charts filtered to the tag, all time — web
`/charts?period=all&genre=…|subgenre=…` (`lib/tagLinks.ts`; Charts remounts on new params), iPhone the
Charts tab with the same params plus `t`, a tap stamp the mounted tab resets its filters on
(`components/GenreLinks.tsx`). Subgenre filtering is searched as you type on both (web a datalist,
iPhone matches under the filter row). The rater bar still applies, so a niche tag's board can be empty.

## The share sheet (`ShareCard.tsx` + `ShareFormats.tsx`, one pair per platform)

Rasterised client-side (`html2canvas` on web, `captureRef` on iPhone) from the album as it is. The
sheet's top names the format between two arrows that step through Story, Top songs and Banner
(wrapping; Story first); that one previews below and is what's shared. A step slides the old card out
and the new one in together over `SLIDE_MS` (440) on an ease-in-out cubic: slow, fast, settling. The
cards ignore the app's appearance (a picture people post); the sheet's own bar and buttons follow it.
Each is laid out on its own grid in web pixels, which iPhone scales through `u()` from the width it's
given: change both.

**Contrast (`shared/src/shareTone.ts`).** Story and Top songs sit on the blurred cover under a wash, in
a light look (cream wash, dark ink, deep scores `hsl(h,65%,30%)`) or a dark one (cover dimmed 0.3,
near-black wash, light ink, scores `hsl(h,55%,62%)`). `GET /util/cover-tone/{album_id}` returns the
cover's average colour in three bands as the story crops it (header 0–30%, middle 30–50%, tracklist
50–100%) and its busyness; `shareTheme` finds, per look, the least wash that brings every band to
luminance ≥0.62 (light) or ≤0.045 (dark), and **Auto** takes the look needing less, so the most cover
shows. A busier cover is blurred harder (60–150). Under both cards a switch offers Auto / Light / Dark
(default Auto). Until the tone arrives, or for a cover the server won't fetch, the fallback lands light.

- **Story** (1080×1920), a centred stack: the cover (264); the title on its own two lines; every
  credited artist · year; the score alone (120). No bang or skip percentages (Jack's decision). Then
  the review (two lines); the owner's score distribution with this record marked; the tracklist with
  bars, best ▲ and worst ▼, whose rows (≤62px) take the height left (`storyRows`; a second title line,
  a review and the factors each cost rows). Past 14 tracks it splits into two columns without bars.
  Track titles keep their "(feat. …)" (Jack's decision). The four factors on an LP sit under the
  tracks at the tracks' size, spread edge to edge; then the rated date, then the mark, clear of the
  username and reply bar a story app lays over the foot.
- **Top songs** (920×940): the same backdrop and look as the story; mark, cover, title, score, the
  three best songs, rated date and the average song.
- **Banner** (1150×290): cover, title, artists, score, in four looks: dark, green (score in white),
  light, or the blurred cover darkened. It has no Auto / Light / Dark switch.

Every title is sized by `fitTitleSize` (`shared/src/types.ts`) for its column (`*_TITLE_W`, the same
on both): the largest size up to the format's own at which no word breaks across lines and the title
fits its line count, ellipsised only past a floor. The blur differs by platform: iPhone uses expo-image's `blurRadius`; web draws the cover into a 10px
canvas (6px for a busy cover) and lets the browser smooth it large, since html2canvas ignores CSS
`filter` (the dark look's dimming is a black layer for the same reason). The distribution
is the copy's owner's library (`useShareStats`). An iPhone image is captured at
the preview's size times the screen scale, so a story comes out near 700px wide.
