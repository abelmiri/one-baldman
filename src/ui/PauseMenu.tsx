import { useEffect, type RefObject } from 'react'
import type { CameraView } from '../game/GameTypes'
import { ControlsGuide, SettingsMenu, type MenuSettings } from './MenuControls'

export default function PauseMenu({
  dialog,
  view,
  settings,
  onResume,
  onReset,
}: {
  dialog: RefObject<HTMLDialogElement | null>
  view: CameraView
  settings: MenuSettings
  onResume: (view?: CameraView) => void
  onReset: () => void
}) {
  useEffect(() => {
    const modal = dialog.current
    modal?.showModal()
    return () => modal?.close()
  }, [dialog])

  return (
    <dialog
      className="pause-dialog"
      role="dialog"
      aria-labelledby="pause-title"
      ref={dialog}
      onCancel={event => {
        event.preventDefault()
        onResume()
      }}
    >
      <div className="pause-heading">
        <h2 id="pause-title">توقف بازی</h2>
        <button type="button" className="close-menu" aria-label="بستن منو" onClick={() => onResume()}>
          ×
        </button>
      </div>
      <button className="menu-primary" type="button" onClick={() => onResume()}>
        ادامهٔ بازی <span className="play-mark" aria-hidden="true" />
      </button>
      <div className="pause-actions menu-options">
        <button type="button" onClick={() => onResume(view === 'city' ? 'player' : 'city')}>
          {view === 'city' ? 'بازگشت به شخصیت' : 'نقشهٔ شهر'} <span aria-hidden="true">↗</span>
        </button>
        <button type="button" onClick={onReset}>
          شروع مجدد <span aria-hidden="true">↻</span>
        </button>
      </div>
      <SettingsMenu {...settings} />
      <ControlsGuide />
    </dialog>
  )
}
