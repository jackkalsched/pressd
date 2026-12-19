---
paths:
  - "backend/routers/users.py"
  - "backend/routers/social.py"
  - "backend/blocks.py"
  - "backend/phone.py"
  - "backend/push.py"
  - "backend/usernames.py"
  - "backend/routers/auth.py"
  - "frontend/src/pages/FriendProfile.tsx"
  - "frontend/src/pages/Username.tsx"
  - "frontend/src/pages/Tutorial.tsx"
  - "frontend/src/pages/Onboarding.tsx"
  - "frontend/src/pages/Social.tsx"
  - "frontend/src/pages/Privacy.tsx"
  - "frontend/src/pages/Terms.tsx"
  - "frontend/src/pages/Guidelines.tsx"
  - "frontend/src/components/SettingsDialog.tsx"
  - "frontend/src/components/ProfilePicks.tsx"
  - "frontend/src/components/PhoneDialog.tsx"
  - "frontend/src/components/BannerCropper.tsx"
  - "frontend/src/components/TutorialScenes.tsx"
  - "frontend/src/components/UnderlineTabs.tsx"
  - "frontend/src/components/LegalPage.tsx"
  - "frontend/src/components/CountUp.tsx"
  - "frontend/src/lib/banner.ts"
  - "frontend/src/lib/useBanner.tsx"
  - "frontend/src/lib/phoneVerify.ts"
  - "frontend/src/App.tsx"
  - "mobile/app/friend/**"
  - "mobile/app/favorite/**"
  - "mobile/app/(tabs)/profile.tsx"
  - "mobile/app/(tabs)/social.tsx"
  - "mobile/app/(tabs)/_layout.tsx"
  - "mobile/app/username.tsx"
  - "mobile/app/tutorial.tsx"
  - "mobile/app/welcome.tsx"
  - "mobile/components/ProfileBanner.tsx"
  - "mobile/components/SettingsSheet.tsx"
  - "mobile/components/PhoneSheet.tsx"
  - "mobile/components/NotifyPromptSheet.tsx"
  - "mobile/components/TutorialScenes.tsx"
  - "mobile/components/UnderlineTabs.tsx"
  - "mobile/lib/contacts.ts"
  - "mobile/lib/phoneVerify.ts"
  - "mobile/lib/push.ts"
  - "mobile/lib/onboarding.ts"
  - "mobile/lib/keepPlace.ts"
  - "mobile/lib/useOpenProfile.ts"
---

# Profiles and social

Source of truth for profiles (header, shelf, banner, location, tabs), usernames, the first run, phone
numbers and contacts, blocking, settings and account deletion surfaces, and push kinds. Loads when you
touch these files on any side. Every family file is listed in the root `CLAUDE.md`'s index. The taste
overlap pill and friends list are in `taste-overlap.md`; a profile's Bins tab in `bins.md`.

## Profiles are public

