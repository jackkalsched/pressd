// A Pressable whose album cover sinks while held and springs back past full size on release
// (For You's press feedback, Jack's pick "squish and pop"). The cover, not the whole row, moves:
// wrap it in <Pop>; anything outside a PopPressable renders still.
import { createContext, useContext, useState, type ReactNode } from 'react'
import { Animated, Pressable, type PressableProps } from 'react-native'
import { light } from '../lib/haptics'

const PopScale = createContext<Animated.Value | null>(null)

export default function PopPressable({ onPressIn, onPressOut, onPress, ...rest }: PressableProps) {
  const [scale] = useState(() => new Animated.Value(1))
  return (
    <PopScale.Provider value={scale}>
      <Pressable
        {...rest}
        onPressIn={(e) => {
          Animated.timing(scale, { toValue: 0.94, duration: 110, useNativeDriver: true }).start()
          onPressIn?.(e)
        }}
        onPressOut={(e) => {
          // Low friction overshoots to about 1.05 before settling: the "pop".
          Animated.spring(scale, { toValue: 1, friction: 4, tension: 180, useNativeDriver: true }).start()
          onPressOut?.(e)
        }}
        // The tick on a real tap only: a press cancelled by scrolling still springs back, silently.
        onPress={onPress && ((e) => { light(); onPress(e) })}
      />
    </PopScale.Provider>
  )
}

export function Pop({ children }: { children: ReactNode }) {
  const scale = useContext(PopScale)
  if (!scale) return <>{children}</>
  return <Animated.View style={{ transform: [{ scale }] }}>{children}</Animated.View>
}
