import type { UserInfo } from './api'

export type AlbumStatus = 'to_listen' | 'listening' | 'rated'

export interface Song {
  id: number
  /** The recording, shared across every edition and user. Pair songs on this. */
  trackId: number | null
  title: string
  trackNumber: number
  score: number | null
  aScore: number | null
  durationMs: number | null
  spotifyPopularity: number | null
  explicit: boolean
  spotifyId: string | null
  albumId: number
  artist: string
  bpm: number | null
  musicalKey: string | null
  loudnessDb: number | null
  /** A score this user already gave the same recording on another of their
   *  records (backend/carryover.py), prefilled by the rating flow — see
   *  rating.ts. Server-side only for the album's owner, and only while
   *  something is unscored. Null when nothing carries. */
  carriedScore: number | null
  carriedFromAlbumId: number | null
  carriedFromAlbumName: string | null
  carriedFromAlbumArtUrl: string | null
}

export interface Album {
  id: number
  userId: number | null
  albumName: string
  artist: string
  year: number
  status: AlbumStatus
  score: number | null
  theme: number | null
  replayValue: number | null
  production: number | null
  distinctness: number | null
  genre: string | null
  subGenre1: string | null
  subGenre2: string | null
  subGenre3: string | null
  extraArtists: string[]
  albumArtUrl: string | null
  totalTracks: number | null
  /** The day it comes out ("YYYY-MM-DD"), when the catalog gave one. A copy
   *  added from Upcoming before that day has no songs until it does. */
  releaseDate: string | null
  /** Whether the tracklist is final: it had its one pull on or after release
   *  day (backend/tracklist_fill.py) and is never adjusted again. null when the
   *  server predates the stamp. */
  tracklistSettled: boolean | null
  spotifyId: string | null
  dateAdded: string
  dateRated: string | null
  songs: Song[]
  /** Songs scored so far, and songs on the copy. `GET /albums/` sends both
   *  (it carries no songs; the owner's Listening copies count carried-over
   *  scores too); any other fetch counts them from `songs`. */
  songsRated: number
  songsTotal: number
  predictedTheme: number | null
  predictedThemeReasoning: string | null
  predictedScore: number | null
  recommendedBy: number | null
  recommendedByName: string | null
  /** When it was sent. Ordering by this is what makes "newest recommendation"
   *  mean the latest one rather than the highest row id. */
  recommendedAt: string | null
  /** What the sender said when they passed it on, if anything. */
  recommendationNote: string | null
  /** People other than you who have rated this record. Zero means there is no
   *  comparison to offer. Only populated by the single-album fetch. */
  othersRaterCount: number
  /** Your own copy of this record, in any edition, when this one is someone
   *  else's. Only populated by the single-album fetch. */
  viewerCopy: { id: number; status: AlbumStatus; score: number | null } | null
  /** Someone else's copy only: whether you've liked this rating (`GET /albums/{id}`). */
  likedByMe?: boolean
  /** Who this copy belongs to. Only populated by the single-album fetch. */
  owner: { id: number; name: string; avatarUrl?: string } | null
  review: string | null
  reviewAt: string | null
  /** The track the user picked when several tied for the album's best
   *  score. Null when there was no tie, or they were never asked. */
  topSongId: number | null
}

export interface ArtistStats {
  artist: string
  count: number
  avgSongScore: number
  wavgSongScore: number
  aCi: number
  sar: number
  sarPs: number
  skipPct: number
  bangPct: number
  songPlus: number
  wSongPlus: number
}

export const BANG_THRESHOLD = 8.0
export const SKIP_THRESHOLD = 6.5

/** Rated albums before Pressd predicts anything for a user — picks, predicted
 *  scores, all of it. MIN_RATED_ALBUMS in backend/scoring.py, which carries the
 *  reasoning and is the one that's enforced; change both. Both For You screens
 *  count down to it. */
export const MIN_RATED_ALBUMS = 10

