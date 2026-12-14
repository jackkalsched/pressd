// A review's emoji reactions, beside its heart (December 2026, Jack's request):
// the emojis given so far as chips — tap one to add yours or take it back — and
// a smiley that opens the quick palette (`REACTIONS`) as a pill floating over
// the row: five at a time, the rest a swipe to the right, then a "+" that brings
// up the keyboard for any emoji (the first one typed is given; switching to the
// emoji keyboard is the user's globe key, since RN can't ask iOS for it). The
// heart is still the like; a reaction orders nothing (backend/reactions.py). Mirror of
// frontend/src/components/ReactionBar.tsx.
//
// Optimistic, as the heart is: the chip moves on tap and the server's answer
// replaces the guess; a failed write puts it back.
import { useEffect, useRef, useState } from 'react'
import { Animated, Easing, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native'
import { Plus, SmilePlus } from 'lucide-react-native'
import { REACTIONS, firstEmoji, type Reaction } from '@pressd/shared/types'
import { reactToPost } from '../lib/api'
import * as haptics from '../lib/haptics'
import { colors, fonts, radii, spacing, NUM_SCALE_CAP, useColors } from '../theme/tokens'

const CELL = 42
// The card shows five; the rest of the palette slides in from the right.
const VISIBLE = 5

function toggled(list: Reaction[], emoji: string): Reaction[] {
  const at = list.find((r) => r.emoji === emoji)
  if (!at) return [...list, { emoji, count: 1, mine: true }]
  if (at.mine) {
    return at.count <= 1
      ? list.filter((r) => r !== at)
      : list.map((r) => (r === at ? { ...r, count: r.count - 1, mine: false } : r))
  }
  return list.map((r) => (r === at ? { ...r, count: r.count + 1, mine: true } : r))
}

function Chip({ reaction, onPress }: { reaction: Reaction; onPress: () => void }) {
  const tc = useColors()
  const [pop] = useState(() => new Animated.Value(1))
  const [was, setWas] = useState(reaction.mine)
  if (was !== reaction.mine) {
    setWas(reaction.mine)
    if (reaction.mine) {
      pop.setValue(0.7)
      Animated.spring(pop, { toValue: 1, friction: 3.5, tension: 200, useNativeDriver: true }).start()
    }
  }
  return (
    <Pressable
      onPress={onPress}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={`${reaction.emoji} ${reaction.count}${reaction.mine ? ', yours' : ''}`}
      accessibilityState={{ selected: reaction.mine }}
    >
      <Animated.View
        style={[
          styles.chip,
          { borderColor: reaction.mine ? tc.green : tc.border, transform: [{ scale: pop }] },
          reaction.mine && styles.chipMine,
        ]}
      >
        <Text style={styles.chipEmoji} maxFontSizeMultiplier={NUM_SCALE_CAP}>{reaction.emoji}</Text>
        <Text style={[styles.chipCount, reaction.mine && styles.chipCountMine]} maxFontSizeMultiplier={NUM_SCALE_CAP}>
          {reaction.count}
        </Text>
      </Animated.View>
    </Pressable>
  )
}

export default function ReactionBar({
  postId,
  reactions,
  max,
}: {
  postId: number
  reactions: Reaction[]
  /** Chips shown before the rest fold into "+N" (the feeds' tight rows). */
  max?: number
}) {
  const tc = useColors()
  const { width: screenW } = useWindowDimensions()
  const [list, setList] = useState(reactions)
  const [seen, setSeen] = useState(reactions)
  if (seen !== reactions) {
    setSeen(reactions)
    setList(reactions)
  }

  const anchor = useRef<View>(null)
  const [at, setAt] = useState<{ x: number; y: number; h: number } | null>(null)
  const [typing, setTyping] = useState(false)
  const close = () => { setAt(null); setTyping(false) }
  const [appear] = useState(() => new Animated.Value(0))
  useEffect(() => {
    if (!at) return
    appear.setValue(0)
    Animated.timing(appear, { toValue: 1, duration: 160, easing: Easing.out(Easing.back(1.6)), useNativeDriver: true }).start()
  }, [at, appear])

  async function react(emoji: string) {
    const before = list
    setList(toggled(list, emoji))
    haptics.light()
    try {
      setList(await reactToPost(postId, emoji))
    } catch {
      setList(before)
    }
  }

  const openPicker = () => {
    haptics.selection()
    anchor.current?.measureInWindow((x, y, _w, h) => setAt({ x, y, h }))
  }

  const shown = max != null ? list.slice(0, max) : list
  const folded = list.length - shown.length
  const cardW = CELL * VISIBLE + spacing.sm * 2
  const cardH = CELL + spacing.sm * 2
  // Above the button, unless that runs off the top of the screen; while typing,
  // near the top so the keyboard can't cover it.
  const top = typing ? 110 : at ? (at.y - cardH - 6 > 60 ? at.y - cardH - 6 : at.y + at.h + 6) : 0
  const left = at ? Math.max(spacing.md, Math.min(at.x - cardW / 2, screenW - cardW - spacing.md)) : 0

  return (
    <View style={styles.row}>
      {shown.map((r) => <Chip key={r.emoji} reaction={r} onPress={() => react(r.emoji)} />)}
      {folded > 0 && <Text style={styles.folded}>+{folded}</Text>}
      <Pressable
        ref={anchor}
        onPress={openPicker}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Add a reaction"
        style={({ pressed }) => [styles.add, pressed && { opacity: 0.5 }]}
      >
        <SmilePlus size={16} color={tc.inkTertiary} />
      </Pressable>

      <Modal visible={!!at} transparent animationType="none" onRequestClose={close}>
        <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityLabel="Close" />
        <Animated.View
          style={[
            styles.card,
            { top, left, width: cardW, borderColor: tc.border, opacity: appear, transform: [{ scale: appear.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1] }) }] },
          ]}
        >
          {typing ? (
            <TextInput
              autoFocus
              placeholder="Any emoji"
              placeholderTextColor={tc.inkTertiary}
              maxFontSizeMultiplier={NUM_SCALE_CAP}
              autoCorrect={false}
              spellCheck={false}
              value=""
              onChangeText={(t) => {
                const e = firstEmoji(t)
                if (e) { close(); react(e) }
              }}
              accessibilityLabel="Type any emoji"
              style={[styles.typeIn, { color: tc.ink }]}
            />
          ) : (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} snapToInterval={CELL} decelerationRate="fast">
          {REACTIONS.map((emoji) => {
            const mine = list.some((r) => r.emoji === emoji && r.mine)
            return (
              <Pressable
                key={emoji}
                onPress={() => { close(); react(emoji) }}
                accessibilityRole="button"
                accessibilityLabel={mine ? `Take back ${emoji}` : `React ${emoji}`}
                style={({ pressed }) => [styles.cell, mine && styles.cellMine, pressed && { transform: [{ scale: 1.12 }] }]}
              >
                <Text style={styles.cellEmoji} maxFontSizeMultiplier={NUM_SCALE_CAP}>{emoji}</Text>
              </Pressable>
            )
          })}
            <Pressable
              onPress={() => { haptics.selection(); setTyping(true) }}
              accessibilityRole="button"
              accessibilityLabel="Any emoji"
              style={({ pressed }) => [styles.cell, pressed && { opacity: 0.5 }]}
            >
              <Plus size={20} color={tc.inkSecondary} />
            </Pressable>
          </ScrollView>
          )}
        </Animated.View>
      </Modal>
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  chip: {
    flexDirection: 'row', alignItems: 'center', gap: 3,
    paddingHorizontal: 7, height: 24, borderRadius: radii.pill, borderWidth: 1,
  },
  chipMine: { backgroundColor: colors.greenSoft },
  chipEmoji: { fontSize: 13 },
  chipCount: { fontFamily: fonts.bodyMedium, fontSize: 11.5, color: colors.inkSecondary },
  chipCountMine: { color: colors.green },
  folded: { fontFamily: fonts.bodyMedium, fontSize: 11.5, color: colors.inkTertiary },
  add: { paddingVertical: 4, paddingHorizontal: 2 },
  card: {
    position: 'absolute', padding: spacing.sm, borderRadius: radii.pill, borderWidth: StyleSheet.hairlineWidth, backgroundColor: colors.raised,
    shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 16, shadowOffset: { width: 0, height: 6 },
  },
  cell: { width: CELL, height: CELL, alignItems: 'center', justifyContent: 'center', borderRadius: CELL / 2 },
  cellMine: { backgroundColor: colors.greenSoft },
  cellEmoji: { fontSize: 24 },
  typeIn: { height: CELL, paddingHorizontal: spacing.md, fontFamily: fonts.body, fontSize: 17 },
})
