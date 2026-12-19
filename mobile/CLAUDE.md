# mobile/CLAUDE.md

Source of truth for the Expo iOS app's own constraints: dark mode, Expo/native rules, fonts,
preferences, navigation helpers, the side menu and What's new. Loads when you touch `mobile/`.
Features shared with web (bins, taste overlap, profiles, search, threads, upcoming, artist page,
design rules) are in `.claude/rules/`; the API client and shared rules in `shared/CLAUDE.md`.
Every family file and what loads it is listed in the root `CLAUDE.md`'s index ("The family"), which
is always loaded.

## Build and native

- Expo SDK 57, RN 0.86, expo-router. `cd mobile && npx expo start`; `npm run typecheck`;
  `npx eslint .`. Never run `npx expo prebuild --clean` casually: it wipes native config
  (`mobile/TESTFLIGHT.md`).
- **An Expo module's version must match the app's `expo-modules-core`, not just the SDK.** Expo ships
  modules precompiled (`EXPO_USE_PRECOMPILED_MODULES`), so a module built against a newer core links
  fine and then **crashes at launch** with `Symbol not found … ExpoModulesCore`. `npx expo install`
  picks a module's newest patch, which may target a newer core than this app's. Add a module at a
  version released no later than the installed core, pin it **exactly** (`~` drifts back:
  `expo-contacts` is pinned to `57.0.0` for this reason), and run the Release build before pushing.
- Never add Firebase in Xcode as a Swift package: React Native Firebase brings it through CocoaPods
  (`$RNFirebaseDisableSPM`), and two copies fail with `redefinition of module 'Firebase'`.
- `expo-audio` is pinned to `57.0.0`, the last release before this app's `expo-modules-core` 57.0.3
  (the listen button's player).
- `react-native-reanimated` 4.5.1, `react-native-worklets` 0.10.2 and
  `@react-native-masked-view/masked-view` 0.3.2 are pinned exactly (already in the native build
  through expo-router; used by `PredictedScore`).
- A native rebuild is needed for Info.plist changes: `mailto` is not in `LSApplicationQueriesSchemes`,
  so `canOpenURL` isn't asked for it (the side menu's Contact support falls back on rejection instead).
- `@react-native-firebase/analytics` ships in the bundle unused; there is no product analytics.
- `EXPO_PUBLIC_*` env vars are inlined into the shipped bundle: never secrets.
- An app in the simulator reaches a local backend at `localhost`; local `.env` points at production
  data (root `CLAUDE.md`).

## Dark mode (`theme/tokens.ts`)

Two palettes: the cream page, and a very dark warm gray (`#171615`) that keeps the cream as its ink.
It follows the phone (including iOS's automatic switch) unless Settings → Preferences → Appearance
holds Light or Dark (`lib/prefs.ts` calls `Appearance.setColorScheme`; `app.json`
`userInterfaceStyle` is `automatic`). Rules that keep it whole:

- **In a stylesheet or `style` prop, use `colors.X`** (`DynamicColorIOS` values iOS resolves itself,
  so a view changes the instant the appearance does), `scoreColor(n)` for a score, `pageAlpha(a)` for
  a veil of the page colour.
- **Anything that draws once — every icon's `color`, SVG `fill`/`stroke`, `LinearGradient` colours —
  takes plain strings from `useColors()` (`tc.X`), `useScoreColor()` (`sc(n)`) or `usePageRgb()`**,
  which re-render on the change. react-native-svg resolves a dynamic colour once, so an icon given
  `colors.X` keeps the old palette until it remounts; the compiler won't catch it.
- **Borders take plain colours too: never `borderColor: colors.X` in a stylesheet.** iOS draws a
  `DynamicColorIOS` border wrongly (dark gray in light mode, on one side or all four), so set it where
  the element is drawn: `[styles.row, { borderColor: tc.border }]`. Fills and text are unaffected.
- **Never write a page colour as a literal** (`'#ffffff'` for a card, a cream `rgba(249,248,246,…)`,
  a pale tint). White text on green or a photo, shadows, and brand/score hues may be literals. The
  green is one value per palette for text and fills (`#2d6a4f` / `#4f9a77`).
- The share cards ignore the app's appearance (a picture people post): the story and top songs take a
  light or dark look from their cover or the sheet's switch (`shared/src/shareTone.ts`,
  `.claude/rules/design-cross-platform.md`); the banner keeps its four literal looks.

