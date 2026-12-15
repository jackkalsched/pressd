// Every clip player on the rating screen (components/SongScorer.tsx), so rating
// a song can silence it before the next track slides in.
export const CLIPS = new Set<HTMLAudioElement>()
export function stopClips() {
  CLIPS.forEach((a) => a.pause())
}
