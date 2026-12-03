import type { RefObject } from 'react'
import type { CameraView } from '../game/ClothLab'
import { LASER_FIRE_SECONDS, LASER_RECHARGE_SECONDS } from '../game/LaserCharge'
import type { useInstall } from '../pwa/useInstall'

export default function PauseMenu({ dialog, view, night, muted, fullscreen, install, onResume, onNight, onMute, onFullscreen, onReset }: {
  dialog: RefObject<HTMLDivElement | null>
  view: CameraView
  night: boolean
  muted: boolean
  fullscreen: boolean
  install: ReturnType<typeof useInstall>
  onResume: (view?: CameraView) => void
  onNight: () => void
  onMute: () => void
  onFullscreen: () => void
  onReset: () => void
}) {
  return <div className="pause-overlay">
    <div className="pause-dialog" role="dialog" aria-modal="true" aria-labelledby="pause-title" ref={dialog} tabIndex={-1}>
      <div className="pause-heading">
        <h1 id="pause-title">توقف بازی</h1>
        <button type="button" className="close-menu" aria-label="بستن منو" onClick={() => onResume()}>×</button>
      </div>
      <button className="resume-button" type="button" onClick={() => onResume()}>ادامهٔ بازی <span aria-hidden="true">←</span></button>
      <div className="menu-options">
        <button type="button" onClick={() => onResume(view === 'city' ? 'player' : 'city')}>
          {view === 'city' ? 'بازگشت به شخصیت' : 'نقشهٔ شهر'} <span aria-hidden="true">↗</span>
        </button>
        <button type="button" role="switch" aria-checked={night} onClick={onNight}>
          حالت شب <span className="game-switch" aria-hidden="true" />
        </button>
        <button type="button" role="switch" aria-checked={!muted} onClick={onMute}>
          صدای بازی <span className="game-switch" aria-hidden="true" />
        </button>
        {document.fullscreenEnabled && <button type="button" onClick={onFullscreen}>
          {fullscreen ? 'خروج از تمام‌صفحه' : 'تمام‌صفحه'} <span aria-hidden="true">⛶</span>
        </button>}
        {!install.installed && <button type="button" onClick={install.install} disabled={install.busy}
          aria-expanded={install.help} aria-controls={install.help ? 'install-help' : undefined}>
          {install.busy ? 'در حال باز کردن نصب…' : install.available ? 'نصب بازی روی دستگاه' : 'راهنمای نصب بازی'}
          <span aria-hidden="true">↓</span>
        </button>}
        <button type="button" onClick={onReset}>شروع مجدد <span aria-hidden="true">↻</span></button>
      </div>
      {!install.installed && install.help && <div className="install-help" id="install-help" role="status">
        {install.message && <p>{install.message}</p>}
        <p>{install.ios
          ? 'از منوی اشتراک‌گذاری مرورگر، «افزودن به صفحهٔ اصلی» را بزنید.'
          : 'از منوی مرورگر «نصب برنامه» یا «افزودن به صفحهٔ اصلی» را انتخاب کنید. در Safari مک، این گزینه با نام «افزودن به Dock» در منوی File است.'}</p>
      </div>}
      <details className="menu-guide">
        <summary>راهنمای کنترل‌ها</summary>
        <p className="touch-guide">برای چرخاندن دوربین، روی صحنه بکشید. دکمهٔ پرواز را برای صعود نگه دارید و برای شناوری رها کنید.</p>
        <dl className="keyboard-guide">
          <div><dt><kbd>WASD</kbd></dt><dd>حرکت و پرواز در جهت دوربین</dd></div>
          <div><dt><kbd>Space</kbd> / <kbd>C</kbd></dt><dd>صعود / فرود</dd></div>
          <div><dt><kbd>Shift</kbd></dt><dd>شتاب ۱۰ برابر در پرواز</dd></div>
          <div><dt><kbd>F</kbd> / <kbd>G</kbd></dt><dd>لیزر چشم / فوت پرقدرت</dd></div>
          <div><dt><kbd>X</kbd></dt><dd>رهاکردن بدن / بازگشت کنترل</dd></div>
          <div><dt><kbd>Esc</kbd></dt><dd>آزاد کردن موس و باز کردن منو</dd></div>
        </dl>
        <p>لیزر تا {LASER_FIRE_SECONDS.toLocaleString('fa-IR')} ثانیه شلیک می‌کند. شارژ کامل پس از تخلیه {LASER_RECHARGE_SECONDS.toLocaleString('fa-IR')} ثانیه طول می‌کشد.</p>
      </details>
    </div>
  </div>
}