## Type (`theme/tokens.ts` `fonts`)

The same set as web, built as files because iOS can't take a score's figures from one font and its
words from another:
- `display` / `displayBlack` are **Pressd Display** (`assets/fonts/PressdDisplay-*.ttf`, 700 / 800):
  Allo instanced sharp at optical size 28 with Bricolage Grotesque 800's digits and number
  punctuation merged in (fontTools; `PressdDisplay-README.txt`), its figure-style features (`tnum`,
  `onum`, `frac`, digit alternates) dropped so no setting brings Allo's digits back. Every score goes
  through `fonts.display` to get the figures face.
- `body*` Onest (static weights); `label` / `labelBold` Paperlogy, on every `sectionLabel` style.
- `displayRegular` (quotes, reviews) and `displayItalic` (an album named in a title) stay Playfair;
  `fonts.displayItalic` is a loaded face because iOS can't slant a custom font.

## Device preferences and haptics

`lib/prefs.ts` (Keychain, loaded before the app is ready): haptics on/off, which shelf Library opens
on, appearance. Every buzz goes through `lib/haptics.ts` (`selection` / `light` / `success`), which
honours the switch: never import `expo-haptics` in a component. `prefs.pushPromptAnswered` records
the notifications ask per device.

## Launch prompts (`app/_layout.tsx`, `lib/onboarding.ts`)

Order: username → tutorial → phone prompt → What's new → notifications ask → people sheet. No launch
prompt or sheet opens over the first run or the rating flow: each holds on `HELD_ON` screens.
Each is described in its rule (`profiles-social.md`, `taste-overlap.md`); What's new is below.

## The rating screen's song step (`app/rate/[id].tsx`, `components/SongScorer.tsx`)

