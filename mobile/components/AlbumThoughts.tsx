// The line under the rating button that leads into a record's discussion.
//
// Two jobs, because from the reader's side they are one: on your own rated copy
// with no review written it invites you to write one, and otherwise it takes
// you to what everyone else said — locked until you've rated the record, as the
// thread requires. Someone else's copy never offers a review: theirs isn't
// yours to write, and you can't review a record you haven't finished.
// Locked, it is still a way in: the room's top three reviews sit above it,
// clipped on the server and read-only (discussions.thread_preview), and the row
// opens the thread, whose locked page shows them again over Rate now.
// .claude/rules/threads-reviews-likes.md
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useRouter } from 'expo-router'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, Lock, MessageCircle, MessageCirclePlus } from 'lucide-react-native'
import { fetchThreadPreview, resolveThread } from '../lib/api'
import { useOpenProfile } from '../lib/useOpenProfile'
import { threadKey } from '../lib/refresh'
import { colors, fonts, spacing, NUM_SCALE_CAP, scoreColor, useColors } from '../theme/tokens'
import Avatar from './Avatar'
import { MentionText } from './Mentions'

export default function AlbumThoughts({
  album,
  artist,
  hasReview,
  canWriteReview,
  onWriteReview,
  lead,
}: {
  /** Someone else's copy with a review: their review, first, as a preview —
   *  tapped, it opens in full. The room's previews leave that person out. */
  lead?: { author: { id: number; name: string; avatarUrl?: string | null }; score: number | null; body: string }
  album: string
  artist: string
  hasReview: boolean
  /** Your own copy, rated: the one place a review can be written from here. */
  canWriteReview: boolean
  onWriteReview: () => void
}) {
  const tc = useColors()
  const router = useRouter()
  const openProfile = useOpenProfile()
  const { data: meta } = useQuery({
    queryKey: threadKey('album', artist, album),
    queryFn: () => resolveThread({ subjectType: 'album', artist, album }),
    // A thread is a nicety on this page; a failure should leave the album
    // readable rather than retrying at it.
    retry: false,
  })

  const canRead = !!meta?.canRead
  const people = meta?.participantCount ?? 0
  const offerReview = canWriteReview && !hasReview
  const locked = !offerReview && !canRead

  // Shares the thread page's key, so opening the room after this is instant.
  const { data: preview } = useQuery({
    queryKey: ['threadPreview', 'album', artist, album],
    queryFn: () => fetchThreadPreview({ subjectType: 'album', artist, album }),
    enabled: !!meta && locked,
    retry: false,
  })
  const previews = locked ? (preview?.posts ?? []).filter((p) => p.author.id !== lead?.author.id).slice(0, 3) : []
  const [leadOpen, setLeadOpen] = useState(false)
  const openThread = () =>
    router.push({
      pathname: '/thread/[subject]',
      params: { subject: 'album', artist, album, title: album },
    })

  const label = offerReview
    ? 'Write a review!'
    : locked
      ? 'Finish rating to discuss'
      : people > 0
        ? `${people} ${people === 1 ? 'presser' : 'pressers'} weighed in`
        : 'Be the first to weigh in'

  return (
    <>
      {(lead || previews.length > 0) && <View style={styles.previewsGap} />}
      {lead && (
        <Pressable
          onPress={() => setLeadOpen((v) => !v)}
          style={({ pressed }) => [styles.preview, { borderColor: tc.border }, pressed && { opacity: 0.6 }]}
          accessibilityRole="button"
          accessibilityHint={leadOpen ? 'Shows less' : 'Shows the whole review'}
        >
          <View style={styles.previewHead}>
            <Pressable
              onPress={() => openProfile(lead.author.id)}
              hitSlop={6}
              style={styles.previewWho}
              accessibilityRole="link"
              accessibilityLabel={`View ${lead.author.name}'s profile`}
            >
              <Avatar name={lead.author.name} avatarUrl={lead.author.avatarUrl} size={22} />
              <Text style={styles.previewAuthor} numberOfLines={1}>{lead.author.name}</Text>
            </Pressable>
            {lead.score != null && (
              <Text style={[styles.previewScore, { color: scoreColor(lead.score) }]} maxFontSizeMultiplier={NUM_SCALE_CAP}>
                {lead.score.toFixed(2)}
              </Text>
            )}
          </View>
          <Text style={styles.previewBody} numberOfLines={leadOpen ? undefined : 3}>{lead.body}</Text>
        </Pressable>
      )}
      {previews.map((p) => (
        <Pressable
          key={p.id}
          onPress={openThread}
          style={({ pressed }) => [styles.preview, { borderColor: tc.border }, pressed && { opacity: 0.6 }]}
        >
          <View style={styles.previewHead}>
            {/* The face and name open their profile; the rest of the card, the room. */}
            <Pressable
              onPress={() => openProfile(p.author.id)}
              hitSlop={6}
              style={styles.previewWho}
              accessibilityRole="link"
              accessibilityLabel={`View ${p.author.name}'s profile`}
            >
              <Avatar name={p.author.name} avatarUrl={p.author.avatarUrl} size={22} />
              <Text style={styles.previewAuthor} numberOfLines={1}>{p.author.name}</Text>
            </Pressable>
            {p.author.score != null && (
              <Text style={[styles.previewScore, { color: scoreColor(p.author.score) }]} maxFontSizeMultiplier={NUM_SCALE_CAP}>
                {p.author.score.toFixed(2)}
              </Text>
            )}
          </View>
          <Text style={styles.previewBody} numberOfLines={3}><MentionText body={p.body} mentions={p.mentions} /></Text>
        </Pressable>
      ))}
      <Pressable
        onPress={() => {
          if (offerReview) return onWriteReview()
          openThread()
        }}
        style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}
      >
        {locked ? (
          <Lock size={16} color={tc.inkMuted} />
        ) : !offerReview ? (
          <MessageCircle size={17} color={tc.green} />
        ) : (
          // Not a pencil: the rating button directly above already uses one, and
          // two identical icons stacked read as the same action twice. This row
          // is always about the conversation, so it keeps to that family.
          <MessageCirclePlus size={17} color={tc.green} />
        )}
        <Text style={[styles.label, locked && styles.labelLocked]} numberOfLines={1}>
          {label}
        </Text>
        <View style={{ flex: 1 }} />
        <ChevronRight size={18} color={locked ? tc.inkMuted : tc.green} />
      </Pressable>
    </>
  )
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
    marginTop: spacing.sm,
  },
  label: { fontFamily: fonts.bodySemiBold, fontSize: 16, color: colors.green },
  labelLocked: { color: colors.inkMuted },
  // Room between the buttons above and the first review.
  previewsGap: { height: spacing.lg },
  preview: { paddingVertical: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth },
  previewHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: 6 },
  previewWho: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  previewAuthor: { flexShrink: 1, minWidth: 0, fontFamily: fonts.bodySemiBold, fontSize: 14, color: colors.ink },
  previewScore: { fontFamily: fonts.display, fontSize: 15 },
  previewBody: { fontFamily: fonts.body, fontSize: 14, color: colors.inkSecondary, lineHeight: 20 },
})
