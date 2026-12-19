// @-mentions in a thread (backend/mentions.py): a post's resolved @names drawn
// as profile links, and the composer's typeahead. Mirror of web's
// components/Mentions.tsx and hooks/useMentionPicker.tsx; the parsing lives once
// in shared/src/mentions.ts.
import { useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, type NativeSyntheticEvent, type TextInputSelectionChangeEventData } from 'react-native'
import { useQuery } from '@tanstack/react-query'
import { activeMention, insertMention, splitMentions } from '@pressd/shared/mentions'
import type { MentionedUser } from '@pressd/shared/types'
import { fetchMentionable } from '../lib/api'
import { useOpenProfile } from '../lib/useOpenProfile'
import * as haptics from '../lib/haptics'
import Avatar from './Avatar'
import { colors, fonts, radii, spacing } from '../theme/tokens'

/** A post's body, its resolved @names tappable (nested Text, so the body's own
 *  style, long-press and wrapping carry through). */
export function MentionText({ body, mentions }: { body: string; mentions: MentionedUser[] }) {
  const openProfile = useOpenProfile()
  return (
    <>
      {splitMentions(body, mentions).map((part, i) =>
        part.user ? (
          <Text key={i} style={styles.link} onPress={() => openProfile(part.user!.id)} suppressHighlighting>
            {part.text}
          </Text>
        ) : (
          part.text
        ),
      )}
    </>
  )
}

/** The typeahead's state for one TextInput: give `onSelectionChange` to the
 *  input and draw `list` above it.
 *  shortcut: the picked name goes in, but the caret isn't moved after it (RN's
 *  controlled `selection` fights typing on iOS); iOS leaves it at the end of the
 *  changed text, which is where it was in nearly every case. */
export function useMentionPicker(threadId: number | null, text: string, setText: (t: string) => void) {
  const [caret, setCaret] = useState(0)
  // While typing, the change event lands before the selection one, so a caret
  // past the text means "the end" until the selection catches up.
  const at = Math.min(caret, text.length)
  const mention = activeMention(text, at)
  const { data: users = [] } = useQuery({
    queryKey: ['mentionable', threadId, mention?.query],
    queryFn: () => fetchMentionable(threadId!, mention!.query),
    enabled: threadId != null && mention != null,
    staleTime: 30_000,
  })

  const onSelectionChange = (e: NativeSyntheticEvent<TextInputSelectionChangeEventData>) =>
    setCaret(e.nativeEvent.selection.end)

  function choose(user: MentionedUser) {
    if (!mention) return
    haptics.selection()
    const next = insertMention(text, mention.start, at, user.name)
    setText(next.text)
    setCaret(next.caret)
  }

  const list = mention && users.length > 0 ? (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="always"
      contentContainerStyle={styles.row}
    >
      {users.map((u) => (
        <Pressable key={u.id} onPress={() => choose(u)} style={styles.chip} accessibilityLabel={`Mention ${u.name}`}>
          <Avatar name={u.name} avatarUrl={u.avatarUrl} size={20} />
          <Text style={styles.chipName} numberOfLines={1}>{u.name}</Text>
        </Pressable>
      ))}
    </ScrollView>
  ) : null

  return { list, onSelectionChange }
}

const styles = StyleSheet.create({
  link: { fontFamily: fonts.bodySemiBold, color: colors.green },
  row: { gap: spacing.sm },
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: 180,
    paddingLeft: 4, paddingRight: spacing.md, paddingVertical: 4,
    borderRadius: radii.lg, backgroundColor: colors.inset,
  },
  chipName: { fontFamily: fonts.bodySemiBold, fontSize: 13, color: colors.ink, flexShrink: 1 },
})
