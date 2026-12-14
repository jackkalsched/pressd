// A track's 30-second preview, for the rating screen's listen button
// (components/SongScorer.tsx). Asked of the iTunes Search API straight from the
// phone, on the first press only: no key, Apple's CDN serves the clip, and each
// phone's requests count against its own rate limit rather than the server's
// one address. Matched on the track title key (normalizeTrackTitle, the one the
// backend uses), preferring the same artist and then the same album.
// shortcut: a title search, not the exact recording; key on the track's
// iTunes id once the catalog lookup stores one per song.
import { normalizeTitle, normalizeTrackTitle } from '@pressd/shared/albumSearch'

interface ItunesSong {
  trackName?: string
  artistName?: string
  collectionName?: string
  previewUrl?: string
}

/** The best preview among search results, or null when none is this song. */
export function pickClip(results: ItunesSong[], title: string, artist: string, album: string): string | null {
  const want = normalizeTrackTitle(title)
  const who = normalizeTitle(artist)
  const rec = normalizeTitle(album)
  const same = results.filter((r) => r.previewUrl && normalizeTrackTitle(r.trackName ?? '') === want)
  const byArtist = same.filter((r) => {
    const a = normalizeTitle(r.artistName ?? '')
    return a.includes(who) || who.includes(a)
  })
  const best = byArtist.find((r) => normalizeTitle(r.collectionName ?? '') === rec) ?? byArtist[0]
  return best?.previewUrl ?? null
}

const cache = new Map<string, Promise<string | null>>()

/** The clip's address, looked up once per song per launch; null when iTunes
 *  has none or can't be reached. */
export function fetchClipUrl(title: string, artist: string, album: string): Promise<string | null> {
  const key = `${title}|${artist}|${album}`
  let hit = cache.get(key)
  if (!hit) {
    const term = encodeURIComponent(`${title} ${artist}`)
    hit = fetch(`https://itunes.apple.com/search?term=${term}&entity=song&limit=15`)
      .then((r) => (r.ok ? r.json() : { results: [] }))
      .then((j: { results?: ItunesSong[] }) => pickClip(j.results ?? [], title, artist, album))
      .catch(() => {
        cache.delete(key) // a dropped connection shouldn't stick for the session
        return null
      })
    cache.set(key, hit)
  }
  return hit
}
