import { useEffect, useRef, useState } from 'react'
import type { ClothLab, CameraView, FlightTelemetry, Settings } from '../game/ClothLab'
import { useInstall } from '../pwa/useInstall'
import GameHUD from './GameHUD'
import PauseMenu from './PauseMenu'
import Wings from './Wings'

const initial: Settings = {
  mode: 'cape', wind: 2, windDirection: 90, gravity: 9.8, stiffness: 32,
  playing: true, standing: true, gait: 'walk', sitting: false,
}

export default function App() {
  const host = useRef<HTMLDivElement>(null)
  const lab = useRef<ClothLab | null>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [menu, setMenu] = useState(false)
  const [view, setView] = useState<CameraView>('player')
  const [night, setNight] = useState(false)
  const [muted, setMuted] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const telemetrySink = useRef<(telemetry: FlightTelemetry) => void>(() => {})
  const install = useInstall()

  useEffect(() => {
    let cancelled = false
    let game: ClothLab | null = null
    // Paint the loading UI before downloading and initializing the engine/WASM.
    void import('../game/ClothLab').then(({ ClothLab }) => {
      if (cancelled || !host.current) return
      game = new ClothLab(host.current, initial, undefined, telemetry => telemetrySink.current(telemetry), () => setMenu(true))
      lab.current = game
      setReady(true)
    }).catch(reason => {
      if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => {
      cancelled = true
      game?.dispose()
      if (lab.current === game) lab.current = null
    }
  }, [])

  useEffect(() => {
    lab.current?.update({ ...initial, playing: !menu })
    if (menu) dialog.current?.focus()
    else lab.current?.focusGame()
  }, [menu, ready])
  useEffect(() => { lab.current?.setNight(night) }, [night, ready])
  useEffect(() => { lab.current?.setMuted(muted) }, [muted, ready])
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.code === 'Escape' && !event.repeat) {
        event.preventDefault()
        setMenu(current => !current)
      }
      if (event.code === 'Tab' && dialog.current) {
        const buttons = [...dialog.current.querySelectorAll<HTMLElement>('button:not(:disabled), summary')]
        const first = buttons[0], last = buttons[buttons.length - 1]
        if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) {
          event.preventDefault(); last?.focus()
        } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog.current)) {
          event.preventDefault(); first?.focus()
        }
      }
    }
    const visibility = () => { if (document.hidden) setMenu(true) }
    const blur = () => setMenu(true)
    const syncFullscreen = () => setFullscreen(Boolean(document.fullscreenElement))
    window.addEventListener('keydown', keydown)
    window.addEventListener('blur', blur)
    document.addEventListener('visibilitychange', visibility)
    document.addEventListener('fullscreenchange', syncFullscreen)
    return () => {
      window.removeEventListener('keydown', keydown)
      window.removeEventListener('blur', blur)
      document.removeEventListener('visibilitychange', visibility)
      document.removeEventListener('fullscreenchange', syncFullscreen)
    }
  }, [])

  const resumeGame = (nextView: CameraView = view) => {
    if (nextView !== view) lab.current?.setCameraView(nextView)
    lab.current?.update({ ...initial, playing: true })
    lab.current?.focusGame()
    if (nextView === 'player' && window.matchMedia('(pointer: fine)').matches) lab.current?.lockPointer()
    setView(nextView)
    setMenu(false)
  }

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    } catch { setError('حالت تمام‌صفحه در این مرورگر در دسترس نیست.') }
  }

  const showReticle = ready && !menu && view === 'player'

  return <main className="game-shell" onContextMenuCapture={event => {
    if (event.target instanceof Element && event.target.closest('button, summary')) event.preventDefault()
  }}>
    <section className="game-world" aria-label="بازی نگهبان شهر">
      <div ref={host} className="canvas-host" />
      {showReticle && <div className="aim-reticle" aria-hidden="true" />}
      {showReticle && <div className="mouse-look-hint">برای کنترل دوربین روی صحنه کلیک کنید</div>}
    </section>

    <div className="game-interface" inert={menu || !ready}>
      <header className="game-header">
        <div className="game-brand">
          <img src={`${import.meta.env.BASE_URL}icons/icon-192.png`} width="36" height="36" alt="" />
          <strong>نگهبان شهر</strong>
        </div>
        <button className="menu-trigger" type="button" aria-label="باز کردن منوی بازی"
          aria-haspopup="dialog" aria-expanded={menu} onClick={() => setMenu(true)}>
          <span className="menu-lines" aria-hidden="true" /> منو <kbd>Esc</kbd>
        </button>
      </header>

      {view === 'city' && <button className="return-to-player" type="button" onClick={() => resumeGame('player')}>
        بازگشت به شخصیت <span aria-hidden="true">↗</span>
      </button>}

      <GameHUD lab={lab} telemetrySink={telemetrySink} active={ready && !menu} view={view} onOpenMap={() => resumeGame('city')} />
    </div>

    {ready && menu && <PauseMenu dialog={dialog} view={view} night={night} muted={muted} fullscreen={fullscreen}
      install={install} onResume={resumeGame} onNight={() => setNight(current => !current)}
      onMute={() => { lab.current?.setMuted(!muted); setMuted(!muted) }}
      onFullscreen={toggleFullscreen} onReset={() => { lab.current?.reset(); resumeGame('player') }} />}

    {!ready && <div className="game-loading" role="status">
      <Wings />
      <strong>{error ? 'بارگذاری انجام نشد' : 'در حال آماده‌سازی شهر'}</strong>
      {error && <span>{error}</span>}
    </div>}
    {ready && error && <button type="button" className="game-notice" onClick={() => setError('')}>{error} ×</button>}
  </main>
}
