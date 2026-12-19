---
paths:
  - "backend/threads.py"
  - "backend/mentions.py"
  - "tests/test_mentions.py"
  - "shared/src/mentions.ts"
  - "frontend/src/components/Mentions.tsx"
  - "frontend/src/hooks/useMentionPicker.tsx"
  - "mobile/components/Mentions.tsx"
  - "backend/likes.py"
  - "backend/deps.py"
  - "backend/routers/discussions.py"
  - "backend/routers/social.py"
  - "backend/routers/comments.py"
  - "backend/verify_subject_keys.py"
  - "tests/test_thread_preview.py"
  - "frontend/src/pages/Thread.tsx"
  - "frontend/src/pages/Social.tsx"
  - "frontend/src/lib/threads.ts"
  - "frontend/src/components/AlbumThoughts.tsx"
  - "frontend/src/components/ThreadPreview.tsx"
  - "frontend/src/components/VoteButtons.tsx"
  - "frontend/src/components/FullReviewModal.tsx"
  - "frontend/src/components/CommentThread.tsx"
  - "frontend/src/components/HeatedDiscussions.tsx"
  - "mobile/app/thread/**"
  - "mobile/app/(tabs)/social.tsx"
  - "mobile/components/AlbumThoughts.tsx"
  - "mobile/components/VoteButtons.tsx"
  - "mobile/components/FullReviewSheet.tsx"
  - "mobile/components/CommentThread.tsx"
  - "mobile/components/HeatedDiscussions.tsx"
---

# Threads, reviews and likes

Source of truth for discussion threads (one room per record), who may read them, the locked
preview, reviews as posts, and likes. Loads when you touch these files on any side. Every family
file is listed in the root `CLAUDE.md`'s index.

## What a thread is

- **One discussion room per record**, userbase-wide (strangers who love the same record find each
  other), keyed on `trackkeys.subject_key_album` so every edition lands in one room. **Album threads
  only** (Jack's decision): `SUBJECT_TYPES = ("album",)`; artist and track threads were built and
  removed, and `subject_type: "artist"` is a 400. `Thread.subject_type` stays a string column.
- **The server computes the key** from `?artist=&album=`; the client never decides it, or a
  normalisation drift silently forks a room. Subject keys keep sequels apart (a trailing number or
  roman numeral is a sequel, not an edition: `_SEQUEL_TAIL`), and editions differ inside the
  brackets; `backend/verify_subject_keys.py` is the fragmentation check.
- **Every post shows its author's score for the record, live** (joined from their rated copy on read),
  because scores can be edited after the first pass.
- One-level replies (a reply to a reply collapses to one level). `MAX_POST_LEN` 4000, `PAGE_SIZE` 25,
  keyset cursor (never `OFFSET`).
- **Sort:** Newest; **Popular** (likes + replies in the last 7 days; the default on first open); All
  time (the same ranking, unwindowed, from the denormalised `like_count` / `reply_count`).
- The room's numbers are computed on every read (`threads.thread_summary`, returned as `summary`):
  the record's average, rater count, the tracks the room most and least agreed on (song scores averaged
  per track across users first), and every track's room average (`ThreadSummary.tracks`). A song is
  one row per `track_id`, its title only a label. No stored "system" posts.
- **Moderation:** your own post's menu (web "…", iPhone long-press) offers Delete in place of Flag /
  Report, and your own reply a trash icon; both confirm, then `deletePost` → `DELETE /posts/{id}` tombstones it, takes
  a reply off its parent's `reply_count`, recounts the thread, and on a **review** post clears the
  review on the author's copies (else the album page and feeds keep it, and the next save brings the
  post back). `PATCH /posts/{id}` has no client. **Flag as spoiler** is a `PostReport` with
  `reason='spoiler'`: blurs for everyone at `SPOILER_FLAGS_TO_BLUR` (3) distinct flaggers; the author
  can self-mark. **Report** hides the post from the reporter at once and globally at `REPORTS_TO_HIDE`
  (5) distinct reporters. There is no admin console: resolving a report is SQL by hand (build one
  before a growth push). Blocking hides each other's posts and replies (`BLOCKED_SQL`).
- Reply notifications only for someone replying to you ("Tap to see what they said.", never the text);
  `create_reply` fires the push on a background task so a slow call can't delay or fail the reply.
  A like landing on your post, reply or review sends a `like` push (`push.notify_like`,
  `.claude/rules/profiles-social.md`).
- Discussions are never in `routers/public.py`.

## @-mentions (`backend/mentions.py`)

- Typing `@` in a post or reply opens a typeahead (`GET /threads/{id}/mentionable?q=`,
  `fetchMentionable`): people who can read the room whose names start with what's typed, friends
  first, then everyone else, blocks either way and you left out, `MENTION_SUGGESTIONS` (8). Web's is a
  list above the composer (arrows, Enter or Tab, Escape: `hooks/useMentionPicker.tsx`); iPhone's a row
  of chips above the input (`components/Mentions.tsx`), on both the foot composer and a reply box.