/** Where a score would land among a library's album scores, as a percentile
 *  label: "top 12%" in the upper half, "bottom 20%" in the lower — "top 90%"
 *  reads as praise for a record that is near the bottom.
 *
 *  Both rating flows show this as "on pace for …" beside the running average.
 *  A percentile rather than a rank, because "top 361" means nothing without the
 *  size of the library beside it, and a percentile carries that on its own.
 *  `others` should not include the album being rated. */
export function libraryPercentileLabel(score: number, others: number[]): string {
  const total = others.length + 1
  const rank = others.filter((s) => s > score).length + 1
  const fromTop = (rank / total) * 100
  if (fromTop <= 50) return `top ${Math.max(1, Math.ceil(fromTop))}%`
  const fromBottom = ((total - rank + 1) / total) * 100
  return `bottom ${Math.max(1, Math.ceil(fromBottom))}%`
}

// Short releases (≤6 tracks) skip the factor ratings and score as the song
// mean; they show everywhere with a tag so they read differently from LPs
export const EP_MAX_TRACKS = 6

/** Whether a release date ("YYYY-MM-DD") is still ahead, as a local calendar
 *  day: a record out today is out. No date reads as out. */
export function isUnreleased(releaseDate: string | null | undefined, now: Date = new Date()): boolean {
  if (!releaseDate) return false
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  return releaseDate.slice(0, 10) > today
}

/** The friend's recommendation that leads Rate this next: the newest one sent
 *  on today's local calendar day (Jack, November 2026). It leads only for the
 *  day it arrives; after that it is one more record in To Listen, in the same
 *  daily rotation as the rest, and keeps its "Recommended by" line whenever the
 *  rotation lands on it. `recommended_at` is stored as naive UTC, so a time
 *  with no zone is read as UTC. Used by both For You screens. */