Settled in a sandbox with Jack. The count beside the progress bar is the track on screen (its
position, not how many songs have scores, which carried ones would run ahead of). Under it, "Up next · {title}" (the next track to rate,
past carried ones; "the album" on the last). Each track is its title (no track number: its line is
kept blank so nothing moves; over `LONG_TITLE` 17 characters the title drops 32 → 24pt, two lines
at most) and runtime, a listen button (the track's 30-second preview: `shared/src/clips.ts` asks the
iTunes Search API from the phone on the first press, matched by `normalizeTrackTitle` then artist
then album; played by `expo-audio`, even with the ringer off; play / pause, a moving equaliser and
the time left; greyed when there's no clip; stops on the check or Skip (`stopClips`) and when the
track leaves), Spotify / Apple Music
links (outlined 26pt marks with 44pt tap areas; a search by title and artist, universal links), and
the score typed on an in-app keypad (`Keypad`, 60pt keys whose outer bottom corners follow the
screen, lifted clear of the home indicator; the system keyboard never shows; a hardware keyboard
types through the hidden `KeyCatcher`, Return moves on; a digit that can't extend the score, one
that already has its decimal or would pass 10, starts a new one, so 5.6 then 4 reads 4: `typeKey`, shared). An empty score is a ghosted `0.0`, centred
above the slider (`ScoreRamp`): a slim track uncovering the red-to-green scale up to a knob ringed
in the score's colour, ticks at each whole number and 0, 2 … 10 beneath; dragged or tapped it sets
the score in tenths with a tick per step. **The screen has no edge swipe back** (`_layout.tsx`
`gestureEnabled: false`), so a drag can't leave the rating; the back arrow does. Below: the track
list, back one, then Skip and the **check** splitting the rest of the row. The check is the only
way forward (no swipe, no Next button; Jack's decision): a rounded square like the keys, in the
score's colour; pressed it squashes, sends sound waves from its ends, a ring and sparks, buzzes
`success`, and 0.42s later the next track slides in from the right (`makeSlider`; back slides the
other way) with a motion-blur trail of fading copies (`SlidingTrack`; no blur library). Skip moves
straight on, no mark. No running average on the screen (Jack's decision): it's a line at the top of
the track sheet, beside every track's score and Delete album. The cloud icon is Save draft and
exit; autosave runs regardless. Reduce Motion drops the slide, burst and pops.

**The album step** (an album, not an EP; Jack's design): all four factors on one screen in place of
the progress bar, the header reading "artist · year". Each is a row (`FactorRow`) of its name and
line, its value in the score's colour (a faint 0.0 when empty) and its own slider without ticks or
numbers (`ScoreRamp` `marks={false}`, for room). The keypad types into the current row, marked by a
stroke round its value that fades in and out (`Pulse`; steady under Reduce Motion); tapping a row or
dragging its slider selects it, Return moves down. Below: back (to the last track) and the check,
lit once all four are set in the projected final's colour, which goes straight to the review (no
summary page). The review shows the projected final in its meta line and holds Submit until every
track is scored or skipped. Small text over the cover takes `HALO`, a glow of the page colour. An
EP's finish screen and the review keep the system keyboard.

## The rating reveal (`components/RatingReveal.tsx`, `components/CoverFlight.tsx`, `lib/coverFlight.ts`)

A first pass of anything but a single ends here instead of the recalibrating wait (edits and singles
keep the wait and the share card; Jack keeps the share card out of this flow). It opens as the rating
is submitted, over a near-opaque wall of your rated covers (`pageAlpha(0.88)` veil, Library's
three-across grid). The score counts up (`COUNT_MS` 1400) and lands with a buzz, then one beat at a
time (`BEAT_MS` 750): rank in your library, friends who rated it ("No one you know has rated it
yet. Recommend it to a friend!" at none, followed straight away by the suggestions as **Pass it
on**), the people sheet's people when the sheet owed is for this record (overlap, best and worst
song, Add; logs `shown`, so the sheet never opens after), then otherwise the suggestions as **We
think these friends would like it…**. Suggestions are the endpoint's queue, highest predicted first;
three show (`SUGGEST_SHOWN`). Each has the recommendation-orange star (`REC`, RecommendSheet's): it
opens a note box (`RECOMMENDATION_NOTE_MAX`, optional) with Send, through the real recommend; on
success the star flies off the screen (`FlyingStar`, drawn over everything) and the next friend in
the queue takes the row. The content starts 14% down the screen. Facts come from `GET /discover/reveal/{id}`
(`fetchRatingReveal`) and `fetchPeopleSheet`; `undefined` is loading, `null` drops the beat. A tie for
favourite song is asked on Submit, from the scores on screen, before anything is saved
(`TopSongTiebreak`); the pick goes out with the rating's `PATCH` as `top_song_id`. The `PATCH`
reply is the final score: the album isn't refetched (its query is marked stale for the album page). Tap skips to the end; Reduce Motion shows it still.
**Continue** starts a cover flight keyed `thread:<albumId>`, replaces the screen with the album page
and pushes the record's thread, whose top-bar cover catches it (squash, spring, green ring, buzz)
and opens the room around it. From Continue the rating screen draws only its page under the reveal
(`leaving`), so the review step never shows through as the modal fades; the thread shows
`ThreadSkeleton` (sort chips and posts, pulsing) until it loads. `CoverFlightHost` is mounted once in `app/_layout.tsx`. The flight
store also supports a library destination (`useFlightScroll`, unused): a grid FlatList's
`scrollToIndex` takes a **row** index.

## Navigation helpers

- **A page's title takes you back to the top** (`lib/scrollToTop.ts`): the big masthead title and the
  compact title in the bar that fades in both call `scrollToTop(ref)` on the page's scroll view
  (ScrollView, FlatList or SectionList, Animated or not). Wired on For You, Charts, Social, Profile,
  someone's profile, a genre page, Upcoming, the artist page, artist splits and both album views (a
  thread's top bar is the exception: its record opens the record's Pressd page). A compact bar that
  takes taps gets its `pointerEvents` from `useCompactBar(at)`, `at` being where its fade begins,
  since a transparent bar still catches taps and would block the masthead's controls under it. A new
  page with a title wires it the same way.
- Tapping the tab you're already on scrolls its page to the top (`useTabScrollToTop(scrollRef)`, on
  the tab navigator's `tabPress` while focused).
- `lib/useOpenProfile.ts` is the one way to open a person (your own id goes to the Profile tab).

## Side menu (`components/SideMenu.tsx`)

The ≡ beside For You's search icon. It slides in from the right (the button's side), with its own ≡
landing exactly where the masthead's was, measured on the tap, so the same finger closes it. Header:
the Pressd mark and wordmark on the ≡'s line. Sections split by hairlines:
1. Getting Started (the tutorial with `replay: '1'`), alone at the top.
2. The four tabs in the tab bar's order, icons and labels (For You, Library, Social, Charts), switched
   to with `router.navigate`, not pushed; For You just closes the menu.
