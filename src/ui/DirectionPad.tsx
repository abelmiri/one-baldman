import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'
import type { ClothLab } from '../game/ClothLab'

const directions = [
  ['forward', 'جلو', 0, -1],
  ['right', 'راست', 1, 0],
  ['backward', 'عقب', 0, 1],
  ['left', 'چپ', -1, 0],
] as const
// The engine combines cardinal inputs into eight movement directions.
const sectors = Array.from({ length: 8 }, (_, index) => {
  const angle = (index * Math.PI) / 4
  return { x: Math.round(Math.cos(angle)), y: Math.round(Math.sin(angle)) }
})
const neutral = { x: 0, y: 0 }

export default function DirectionPad({ lab, disabled }: { lab: RefObject<ClothLab | null>; disabled: boolean }) {
  const pointer = useRef<number | null>(null)
  const [offset, setOffset] = useState(neutral)

  useEffect(() => {
    if (disabled) {
      pointer.current = null
      setOffset(neutral)
    }
  }, [disabled])

  useEffect(() => {
    const game = lab.current
    if (!game || disabled) return
    const held = directions.filter(([, , x, y]) => x * offset.x + y * offset.y > 0)
    for (const [direction] of held) game.setTouchDirection(direction, true)
    return () => {
      for (const [direction] of held) game.setTouchDirection(direction, false)
    }
  }, [lab, disabled, offset])

  function move(event: PointerEvent<HTMLDivElement>) {
    if (pointer.current !== event.pointerId) return
    const rect = event.currentTarget.getBoundingClientRect()
    const x = event.clientX - rect.left - rect.width / 2
    const y = event.clientY - rect.top - rect.height / 2
    const sector = Math.round(Math.atan2(y, x) / (Math.PI / 4))
    setOffset(Math.hypot(x, y) < rect.width * 0.1 ? neutral : sectors[(sector + 8) % 8])
  }
  function stop(event: PointerEvent<HTMLDivElement>) {
    if (pointer.current !== event.pointerId) return
    pointer.current = null
    setOffset(neutral)
  }

  const travel = 80 / (Math.hypot(offset.x, offset.y) || 1)
  return (
    <div
      className="touch-movement"
      role="group"
      aria-label="کنترل جهت حرکت"
      onPointerDown={event => {
        if (disabled || pointer.current !== null || event.button !== 0) return
        event.preventDefault()
        pointer.current = event.pointerId
        event.currentTarget.setPointerCapture(event.pointerId)
        move(event)
      }}
      onPointerMove={move}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
    >
      {directions.map(([direction, label, x, y], i) => (
        <button
          key={direction}
          type="button"
          disabled={disabled}
          aria-label={`حرکت به ${label}`}
          aria-pressed={x * offset.x + y * offset.y > 0}
          style={{ transform: `rotate(${i * 90}deg)` }}
          onKeyDown={event => {
            if (event.code === 'Space' || event.code === 'Enter') setOffset({ x, y })
          }}
          onKeyUp={() => setOffset(neutral)}
          onBlur={() => setOffset(neutral)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M5 15 12 8 19 15" />
          </svg>
        </button>
      ))}
      <span style={{ transform: `translate(${offset.x * travel}%, ${offset.y * travel}%)` }} />
    </div>
  )
}
