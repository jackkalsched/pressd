// The heart and its count, for every like (LikeButton in the feeds, VoteButtons
// in a thread). A like sends three arcs out from each side of the heart, like
// sound waves, while the heart pops and the new count rolls up into place.
// Only a tap plays it (`pulse` goes up), never a refetch's new numbers, and an
// unlike just changes the number. Still under Reduce Motion.
import { useEffect, useState } from 'react'
import { Animated, Easing, StyleSheet, View, type StyleProp, type TextStyle } from 'react-native'
import { useReducedMotion } from 'react-native-reanimated'
import Svg, { Path } from 'react-native-svg'
import { Heart } from 'lucide-react-native'
import { NUM_SCALE_CAP } from '../theme/tokens'

const ARCS = 3

/** One arc of a wave, centred on the heart: `side` 1 opens right, -1 left. */
function arcPath(side: 1 | -1, r: number, c: number) {
  const a = 0.62
  const x = c + side * r * Math.cos(a)
  return `M${x} ${c - r * Math.sin(a)} A${r} ${r} 0 0 ${side > 0 ? 1 : 0} ${x} ${c + r * Math.sin(a)}`
}

export default function WaveHeart({
  liked, count, pulse, size, color, idle, textStyle,
}: {
  liked: boolean
  count: number
  /** Goes up on each tap that likes. */
  pulse: number
  size: number
  /** The liked colour, for the heart, the waves and the count. */
  color: string
  /** The heart's outline while not liked. */
  idle: string
  textStyle: StyleProp<TextStyle>
}) {
  const reduce = useReducedMotion()
  const [pop] = useState(() => new Animated.Value(1))
  const [waves] = useState(() => Array.from({ length: ARCS }, () => new Animated.Value(0)))
  const [roll] = useState(() => new Animated.Value(1))
  // The number rolling out, while it does.
  const [from, setFrom] = useState<number | null>(null)
  const [last, setLast] = useState({ pulse, count })

  if (last.pulse !== pulse) {
    setLast({ pulse, count })
    if (!reduce) setFrom(last.count)
  } else if (last.count !== count) {
    setLast({ pulse, count })
  }

  useEffect(() => {
    if (pulse === 0 || reduce) return
    pop.setValue(0.8)
    Animated.spring(pop, { toValue: 1, friction: 3.2, tension: 180, useNativeDriver: true }).start()
    waves.forEach((w) => w.setValue(0))
    Animated.stagger(110, waves.map((w) =>
      Animated.timing(w, { toValue: 1, duration: 520, easing: Easing.out(Easing.quad), useNativeDriver: true }),
    )).start()
    roll.setValue(0)
    Animated.timing(roll, { toValue: 1, duration: 300, easing: Easing.out(Easing.cubic), useNativeDriver: true })
      .start(({ finished }) => { if (finished) setFrom(null) })
  }, [pulse, reduce, pop, waves, roll])

  // The waves' box: the heart in the middle, room for the outer arc either side.
  const box = size * 3
  const c = box / 2
  const line = Math.round(size * 1.15)
  const tint = liked ? color : undefined

  return (
    <>
      <View style={{ width: size, height: size }}>
        <View pointerEvents="none" style={[styles.waves, { width: box, height: box, left: (size - box) / 2, top: (size - box) / 2 }]}>
          {waves.map((w, i) =>
            ([-1, 1] as const).map((side) => (
              <Animated.View
                key={`${i}${side}`}
                style={[
                  StyleSheet.absoluteFill,
                  {
                    opacity: w.interpolate({ inputRange: [0, 0.3, 1], outputRange: [0, 0.95, 0] }),
                    transform: [{ translateX: w.interpolate({ inputRange: [0, 1], outputRange: [0, side * size * 0.25] }) }],
                  },
                ]}
              >
                <Svg width={box} height={box}>
                  <Path d={arcPath(side, size * 0.62 + i * size * 0.26, c)} stroke={color} strokeWidth={1.6} strokeLinecap="round" fill="none" />
                </Svg>
              </Animated.View>
            )),
          )}
        </View>
        <Animated.View style={{ transform: [{ scale: pop }] }}>
          <Heart size={size} color={liked ? color : idle} fill={liked ? color : 'transparent'} />
        </Animated.View>
      </View>
      <View style={{ height: line, overflow: 'hidden' }}>
        <Animated.Text
          style={[textStyle, { lineHeight: line }, tint && { color: tint }, from != null && {
            transform: [{ translateY: roll.interpolate({ inputRange: [0, 1], outputRange: [line, 0] }) }],
          }]}
          numberOfLines={1}
          maxFontSizeMultiplier={NUM_SCALE_CAP}
        >
          {count}
        </Animated.Text>
        {from != null && (
          <Animated.Text
            style={[textStyle, styles.out, { lineHeight: line }, tint && { color: tint }, {
              transform: [{ translateY: roll.interpolate({ inputRange: [0, 1], outputRange: [0, -line] }) }],
            }]}
            numberOfLines={1}
            maxFontSizeMultiplier={NUM_SCALE_CAP}
          >
            {from}
          </Animated.Text>
        )}
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  waves: { position: 'absolute' },
  out: { position: 'absolute', left: 0, top: 0 },
})