- **Only someone who can read the thread can be mentioned** (Jack, December 2026): the server
  resolves the body's `@username`s on create and edit (`resolve_mentions`), keeping readers of the
  room (`thread_access`), never the author or anyone blocked either way, the first `MAX_MENTIONS` (5)
  in text order, as `Post.mention_ids` (JSON ids, no foreign key: a deleted account drops out on
  read). Anyone else's @name stays plain text. Every post payload carries `mentions`
  (`public_user`, minus anyone blocked with the viewer); both apps draw those @names as profile links
  (`MentionText`, over `splitMentions`), the locked preview's reviews included (`GET /threads/preview`
  carries `mentions` too: who a review talks to gives nothing away; web's preview cards are links, so
  there a name is a span that opens the profile, `inLink`). A trailing "." is punctuation. `MENTION_RE` is restated in
  `shared/src/mentions.ts`: change both. Reviews and mirrored copy comments aren't resolved.
- **A reply starts addressed to the post's author** (`replyDraft`: "@name ", not on your own post,
  not over something already typed, not for an older name that isn't a username; Jack, December 2026).
- Each newly mentioned person gets a `mention` push (`notify_mentions`, "{name} mentioned you" / "On
  {album}. Tap to see it.", opening the room). Not the post's author when the reply push already told
  them, and an edit pushes only people it newly names.

## Who may read (`deps.thread_access` / `authorize_thread`)

**A thread is readable only by someone who has rated that record** (any edition): a thread on a
record you're halfway through is the most spoiler-prone surface in the app. Locked means the posts
aren't fetched at all; the server enforces it independently of the client.

- It is also the one gate under which a **non-friend's per-song scores** are visible:
  `GET /posts/{id}/rating` (`discussions.post_author_rating`) returns a post author's full rating of
  the thread's record (score, factors, every song, review) to anyone past `thread_access`. Keyed on a
  post, not a user id, so only people who have spoken in the room can be looked up, and only for that
  record. Both clients show it as *Full review* on posts and replies (`FullReviewModal` /
  `FullReviewSheet`, over `fetchPostAuthorRating`); on web the post's review icon opens it in one
  click.
- **The one exception: the locked room seen through the glass** (`GET /threads/preview`,
  `discussions.thread_preview`, Jack's request). Any signed-in caller gets the room's
  `PREVIEW_POSTS` (3) most popular top-level **reviews** (`kind` review; `popular` order, then all-time
  standing, then newest), each body clipped server-side to `PREVIEW_CHARS` (280) so the rest never
  leaves the server, authors as `public_user` plus their album score. Never replies, votes, per-song
  scores or a full rating. Spoilers are held back harder than inside: a post marked a spoiler by its
  author or flagged by *anyone* is left out entirely, as are deleted posts, posts hidden by reports or
  reported by the caller, and authors blocked either way. It also returns the caller's copy of the
  record in any edition (`your_copy`) or the copy Rate now would clone (`source`), each with
  `can_rate` (songs, and out).

## The locked state (both platforms)

A thread you haven't rated shows the preview's three reviews (avatar, name, score, the clipped body
held to four lines; read-only: no votes, replies, report or Full review), fading out into the page (a
mask), then the lock centred in the room left under them, `LOCKED_COPY` ("Rate this record to read
every review and join the conversation.", once per platform: change both) and one button, no box:
**Rate now** / **Continue rating** on your copy, else **Rate now** on a copy cloned from `source` as
Listening (`copyAlbumToLibrary`), or **Add to Library** (To Listen) when the record has no songs or
isn't out; nothing when Pressd holds no copy. Web sets the three side by side at `xl`.

The album pages carry the same preview before you've rated: web's `ThreadPreview` (the community
page's rail) and `AlbumThoughts` (under a copy's tracks) show the three reviews read-only, clamped to
three lines, each opening the thread (`LockedPreviewPosts` in `ThreadPreview.tsx`, sharing the thread
page's `['threadPreview', …]` key), over a lock line that is itself a link into the room. iPhone's
`AlbumThoughts` does the same on the copy view and the community view. **The locked line is never a
dead end.** After rating, the album pages preview the room's top three posts (sort `popular`).

## Thread screens

iPhone's thread page takes `flight` and `art` params from the rating reveal: its top-bar cover
(`FlightTarget`) catches the cover flying from the reveal and the room fades in once it lands
(`useFlightLand`, `useFlightPhase`; `mobile/CLAUDE.md`).

Client functions (`shared/src/api.ts`): `resolveThread`, `fetchThreadPosts`, `createThreadPost`,
`replyToPost`, `fetchReplies`, `votePost`, `reportPost`, `flagSpoiler`, `deletePost`,
`fetchDiscussionFeed`, `fetchHeated`, `fetchThreadPreview`, `fetchPostAuthorRating`, `fetchMentionable`.


Web `pages/Thread.tsx` at `/thread/:subject` (wide: conversation plus a sticky record rail); iPhone
`app/thread/[subject].tsx` (one column). Sort, summary, votes, replies, spoiler reveal, report, the
lock state and author avatars match. `post=` scrolls to and marks one post once. A thread's top bar
record (cover, title, subtitle) opens the record's Pressd page by name. iPhone previews a post's first
reply under it (two lines and "View all N replies"); web doesn't yet. A previewed post's face and name
open the author's profile. The `VoteButtons` semantics and `LOCKED_COPY` exist once per platform:
change both.

## Reviews are posts

Both rating flows end in an optional review written with `publishThoughts` (after the rating, never as
part of it; a failed post must never roll back a completed rating). `PUT /albums/{id}/review` edits a
review later. Both post into the thread through `threads.sync_review_post`, which returns True only on
first publication (that's when the `review` push goes to the author's friends who rated the record).
Comments on a copy (`comments.py`, friends-only via `authorize_friend`) mirror into the thread only
when the commenter may read it (`threads.sync_comment_post`). ⚠️ `CommentThread.tsx` on each platform
is these copy comments (`fetchComments` / `postComment`), not a thread.

## Likes: one conversation wherever it's read

- **Liking a review anywhere is the thread's up-vote** on its post (`POST /social/like?album_id=`,
  `toggle_like`: a reviewed copy → an up-vote, `postlike`, recounted; a bare rating → the per-copy
  `like` row). Every surface reads a like through `backend/likes.py` (`like_states`): the feed
  (`/social/feed`, whose review items carry `post_id`, `like_count`, `liked_by_me`, `comment_count`),
  For You's top reviews (`/social/top-reviews`), web's Reviews tab (`/social/reviews`), and
  `GET /albums/{id}`'s `liked_by_me` (someone else's copy; mobile's compare screen starts its heart
  from it). A new surface showing a like reads it there too.
- The feed's like skips `thread_access`: you were shown a friend's review, you didn't walk into the
  room.
- Drawn as a heart in both places, red when given (`VoteButtons`); no thumbs-down is offered (the
  thread's order still reads stored dislikes). Beside it a speech bubble with the reply count
  (`ReplyBubble`) opens the replies and a reply box (on iPhone right under the post). For You's reply
  count opens the thread at that post (`TopReview.post_id`); the feed's "N replies" opens the thread.
- On iPhone a like plays `WaveHeart` (`mobile/components/WaveHeart.tsx`, in both `LikeButton` and
  `VoteButtons`): the heart pops, three arcs pulse out from each side like sound waves, and the count
  rolls up. Only on a tap that likes, never on unlike or a refetch; still under Reduce Motion. The
  heart and reply bubble sit bare, with no cell behind them, in threads and the feeds alike (Jack,
  December 2026). Web has neither yet.
- **Emoji reactions** sit beside the heart on every post and reply in a thread and on every review
  with a post in the feeds (For You, Social, web's Reviews tab), on both platforms (`ReactionBar`
  in each app). The heart stays the like and the up-vote; a reaction orders and counts nothing else.
  Any single emoji (Jack, December 2026): the picker leads with a quick palette of three, 🔥 👍 😭
  (`backend/reactions.py` `REACTIONS`, restated in `shared/src/types.ts`: change both) and ends in
  a "+". On iPhone it turns the pill into a field for the system keyboard (RN can't open iOS's emoji
  keyboard directly, so it's the globe key; the first emoji typed is given, `firstEmoji` in
  `shared/src/types.ts`). On web it opens an emoji picker with search (`emoji-picker-react`, pinned
  exactly, loaded on first open; a page can't open the OS picker), on whichever side of the row
  has room; the pick still passes `firstEmoji`. The server's gate is
  `is_emoji` (one emoji by shape, ≤16 code points, never text); `firstEmoji` restates its pattern:
  change both. One `postreaction` row per person, post and emoji, so one person may give several,
  and giving one again takes it back. `POST /posts/{id}/react` toggles and answers the post's
  chips (`reaction_states`: most given first, the palette then the emoji breaking ties); every post payload and
  `like_states` carry them as `reactions`. A review skips the thread gate there (it's reacted to
  from the feeds, as it's liked); a reply keeps it; a blocked author's post is a 404. Chips move
  optimistically and roll back on failure; the feeds show the first few and fold the rest into "+N".
- A like or thread up-vote refreshes every list that shows one (`LIKE_QUERY_KEYS` in
  `shared/src/api.ts`; `VoteButtons` the feeds only).

## Elsewhere

- **Social → Discussions** (both platforms): `fetchDiscussionFeed`, friends' posts; the thread is
  public but this feed is friends-scoped (a lens on public data, not a privacy boundary).
- **Heated Discussions** on For You (`discover.heated`, `fetchHeated`): ranked by review count in the
  last `HEATED_WINDOW_DAYS` (3), which orders rather than filters. Its verdict and look are in
  `.claude/rules/design-cross-platform.md`.
