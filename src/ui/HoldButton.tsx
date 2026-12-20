import { useEffect, useRef, useState, type ReactNode } from 'react'

export default function HoldButton({
  label,
  descriptionId,
  className = '',
  disabled,
  active = false,
  onHold,
  children,
}: {
  label: string
  descriptionId?: string
  className?: string
  disabled: boolean
  active?: boolean
  onHold: (pressed: boolean) => void
  children: ReactNode
}) {
  const pointer = useRef<number | null>(null)
  const [pressed, setPressed] = useState(false)
  const release = () => {
    pointer.current = null
    onHold(false)
    setPressed(false)
  }

  useEffect(() => {
    if (!disabled || !pressed) return
    pointer.current = null
    onHold(false)
    setPressed(false)
  }, [disabled, onHold, pressed])

  return (
    <button
      type="button"
      className={`hold-button ${className}`}
      disabled={disabled}
      aria-label={label}
      aria-describedby={descriptionId}
      aria-pressed={!disabled && (pressed || active)}
      onPointerDown={event => {
        if (event.button !== 0 || pointer.current !== null) return
        event.preventDefault()
        pointer.current = event.pointerId
        event.currentTarget.setPointerCapture(event.pointerId)
        onHold(true)
        setPressed(true)
      }}
      onPointerUp={event => {
        if (pointer.current === event.pointerId) release()
      }}
      onPointerCancel={event => {
        if (pointer.current === event.pointerId) release()
      }}
      onLostPointerCapture={event => {
        if (pointer.current === event.pointerId) release()
      }}
      onBlur={() => {
        if (pointer.current === null) release()
      }}
      onKeyDown={event => {
        if (event.code !== 'Space' && event.code !== 'Enter') return
        event.preventDefault()
        if (event.repeat || pointer.current !== null) return
        onHold(true)
        setPressed(true)
      }}
      onKeyUp={event => {
        if (event.code !== 'Space' && event.code !== 'Enter') return
        event.preventDefault()
        if (pointer.current === null) release()
      }}
    >
      {children}
    </button>
  )
}