export function recommendedToday<T extends { recommendedByName?: string | null; recommendedAt: string | null }>(
  toListen: T[],
  now: Date = new Date(),
): T | null {
  const sameDay = (iso: string) => {
    const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`)
    return !Number.isNaN(d.getTime())
      && d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  }
  return toListen
    .filter((a) => a.recommendedByName && a.recommendedAt && sameDay(a.recommendedAt))
    .sort((a, b) => (b.recommendedAt ?? '').localeCompare(a.recommendedAt ?? ''))[0] ?? null
}

/** Every track sharing the album's highest score, in track order. One entry
 *  means no tie; two or more is what the tie-break dialog asks about. Mirrors
 *  tied_top_songs() in backend/scoring.py — keep the two in step. */
export function tiedTopSongs(album: Album): Song[] {
  const scored = album.songs.filter((s) => s.score != null)
  if (scored.length === 0) return []
  const best = Math.max(...scored.map((s) => s.score as number))
  return scored
    .filter((s) => s.score === best)
    .sort((a, b) => (a.trackNumber ?? 0) - (b.trackNumber ?? 0))
}

/** The album's best track: the user's tie-break if they made one, otherwise the
 *  highest score. Mirrors pick_top_song() in backend/scoring.py. */
export function pickTopSong(album: Album): Song | null {
  const scored = album.songs.filter((s) => s.score != null)
  if (scored.length === 0) return null
  if (album.topSongId != null) {
    const chosen = scored.find((s) => s.id === album.topSongId)
    if (chosen) return chosen
  }
  return scored.reduce((best, s) => ((s.score as number) > (best.score as number) ? s : best))
}

// Releases this short are songs (singles): scored as their songs' average, kept
// out of the library and the charts, and rated with no recalibration wait.
// Mirrors SINGLE_MAX_TRACKS in backend/scoring.py — change both.
export const SINGLE_MAX_TRACKS = 2

export function shortReleaseLabel(album: Album): 'EP' | 'Single' | null {
  const n = album.songs.length
  if (n === 0 || n > EP_MAX_TRACKS) return null
  return n <= SINGLE_MAX_TRACKS ? 'Single' : 'EP'
}

/** What someone reviewed, by its song count: "a song", "an EP" or "an album".
 *  An unknown count (an older server) reads as an album. */
export function releaseNoun(trackCount: number | null | undefined): string {
  if (!trackCount || trackCount <= 0) return 'an album'
  if (trackCount <= SINGLE_MAX_TRACKS) return 'a song'
  if (trackCount <= EP_MAX_TRACKS) return 'an EP'
  return 'an album'
}

// Maps a 1–10 song score to a gradient color (dark red → dark forest green).
// On a dark page the same hues are lifted, so a low score still reads as red
// rather than vanishing into the background.
export function songScoreColor(score: number, dark = false): string {
  const hue = Math.round(((score - 1) / 9) * 130)
  return dark ? `hsl(${hue}, 55%, 62%)` : `hsl(${hue}, 65%, 32%)`
}

// Deterministic color for a user's default profile picture, derived from their
// name so it's stable and distinct per person. Tuned for legible text and fills
// on the light app background.
/** A taste overlap's place on the score colour scale: 0% reads as a 1 (red),
 *  100% as a 10 (green), so an overlap is coloured the way scores are. Pass the
 *  result to each platform's score colour (web `songScoreColor`, mobile
 *  `scoreColor` / `useScoreColor`), which follow the theme. */
export function overlapScore(percent: number): number {
  return 1 + (9 * Math.min(100, Math.max(0, percent))) / 100
}

export function avatarColor(seed: string): string {
  let hash = 0
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0
  const hue = Math.abs(hash) % 360
  return `hsl(${hue}, 55%, 42%)`
}

export function computeAScore(score: number): number {
  return (15 * score - 14) / 13
}

export interface FactorStats {
  theme:        [number, number]
  replay_value: [number, number]
  production:   [number, number]
  distinctness: [number, number]
}

// Per-user external-factor weighting, stored as a fixed 60-point budget
// (each factor ≥ 5). The scoring weight applied to a factor is points / 100.
export interface FactorPoints {
  theme:        number
  replay_value: number
  production:   number
  distinctness: number
}

export const DEFAULT_FACTOR_POINTS: FactorPoints = { theme: 25, replay_value: 15, production: 15, distinctness: 5 }
export const TOTAL_FACTOR_POINTS = 60
export const MIN_FACTOR_POINTS = 5

// Display order + labels for the four factors (mirrors the rating screen)
export const FACTOR_META: { key: keyof FactorPoints; label: string; desc: string }[] = [
  { key: 'theme',        label: 'Theme / Cohesion', desc: 'Strength and cohesion of the central idea' },
  { key: 'replay_value', label: 'Replay Value',     desc: 'How replayable the album is' },
  { key: 'production',   label: 'Production',        desc: 'Sound quality, mixing, sonic palette' },
  { key: 'distinctness', label: 'Distinctness',      desc: 'Originality and genre-bending' },
]

export function computeAlbumScore(
  songs: Song[],
  theme: number,
  replayValue: number,
  production: number,
  distinctness: number,
  factorStats: FactorStats,
  points: FactorPoints = DEFAULT_FACTOR_POINTS,
): number {
  const rated = songs.filter((s) => s.score !== null && s.score !== undefined)
  if (rated.length === 0) return 0
  const avgSong = rated.reduce((sum, s) => sum + s.score!, 0) / rated.length

  const z = (val: number, key: keyof FactorStats) => {
    const [mu, sd] = factorStats[key]
    return (val - mu) / sd
  }

  const composite =
    1.00 * avgSong +
    (points.theme        / 100) * z(theme,        'theme') +
    (points.replay_value / 100) * z(replayValue,  'replay_value') +
    (points.production   / 100) * z(production,   'production') +
    (points.distinctness / 100) * z(distinctness, 'distinctness')

  // Clamped and rounded exactly as compute_album_score does in
  // backend/scoring.py. Above-average factors add z-score bonuses on top of the
  // song mean, which can push a standout record past 10 — and this function
  // draws the projected score during rating, so without the clamp the flow
  // promised a 10.4 and then saved the 10 the server had clamped it to.
  return Math.round(Math.min(10, Math.max(1, composite)) * 10_000) / 10_000
}

// ── Discussions (.claude/rules/threads-reviews-likes.md) ─────────────────────────────────────

export type SubjectType = 'album'
export type ThreadSort = 'newest' | 'popular' | 'all'

/** What a subject reference looks like on the wire. The server derives the
 *  subject key from these — a client never sends one, or a normalisation drift
 *  silently forks the room. */
export interface SubjectRef {
  subjectType: SubjectType
  artist?: string
  album?: string
  trackId?: number
}

export interface PostAuthor {
  id: number
  name: string
  avatarUrl: string | null
  /** The author's own current score for this subject, live rather than frozen
   *  at post time. Null when they have not scored it (a reply on an artist
   *  thread from someone with no rated album by them). */
  score: number | null
}

export interface DiscussionPost {
  id: number
  parentId: number | null
  /** 'system' is the seeded Press'd post: no author, not likeable, not
   *  replyable, and always first. */
  kind: 'user' | 'system' | 'review' | 'track_note'
  body: string
  deleted: boolean
  isSpoiler: boolean
  createdAt: string | null
  editedAt: string | null
  likeCount: number
  dislikeCount: number
  replyCount: number
  /** This viewer's own vote: 1 up, -1 down, 0 none. */
  myVote: number
  /** Emoji reactions, most given first. */
  reactions: Reaction[]
  /** Users the server resolved this post's @names to (readers of the room). */
  mentions: MentionedUser[]
  author: PostAuthor | null
  canDelete: boolean
  canEdit: boolean
}

/** Someone a post @-mentions, as the composer's typeahead offers them. */
export interface MentionedUser { id: number; name: string; avatarUrl: string | null }

/** One emoji on a post: how many gave it, and whether you did. */
export interface Reaction { emoji: string; count: number; mine: boolean }

/** The quick palette the reaction picker leads with; any other emoji is a
 *  "+" away. Restates backend/reactions.py `REACTIONS`: change both. */
export const REACTIONS = ['🔥', '👍', '😭'] as const

// One emoji's shape, restating backend/reactions.py `_EMOJI` (the server's
// gate): change both. Code-point ranges rather than \p{…} so Hermes needs no
// Unicode property tables.
const PIC =
  '[\u00a9\u00ae\u203c\u2049\u2122\u2139\u2194-\u2199\u21a9\u21aa\u231a-\u23ff\u24c2\u25aa-\u25fe' +
  '\u2600-\u27bf\u2934\u2935\u2b05-\u2b55\u3030\u303d\u3297\u3299' +
  '\u{1F000}-\u{1F1E5}\u{1F200}-\u{1F3FA}\u{1F400}-\u{1FAFF}]'
const ELEM = `${PIC}[\u{1F3FB}-\u{1F3FF}]?\uFE0F?`
const EMOJI = new RegExp(
  '[\u{1F1E6}-\u{1F1FF}]{2}|[0-9#*]\uFE0F?\u20E3|\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F}' +
    `|${ELEM}(?:\u200D${ELEM})*`,
  'u',
)

/** The first emoji in what was typed (the keyboard's "+" in the reaction
 *  picker), or null when there is none. */
export function firstEmoji(text: string): string | null {
  return EMOJI.exec(text)?.[0] ?? null
}

/** The thread plus whether this viewer has earned it. `threadId` is null until
 *  someone posts — threads are created lazily. */
export interface ThreadMeta {
  subjectType: SubjectType
  subjectKey: string
  threadId: number | null
  title: string
  subtitle: string | null
  artUrl: string | null
  postCount: number
  /** Reviews standing on this record, and how many *other* people have rated
   *  it — enough for the album page to tell whether writing is joining a
   *  conversation or starting one, without pulling the thread. Album threads
   *  only; 0 for artist and track. */
  reviewCount: number
  raterCount: number
  /** Distinct people who have posted in the thread — voices, not posts. */
  participantCount: number
  lastPostAt: string | null
  canRead: boolean
  canPost: boolean
  /** 'rate_album' when locked, else null. */
  lockedReason: string | null
}

/** The record's numbers, recomputed on every read. Null for artist and track
 *  threads, and for an album nobody has rated yet. */
export interface ThreadSummary {
  meanScore: number
  raters: number
  topTrack: { title: string; score: number } | null
  /** Null when the record has one track — there is no worst of one. */
  bottomTrack: { title: string; score: number } | null
  /** Every scored track's room average, in album order. `raters` is per track —
   *  a skipped song has fewer voices than the album. */
  tracks: { title: string; score: number; trackNumber: number | null; raters: number }[]
}

export interface ThreadPage {
  threadId: number
  sort: ThreadSort
  summary: ThreadSummary | null
  posts: DiscussionPost[]
  nextCursor: string | null
}

/** A record people are actively writing about (.claude/rules/threads-reviews-likes.md).
 *  The tag booleans are decided server-side so the two clients cannot drift
 *  apart on what "controversial" means. */
/** The room's mood, decided by the server (discover.py, `_mood`): divided when
 *  scores spread a point or more, otherwise by the mean — loved ≥ 8, liked
 *  ≥ 7.25, lukewarm ≥ 6.5, hated below. */
export type HeatedMood = 'divided' | 'loved' | 'liked' | 'lukewarm' | 'hated'

export interface HeatedRecord {
  subjectKey: string
  albumName: string
  artist: string | null
  albumArtUrl: string | null
  reviewCount: number
  recentReviews: number
  raters: number
  meanScore: number | null
  spread: number
  mood: HeatedMood
  controversial: boolean
  loved: boolean
  hated: boolean
  /** False for anything imported before release dates were stored, rather than
   *  guessed from the year — see backend/routers/discover.py. */
  isNew: boolean
}

/** One row of the discussion feed, with enough of its thread to draw it. */
export interface FeedPost {
  id: number
  isReply: boolean
  /** This is a reply to something *you* wrote. Not friend-scoped — anyone who
   *  has rated the record can answer you, and hiding that would leave you
   *  looking like you ignored them. */
  toMe: boolean
  kind: DiscussionPost['kind']
  body: string
  isSpoiler: boolean
  createdAt: string | null
  likeCount: number
  dislikeCount: number
  replyCount: number
  author: PostAuthor
  thread: {
    id: number
    subjectType: SubjectType
    subjectKey: string
    title: string
    subtitle: string | null
    artUrl: string | null
  }
}

// ── Usernames ────────────────────────────────────────────────────────────────
// The rule itself is backend/usernames.py's USERNAME_RE — change both.
export const USERNAME_RE = /^[a-z0-9._]{3,20}$/

/** Typed characters the server would refuse never reach the field, so the
 *  only thing left to get wrong is length or a name already taken. */
export function cleanUsername(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9._]/g, '').slice(0, 20)
}

// ── Taste overlap (backend/routers/overlap.py) ───────────────────────────────

/** Why two people overlap. `text` is the server's sentence with every name
 *  HTML-escaped: render from the structured fields, or tokenise only the literal
 *  `<i>…</i>` in it, and never set it as HTML. The structured fields stay raw. */
export interface TasteReason {
  kind: 'agree' | 'split' | 'mixed' | 'artist' | 'genre' | 'shared'
  text: string
  subjectKey?: string
  album?: string
  artist?: string
  genre?: string
  /** On `mixed`: the record they agree on, beside `subjectKey`'s split. */
  agreeSubjectKey?: string
  agreeAlbum?: string
  /** The other person's most recent rated copy of the record the reason names. */
  albumId?: number
}

export interface OverlapAlbum {
  id: number
  name: string
  artist: string
  artUrl: string | null
}

/** `percent` is a whole number, 50 when the pair has no stored row; null only
 *  for yourself. */
export interface Overlap {
  percent: number | null
  reason: TasteReason | null
  connectingAlbumId: number | null
  connectingAlbum: OverlapAlbum | null
  /** Records you have both rated, as their copies, newest first — the first few. */
  sharedRecords: OverlapAlbum[]
  /** How many records you have both rated in all. */
  sharedCount: number
}

export interface SheetSong { title: string; score: number }

/** One row of a profile's friends list: the friend, and the viewer's taste
 *  overlap with them — null for the viewer themselves. */
export interface FriendOverlap {
  user: UserInfo
  percent: number | null
  /** Where the viewer stands with this person. */
  relationship: 'self' | 'friends' | 'sent' | 'received' | 'none'
}

export interface SheetPerson {
  user: UserInfo
  percent: number
  topSong: SheetSong | null
  bottomSong: SheetSong | null
}

export interface PeopleSheetData {
  sheetId: number
  album: OverlapAlbum
  /** Every other user who rated the record, friends included — the heading's
   *  count, not the few shown. */
  raters: number
  people: SheetPerson[]
}

export type SheetAction = 'shown' | 'add' | 'open_discussion' | 'not_now' | 'open_profile'

// ── Global search (GET /search/all) ───────────────────────────────────────────

export type SearchPerson = import('./api').UserSearchResult

export interface SearchAlbum {
  albumId: number
  name: string
  artist: string
  artUrl: string | null
  mine: boolean
  status: AlbumStatus
  yourScore: number | null
  pressdAvg: number | null
  raters: number
}

export interface SearchArtist {
  name: string
  records: number
}

export interface SearchSong {
  trackId: number
  title: string
  albumId: number
  albumName: string
  /** The cover of the copy the row points at. */
  artUrl: string | null
  artist: string
  mine: boolean
  status: AlbumStatus
}

export interface SearchResults {
  people: SearchPerson[]
  albums: SearchAlbum[]
  artists: SearchArtist[]
  songs: SearchSong[]
  bins: SearchBin[]
}

/** A bin in the one search box: Pressd's, yours, or someone's published one.
 *  `ownerless` is a published bin whose owner left ("a former Pressd member"). */
export interface SearchBin {
  slug: string
  title: string
  entryCount: number
  coverUrl: string | null
  covers: string[]
  ownerName: string | null
  ownerless: boolean
  kind: 'curated' | 'user'
}

export type SearchGroup = 'people' | 'albums' | 'artists' | 'songs' | 'bins'

/** Pressd's App Store listing: what a contact invite texts (mobile's Find
 *  friends), and web's default for "Download on the App Store" (lib/iosApp.ts). */
export const APP_STORE_URL = 'https://apps.apple.com/us/app/pressd-music-ratings/id6796907083'

/**
 * The largest size, up to `base`, at which an album title set in the display
 * face fits `lines` lines of `width` without a word broken across two (iOS and
 * browsers both split a word too wide for its line), and never below `min`
 * (past that, the caller's line clamp ellipsises). Widths are estimated per
 * character, capitals and digits wider than lowercase, and on the generous
 * side; neither the share cards nor the server can measure the font itself.
 */
export function fitTitleSize(title: string, base: number, width: number, lines: number, min = base * 0.5): number {
  const ems = (s: string) =>
    [...s].reduce((t, c) => t + (/[\s.,'’:;!|il]/.test(c) ? 0.3 : /[A-Z0-9]/.test(c) ? 0.74 : 0.58), 0)
  const longest = Math.max(0, ...title.split(/\s+/).map(ems))
  const whole = ems(title)
  // A wrapped line rarely fills its width, so the whole title gets 85% of each.
  const fit = Math.min(base, longest ? width / longest : base, whole ? (width * lines * 0.85) / whole : base)
  return Math.max(min, Math.floor(fit))
}