Any signed-in user can open anyone's profile, library and ratings (`authorize_view`). Every name and
avatar opens a person through one helper (iPhone `lib/useOpenProfile.ts`, your own id going to the
Profile tab; web `/u/{id}`; iPhone's profile screen for anyone else is `app/friend/[id].tsx`), except recommend-sheet rows (a tap selects the recipient) and
`RecommendationBanner` (the whole surface opens the recommendation). Identity comes from
`GET /users/{id}/profile`; a failed load says "This profile isn't available". The friend button reads
**Add**, **Requested**, **Accept** or **Friends**.

## The header (both platforms)

- **Banner:** an uploaded picture stored **24:5 at 1920×400** (`BANNER_SIZE`) through the avatar decode
  path (`users._normalize_image`: EXIF stripped, rotation applied, pixel-bomb guard). Shown **sharp**
  (as uploaded; no moderation of banners or avatars), as a rounded strip at the top of every profile,
  Pressd green when there's none; an album cover never stands in, and neither app draws a blurred wash.
  Both apps crop to 24:5 before uploading (iPhone's picker `aspect: [24, 5]`; web's `BannerCropper`,
  drag and zoom, opened when the picture isn't already 24:5, via `lib/banner.ts` / `lib/useBanner.tsx`),
  so what someone frames is what's kept. `UserBanner` holds the bytes, `PressUser.banner_url` points at
  them; `POST` / `DELETE /users/{id}/banner` plus an unauthenticated `GET` (for `<img>` / `<Image>`).
  `banner_url` rides on `GET /users/{id}/profile`; setting it writes straight into the
  `['profile', id]` cache.
- **iPhone** (`ProfileBanner`, `BANNER_HEIGHT` 112pt, `BANNER_INSET` 6pt from the sides and below the
  status bar): the avatar (80pt, ringed in the page colour) riding up over the banner's bottom edge
  with three figures beside it (Albums, Songs, the average in its score colour); the name with a
  `stickers` slot to its right (empty) and the friend button at the far end; "@name" in grey (with
  "| 📍 {location}", the location truncating first); the bio; all lined up with the picture's edge
  (`AVATAR_EDGE`); the taste-overlap slot; as many genre and subgenre chips as fit one line whole, never
  shortened, no "+N" (`onTagPress` opens the tag board). Your own page: a pencil (Edit profile) and a
  gear (Settings) in the banner's top-right (`bannerAction`), both opening `SettingsSheet`; the
  "…" round button on someone else's opens an action sheet (block).
- **Web** (`FriendProfile` at `/u/{id}`, your own included; the sidebar's name and the small-screen
  Profile button open it): the banner strip with the avatar riding over its edge, in front; the name
  with "@handle" under it plus the location pin and "Pressing since {Mon YYYY}" (from `created_at`,
  absent for older accounts); the bio on its own line; the album-score distribution
  (`ScoreHistogram`, no axis) under the avatar; a stat row between two rules in mobile's order: Avg
  score, Albums, Artists (distinct, case-folded), Songs, Friends, each counting up from zero
  (`components/CountUp.tsx`, iPhone's `CountUp` ported: 1.3s, quintic ease-out, straight to the value
  under reduced motion). Your own: pencil (Edit profile → `SettingsDialog` in `profile` mode) and gear
  (`settings` mode) on the banner, no button by the name. Someone else's: Add friend / Accept request
  / Friends filled green, Requested tinted; **Friends** (or *Remove friend* in the round "…" menu,
  beside Copy profile link and Block) opens a prompt ("Remove {name} as a friend?", Cancel / Remove).
- Genre and subgenre pills open the person's tag board (`artist-and-stats.md`).
- **Albums figure:** `GET /stats/summary`'s `total_albums_rated`, singles excluded as in the library.
- **Tabs keep the page still:** the underline slides or springs to the tab pressed (`UnderlineTabs`,
  both), and switching never moves the page: iPhone's `lib/keepPlace.ts` (`useKeepPlace`) holds a floor
  under the list and scrolls back to the offset once the new tab draws; web's `FriendProfile` holds the
  tab area at its last height.

## The shelf

"{name}'s shelf" (web `components/ProfilePicks.tsx`; iPhone `ProfileBanner`'s `ShelfRow`): four of the
person's own rated albums by slot, covers overlapping and staggered (`TILT` / `LIFT`, `SHELF_TILT` /
`SHELF_LIFT`), under a heading in Unbounded Bold. Every cover is the width it has on a full shelf of
`SHELF_SIZE` (4), however many are shown. Your own page shows every slot, empty ones dashed with a +;
a slot opens a picker over your rated albums best first (web `ShelfDialog`, iPhone
`app/favorite/album?slot=N`, also from Edit profile → Shelf); an album already on the shelf moves to
the new slot (`shelfWith`). Someone else's shows only the albums, each opening their copy; a bare shelf
isn't drawn. Stored as `PressUser.shelf`, a JSON array of `SHELF_SIZE` album ids or nulls (a longer
stored array reads as its first four), written by `PATCH /users/{id}` with `shelf` (each one of the
caller's rated albums, none twice), served resolved on `GET /users/{id}/profile` (a deleted album reads
as empty). Hidden below ten rated albums (`picks_unlocked`). The old `favorite_*` columns and payload
fields stay for old builds; neither app shows or edits them (iPhone's `app/favorite/song.tsx` /
`artist.tsx` are unreachable).

## Identity fields

- **Usernames** (`backend/usernames.py`): `PressUser.name` is a username: 3–20 characters of lowercase
  letters, numbers, `.` and `_`, unique regardless of case. Client copy: `USERNAME_RE` /
  `cleanUsername` in `shared/src/types.ts` (**change both**); web's field filters input through
  `cleanUsername`. `PATCH /users/{id}` enforces it on every name set; older names keep their form until
  changed. A new account starts on a suggestion from the Google name or email ("Jack Kalsched" →
  `jackkalsched`) and meets a username page **before** the tutorial (iPhone `app/username.tsx`, web
  `pages/Username.tsx` at `/username`, gated by `(tabs)/_layout` and `AppGate`). Saving stamps
  `username_chosen_at` (`own_user`'s `username_chosen`). Sign in with Apple doesn't request
  `FULL_NAME`.
- **Bio:** up to 240 characters, edited on both platforms (iPhone's Edit profile, web's dialog).
- **Location:** `PressUser.location`, free text up to `LOCATION_MAX` (40), whitespace folded, empty
  clears; `PATCH /users/{id}` `location`; on `GET /users/{id}/profile`, never on `public_user`. Never
  read from the device: people choose how specific to be.

## First run (both platforms)

- An account whose `tutorialSeen` is explicitly `false` goes to `/tutorial` (iPhone
  `app/(tabs)/_layout.tsx`, web `AppGate` in `App.tsx`): five cards (`TutorialScenes` per platform;
  swiped on iPhone; Next/Back, arrow keys and swipe on web), then `/welcome` for the first-album pick.
  **The copy and the scenes' fixed numbers are duplicated per platform: change both.** The last card
  promises predictions after 10 rated albums (`MIN_RATED_ALBUMS`: change both).
- Finishing and skipping both count as seen: `PressUser.tutorial_seen_at`, set once by
  `PATCH /users/{id}` `{"tutorial_seen": true}`, returned as `tutorial_seen` by `auth_response` and
  `GET /users/me`. On the account, so a tutorial met on one platform isn't shown on the other.
  `markTutorialSeen` also records the current What's new release. Replay: iPhone Settings → *How
  Pressd works* and the side menu's Getting Started; web's Settings; `?replay=1` records nothing. Web
  keeps the flag in `UserContext`, so every web sign-in site passes `tutorialSeen` through.

## Phone numbers and contacts

- **Verification** with Firebase Phone Auth on the client (`lib/phoneVerify.ts` on each platform):
  Firebase texts and checks the code, and the client sends `POST /users/me/phone` the ID token, never
  the number. `backend/phone.py` reads the number from that Google-signed token (provider `phone`,
  verified within 10 minutes) and stores only `PressUser.phone_hash`, an HMAC-SHA256 under
  `PHONE_HASH_KEY` (a plain hash of the number space is reversed by brute force), plus `phone_last4`.
  One account per number (a partial unique index; 409). `DELETE /users/me/phone` forgets it. UI:
  `PhoneSheet` (iPhone, Settings → Account) and `PhoneDialog` (web). Web hides it without the
  `VITE_FIREBASE_*` config. Setup outside the repo: Phone sign-in in the Firebase console,
  `PHONE_HASH_KEY` on Render, `VITE_FIREBASE_*` on Vercel with the site's domains authorised.
- **One-time prompt** for every account that hasn't answered (`phone_prompt` null): a new account as the
  username page's second step (either answer moves on); an older one after the tutorial. *Add* records
  `added` via the add itself, *Not now* records `skipped` via `POST /users/me/phone-prompt`, each with
  `phone_prompt_at`. `own_user` carries `phone_prompt_done` and `phone_last4`. Both clients refresh
  `GET /users/me` behind the stored session (iPhone at launch, web when the signed-in id changes), so an
  old session sees new fields.
- **Contacts (iPhone only: web has no address book):** Social → Find friends, while nothing is typed: a
  *Connect contacts* card, then a *Contacts* row. The reason is the iOS prompt's own
  `NSContactsUsageDescription`. `lib/contacts.ts` (`expo-contacts/legacy`; numbers without a country
  code read as US) sends only numbers, as E.164, to `POST /users/me/contacts/match`; the server hashes
  each under `PHONE_HASH_KEY` in memory, compares against **verified** numbers, keeps and logs nothing,
  and caps a request at `MAX_CONTACT_NUMBERS` (5000). **Phone only, never email**: a number is what
  people agreed to be found by. Matches come back as search rows (`_with_relationship`) plus
  `phone_index`.
- **Invite:** everyone else gets an `sms:` text carrying the App Store listing (`APP_STORE_URL`). Tapping
  Invite also sends the contact's numbers to `POST /users/me/contacts/invite` (`inviteContact`), stored as
  `ContactInvite` rows (the keyed hash only, never for a number already on Pressd; the answer is
  `{ok: true}` either way). When someone verifies a number (`add_phone`), `_claim_contact_invites`
  sends them a **friend request** from each inviter (a request, not a friendship), skipped for an
  existing friendship or request, a block either way, or an invite older than
  `CONTACT_INVITE_TTL_DAYS` (180), with a `friend` push, and deletes the claimed rows. The one place a
  non-user's number is kept, only because the inviter chose to text them.
- **Invite link:** your permanent invite link (`getInviteLink`; web's Invite in the sidebar, iPhone's
  side menu); whoever joins through it becomes your friend.

## Blocking (`backend/blocks.py`, `Block`)

Blocking someone ("…" on their profile, both platforms) means **neither sees the other's reviews or
social activity**, and any friendship or request between them ends (`POST /users/{id}/block`; `DELETE`
lifts it without restoring the friendship). **Ratings still count everywhere**: charts, averages,
Pressd scores (Jack's rule). One definition, checked at each surface: `blocked_ids` (either direction)
for ORM reads, `BLOCKED_SQL` for raw post SQL, `is_blocked` for a pair. Applied to For You's userbase
reviews, recommendations in the feed, a thread's posts and replies and the discussions feed, people
search (`/users/search`, `/search/all`) and contact matching, the people sheet and a profile's friends
list (`Store.blocked`), friend requests (refused), reply notifications, and bins. `GET
/users/{id}/profile` adds `blocked_by_me` (never whether they blocked you). **Settings → Blocked
users** lists `GET /users/me/blocked`, newest first, each with Unblock. A new surface showing another
user's content applies it.

## Settings (both platforms)

- **iPhone** (`SettingsSheet`, `profile` mode: picture, banner, username, location, bio, shelf;
  `settings` mode): Notifications (its dropdown shows an up chevron while open), Preferences, Sign-in
  methods, Account (email, phone, Blocked users as a page inside the sheet with a back chevron), About
  (How Pressd works; **Rate Pressd**, `itms-apps://…/id6796907083?action=write-review`; Contact support;
  Privacy policy; Terms of use; Community guidelines), then Sign out and **Delete account** last (ends on
  an "Account deleted" alert).
- **Web** (`SettingsDialog`): the same less what only a phone has (notifications, haptics, Library's
  start shelf): sign-in methods (`fetchLinkedProviders`; Google connect / disconnect via
  `unlinkProvider`; Apple shown but connectable only on iPhone; the last method never disconnectable),
  phone, Blocked users, Appearance, About links, the tutorial replay, Sign out, **Delete account** (a
  confirm, then `deleteOwnAccount`).
- Support mail is **pressdmusicapp@gmail.com** (both apps and the privacy policy).
- Legal pages `/privacy`, `/terms`, `/guidelines` (`pages/Privacy.tsx`, `Terms.tsx`, `Guidelines.tsx`,
  sharing `components/LegalPage.tsx`) describe blocking, reports, bins and deletion as built: **change
  them with the product.** Apple's guideline 1.2 needs both report and block for user content.
- Account deletion is `DELETE /users/me` (`backend/CLAUDE.md`).

## Push (`backend/push.py`, `mobile/lib/push.ts`)

- **Every push names its kind, and the recipient can switch each off.** `push.tokens_for_user(session,
  user_id, kind)` returns no tokens when `PressUser.notify_<kind>` is off (`NOTIFY_KINDS`:
  recommendation, friend, reply, review, rating, like, mention; default on). **A new kind adds a column, a
  `NOTIFY_KINDS` entry and a Settings row: never a bare token lookup.** FCM v1 via one HTTP call (no
  `firebase-admin`); a token identifies an install, not a person. Sends run on background tasks.
- Push is for one person addressing another or a friend's real event: reply, recommendation, friend
  request (sent or accepted), `review` (a friend's first published review of a record you've rated,
  `albums._notify_review`; never an edit), `rating` (a friend's first rating of any record, to
  every friend whether they hold it or not, not an edition they'd rated before, `albums._notify_rating`;
  opens their copy),
  `like` (someone liking your post, reply or review: a thread up-vote or a feed like landing, never
  your own, an unlike, a down-vote or across a block; `push.notify_like` from `discussions.vote_post`
  and `social.toggle_like`; "{name} liked your post|reply|review" / "On {album}. Tap to see it.";
  opens the room as a reply does; Jack, December 2026), `mention` (someone @-mentioning you in a room
  you can read, `mentions.notify_mentions`; `.claude/rules/threads-reviews-likes.md`; Settings row
  "Mentions in discussions"). Unliking and liking again sends again. Reply
  and review pushes say "Tap to see what they said.", never the text.
- The switches are `GET` / `PUT /users/me/notifications`, shown in iPhone Settings once iOS permission
  is granted. iPhone asks at launch (`components/NotifyPromptSheet.tsx`, "Want to receive
  notifications?") after the username, tutorial and phone prompts, only while iOS hasn't asked this
  device, once per device (`prefs.pushPromptAnswered`), held on `HELD_ON` screens
  (`lib/onboarding.ts`). No web push.

## Recommending

Offered only on a record you've finished rating (any edition): your rated copy's page on both
platforms, web's Library card, and the community page's "Recommend to a friend" when your copy is
rated. `POST /albums/{id}/recommend` with an optional note (`recommendation_note`, blanked for anyone
but the recipient). Web's `RecommendModal` / iPhone's `RecommendSheet` take a preselected friend (Pass
it on). A recommendation leads Rate this next only on the local day it was sent (`recommendedToday`).