3. Bins and Upcoming.
4. **Invite Friends** (`UserPlus`): your permanent invite link (`getInviteLink`) handed to the share
   sheet as "Rate albums with me on Pressd: {link}"; whoever joins becomes your friend.
5. Pinned to the foot: Settings and Contact support (a mail to pressdmusicapp@gmail.com; when nothing
   handles `mailto:`, `openURL` rejects and the menu opens Settings with `focus` `contact`, scrolled to
   About's Contact support row, which takes a green wash fading over 1.5s).

Settings opens the profile's `SettingsSheet` in `settings` mode, which For You also mounts, once the
menu has slid away. Web's sidebar follows the same order (`frontend/CLAUDE.md`): change both.

## Sign in with Apple (`lib/appleSignIn.ts`)

Every attempt goes through it. On a device with no Apple Account, iOS sends the person to Settings
and the request returns error 1000; the next tap works. Every failure shows a line saying what to do.
The module's error code doesn't reach JS in Release builds, so failures are classified by message.
Sign in with Apple doesn't request `FULL_NAME`. Web has no Apple sign-in.

## What's new in Pressd (iPhone only; web shows none, by Jack's decision)

- One copy of the slides, `shared/src/whatsNew.ts` (`WHATS_NEW`: a release `id`, `1.1` first, and its
  slides, each a `key`, a Playfair title and a line; `whatsNewCta` is Show me / Next / Let's go).
- `components/WhatsNewSheet`: a full-screen swiped pager in the tutorial's manner (Skip, dots, insets
  read outside its Modal), each picture fitted to the room left; the Pressd mark and wordmark centred
  above, title and line centred, dots over a full-width button.
- `components/WhatsNewScenes`: each slide's picture as a small arrangement of the app's own UI in a
  330×300 stage (floating cards, one raised and highlighted; tilted tags; a dashed trail), with
  made-up people around real records (covers by catalog address, in `COVERS`; photos in
  `assets/whatsnew/`). The fresh-look slide's glowing bar sweeps light to dark on a loop (still
  under Reduce Motion).
- Shown once **per account**: `PressUser.whats_new_seen` holds the last release dismissed
  (`own_user`'s `whats_new_seen`, set by `PATCH /users/{id}`). A new account's tutorial records the
  current release on either platform (`markTutorialSeen` sends both), so a sign-up isn't told what
  changed. `whatsNewOwed` decides; an absent field (an old session) waits for the `/users/me`
  refresh. A new release is a new `id`, slides and scenes.
- The tutorial (`TutorialScenes`, five cards) doesn't mention bins or Upcoming.

## Mobile-only by platform, not parity drift

Contacts matching (`profiles-social.md`), push and notification preferences (FCM; no web push),
haptics, What's new. Mobile is behind web on: invites (`fetchInvite`, `acceptInvite`), public
marketing charts, `fetchFriendReviews`, `fetchFriendRatings`, `fetchGenreScores`. Mobile-only client
functions still unused on web: `fetchRankedSongs`, `deleteAvatar`.
