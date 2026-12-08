import cover from '../assets/kachal-man-cover.webp'
import smallCover from '../assets/kachal-man-cover-small.webp'
import { ControlsGuide, SettingsMenu, type MenuSettings } from './MenuControls'
import Wings from './Wings'

export default function StartScreen({ loading, error, settings, onStart }: {
  loading: boolean
  error: string
  settings: MenuSettings
  onStart: () => void
}) {
  return <section className="start-screen" aria-labelledby="game-title">
    <div className="start-art">
      <img src={cover} srcSet={`${smallCover} 864w, ${cover} 1536w`}
        sizes="(max-width: 700px) and (orientation: portrait) 100vw, (max-width: 500px) 100vw, 64vw"
        fetchPriority="high" width="1536" height="1024"
        alt="کچل‌من با شنل قرمز از میان یک ساختمان بیرون می‌آید، از چشمانش لیزر می‌تابد و آوار پشت سرش پراکنده می‌شود." />
    </div>
    <div className="start-panel">
      <div className="start-content">
        <div className="start-emblem"><Wings /></div>
        <h1 id="game-title">کچل‌من</h1>
        <p className="start-description">بر فراز شهر ساحلی پرواز کن و با لیزر چشم، راهت را از دل ساختمان‌ها باز کن.</p>
        <button className="menu-primary start-button" type="button" disabled={loading}
          onClick={error ? () => window.location.reload() : onStart}>
          {loading ? 'در حال آماده‌سازی شهر…' : error ? 'بارگذاری دوباره' : 'شروع بازی'}
          <span className={loading ? 'loading-indicator' : 'play-mark'} aria-hidden="true" />
        </button>
        {loading && <span className="game-loading visually-hidden" role="status">در حال آماده‌سازی شهر</span>}
        {error && <p className="menu-error" role="alert">{error}</p>}
        <ControlsGuide />
        <SettingsMenu {...settings} />
      </div>
    </div>
  </section>
}
