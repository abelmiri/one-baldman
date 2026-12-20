import { LASER_FIRE_SECONDS, LASER_RECHARGE_SECONDS } from '../game/LaserCharge'
import type { useInstall } from '../pwa/useInstall'

export type MenuSettings = {
  night: boolean
  muted: boolean
  fullscreen: boolean
  fullscreenError: string
  install: ReturnType<typeof useInstall>
  onNight: () => void
  onMute: () => void
  onFullscreen: () => void
}

export function SettingsMenu({
  night,
  muted,
  fullscreen,
  fullscreenError,
  install,
  onNight,
  onMute,
  onFullscreen,
}: MenuSettings) {
  return (
    <details className="menu-details">
      <summary>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 7h4m5 0h9M3 17h9m5 0h4" />
          <circle cx="9.5" cy="7" r="2.5" />
          <circle cx="14.5" cy="17" r="2.5" />
        </svg>
        تنظیمات
      </summary>
      <div className="menu-options">
        <button type="button" role="switch" aria-checked={night} onClick={onNight}>
          حالت شب <span className="game-switch" aria-hidden="true" />
        </button>
        <button type="button" role="switch" aria-checked={!muted} onClick={onMute}>
          صدای بازی <span className="game-switch" aria-hidden="true" />
        </button>
        {document.fullscreenEnabled && (
          <button type="button" onClick={onFullscreen}>
            {fullscreen ? 'خروج از تمام‌صفحه' : 'تمام‌صفحه'} <span aria-hidden="true">⛶</span>
          </button>
        )}
        {!install.installed && (
          <button
            type="button"
            onClick={install.install}
            disabled={install.busy}
            aria-expanded={install.help}
            aria-controls={install.help ? 'install-help' : undefined}
          >
            {install.busy ? 'در حال باز کردن نصب…' : install.available ? 'نصب بازی روی دستگاه' : 'راهنمای نصب بازی'}
            <span aria-hidden="true">↓</span>
          </button>
        )}
      </div>
      {fullscreenError && (
        <p className="menu-error" role="alert">
          {fullscreenError}
        </p>
      )}
      {!install.installed && install.help && (
        <div className="install-help" id="install-help" role="status">
          {install.message && <p>{install.message}</p>}
          <p>
            {install.ios
              ? 'از منوی اشتراک‌گذاری مرورگر، «افزودن به صفحهٔ اصلی» را بزنید.'
              : 'از منوی مرورگر «نصب برنامه» یا «افزودن به صفحهٔ اصلی» را انتخاب کنید. در Safari مک، این گزینه با نام «افزودن به Dock» در منوی File است.'}
          </p>
        </div>
      )}
    </details>
  )
}

export function ControlsGuide() {
  return (
    <details className="menu-details menu-guide">
      <summary>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M8 6h8q4 0 5 6l1 5q0 4-4 1l-3-3H9l-3 3q-4 3-4-1l1-5q1-6 5-6ZM6 11h4m-2-2v4m7-1h.1m2-2h.1" />
        </svg>
        راهنمای کنترل‌ها
      </summary>
      <p className="touch-guide">
        برای حرکت، دستهٔ سمت چپ را بکشید. برای چرخاندن دوربین، روی صحنه بکشید. دکمهٔ پرواز را برای صعود نگه دارید و برای
        شناوری رها کنید.
      </p>
      <dl className="keyboard-guide">
        <div>
          <dt>
            <kbd>WASD</kbd>
          </dt>
          <dd>حرکت و پرواز در جهت دوربین</dd>
        </div>
        <div>
          <dt>
            <kbd>Space</kbd> / <kbd>C</kbd>
          </dt>
          <dd>صعود / فرود</dd>
        </div>
        <div>
          <dt>
            <kbd>Shift</kbd>
          </dt>
          <dd>شتاب ۱۰ برابر در پرواز</dd>
        </div>
        <div>
          <dt>
            <kbd>F</kbd> / <kbd>G</kbd>
          </dt>
          <dd>لیزر چشم (یا کلیک چپ) / فوت پرقدرت</dd>
        </div>
        <div>
          <dt>
            <kbd>X</kbd>
          </dt>
          <dd>رهاکردن بدن / بازگشت کنترل (یا Space)</dd>
        </div>
        <div>
          <dt>
            <kbd>Esc</kbd>
          </dt>
          <dd>آزاد کردن موس و باز کردن منو</dd>
        </div>
      </dl>
      <p>
        لیزر تا {LASER_FIRE_SECONDS.toLocaleString('fa-IR')} ثانیه شلیک می‌کند. شارژ کامل پس از تخلیه{' '}
        {LASER_RECHARGE_SECONDS.toLocaleString('fa-IR')} ثانیه طول می‌کشد.
      </p>
    </details>
  )
}
