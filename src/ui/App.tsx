import { useCallback, useEffect, useRef, useState } from 'react'
import type { ClothLab } from '../game/ClothLab'
import type { CameraView, FlightTelemetry, Settings } from '../game/GameTypes'
import { registerServiceWorker } from '../pwa/registerServiceWorker'
import { useInstall } from '../pwa/useInstall'
import GameHUD from './GameHUD'
import PauseMenu from './PauseMenu'
import StartScreen from './StartScreen'

const initial: Settings = {
  mode: 'cape',
  wind: 15,
  windDirection: 218,
  gravity: 9.8,
  stiffness: 32,
  playing: true,
  standing: true,
  gait: 'walk',
  sitting: false,
}
const pausedSettings: Settings = { ...initial, playing: false }
type Phase = 'title' | 'loading' | 'playing' | 'paused'

export default function App() {
  const host = useRef<HTMLDivElement>(null)
  const lab = useRef<ClothLab | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const telemetrySink = useRef<((telemetry: FlightTelemetry) => void) | null>(null)
  const [phase, setPhase] = useState<Phase>('title')
  const [loadError, setLoadError] = useState('')
  const [fullscreenError, setFullscreenError] = useState('')
  const [view, setView] = useState<CameraView>('player')
  const [night, setNight] = useState(false)
  const [muted, setMuted] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const install = useInstall()
  const playing = phase === 'playing'
  const paused = phase === 'paused'
  const started = playing || paused

  useEffect(
    () => () => {
      lab.current?.dispose()
      lab.current = null
    },
    [],
  )
  useEffect(() => {
    if (playing) lab.current?.focusGame()
  }, [playing])
  useEffect(() => {
    if (started) lab.current?.setNight(night)
  }, [night, started])
  useEffect(() => {
    if (started) lab.current?.setMuted(muted)
  }, [muted, started])
  useEffect(() => {
    const sync = () => setFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])

  const pauseGame = useCallback(() => {
    lab.current?.update(pausedSettings)
    setPhase('paused')
  }, [])

  useEffect(() => {
    if (!playing) return
    const keydown = (event: KeyboardEvent) => {
      if (event.code !== 'Escape' || event.repeat || event.defaultPrevented) return
      event.preventDefault()
      pauseGame()
    }
    const visibility = () => {
      if (document.hidden) pauseGame()
    }
    window.addEventListener('keydown', keydown)
    window.addEventListener('blur', pauseGame)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      window.removeEventListener('keydown', keydown)
      window.removeEventListener('blur', pauseGame)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [pauseGame, playing])

  const startGame = async () => {
    setPhase('loading')
    try {
      const { ClothLab } = await import('../game/ClothLab')
      if (!host.current) return
      const active = !document.hidden && document.hasFocus()
      lab.current = new ClothLab(
        host.current,
        active ? initial : pausedSettings,
        telemetry => telemetrySink.current?.(telemetry),
        pauseGame,
      )
      setPhase(active ? 'playing' : 'paused')
      registerServiceWorker()
    } catch (reason) {
      console.error('Game initialization failed:', reason)
      setLoadError('بازی بارگیری نشد. اتصال اینترنت و پشتیبانی مرورگر از WebGL 2 را بررسی کن.')
      setPhase('title')
    }
  }

  const resumeGame = (nextView: CameraView = view) => {
    const game = lab.current
    if (!game) return
    dialog.current?.close()
    if (nextView !== view) game.setCameraView(nextView)
    if (paused) game.update(initial)
    if (nextView === 'player' && window.matchMedia('(pointer: fine)').matches) game.lockPointer()
    else game.focusGame()
    setView(nextView)
    setPhase('playing')
  }

  const toggleFullscreen = async () => {
    setFullscreenError('')
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    } catch {
      setFullscreenError('حالت تمام‌صفحه در این مرورگر در دسترس نیست.')
    }
  }

  const settings = {
    night,
    muted,
    fullscreen,
    fullscreenError,
    install,
    onFullscreen: toggleFullscreen,
    onNight: () => setNight(current => !current),
    onMute: () => setMuted(current => !current),
  }
  const showReticle = playing && view === 'player'

  return (
    <main
      className="game-shell"
      onContextMenuCapture={event => {
        if (event.target instanceof Element && event.target.closest('button, summary')) event.preventDefault()
      }}
    >
      <section className="game-world" aria-label="بازی کچل‌من" inert={!started}>
        <div ref={host} className="canvas-host" />
        {showReticle && <div className="aim-reticle" aria-hidden="true" />}
        {showReticle && <div className="mouse-look-hint">برای کنترل دوربین روی صحنه کلیک کنید</div>}
      </section>

      {!started && (
        <StartScreen loading={phase === 'loading'} error={loadError} settings={settings} onStart={startGame} />
      )}

      {started && (
        <div className="game-interface" inert={paused}>
          <header className="game-header">
            <div className="game-brand">
              <img src={`${import.meta.env.BASE_URL}favicon.svg`} width="34" height="34" alt="" />
              <strong>کچل‌من</strong>
            </div>
            <button
              className="menu-trigger"
              type="button"
              aria-label="باز کردن منوی بازی"
              aria-haspopup="dialog"
              aria-expanded={paused}
              onClick={pauseGame}
            >
              <span className="menu-lines" aria-hidden="true" /> منو <kbd>Esc</kbd>
            </button>
          </header>

          {view === 'city' && (
            <button className="return-to-player" type="button" onClick={() => resumeGame('player')}>
              بازگشت به شخصیت <span aria-hidden="true">↗</span>
            </button>
          )}

          <GameHUD
            lab={lab}
            telemetrySink={telemetrySink}
            active={playing}
            view={view}
            onOpenMap={() => resumeGame('city')}
          />
        </div>
      )}

      {paused && (
        <PauseMenu
          dialog={dialog}
          view={view}
          settings={settings}
          onResume={resumeGame}
          onReset={() => {
            lab.current?.reset()
            resumeGame('player')
          }}
        />
      )}
    </main>
  )
}
