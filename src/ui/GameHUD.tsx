import { useEffect, useState, type RefObject } from 'react'
import type { CameraView, ClothLab, FlightTelemetry } from '../game/ClothLab'
import {
  CITY_SCALE, ISLAND_HALF, ISLAND_RADIUS, CITY_STREETS, COASTAL_CONNECTORS,
  INNER_ROAD_HALF, INNER_ROAD_RADIUS, COASTAL_ROAD_HALF, COASTAL_ROAD_RADIUS,
} from '../game/world/cityLayout'
import HoldButton from './HoldButton'
import Wings from './Wings'

const initialTelemetry: FlightTelemetry = {
  state: 'grounded', altitude: 0, speed: 0, x: 0, z: 0, heading: 0,
  laserCharge: 1, laserCooling: false, laserFiring: false,
}
const directions = [
  ['forward', '↑', 'حرکت به جلو'], ['left', '←', 'حرکت به چپ'],
  ['right', '→', 'حرکت به راست'], ['backward', '↓', 'حرکت به عقب'],
] as const
const flightLabels: Record<FlightTelemetry['state'], string> = {
  grounded: 'روی زمین', flying: 'در پرواز', landing: 'در حال فرود', released: 'بدن رها', recovering: 'در حال بلندشدن',
}

function roundedLoop(half: number, radius: number) {
  const corner = half - radius
  return `M${-corner} ${-half}H${corner}Q${half} ${-half} ${half} ${-corner}V${corner}
    Q${half} ${half} ${corner} ${half}H${-corner}Q${-half} ${half} ${-half} ${corner}V${-corner}
    Q${-half} ${-half} ${-corner} ${-half}Z`
}

const radarSize = ISLAND_HALF + 9
const coast = roundedLoop(ISLAND_HALF, ISLAND_RADIUS)
const roads = roundedLoop(INNER_ROAD_HALF, INNER_ROAD_RADIUS) + roundedLoop(COASTAL_ROAD_HALF, COASTAL_ROAD_RADIUS)
const streets = [...CITY_STREETS, ...COASTAL_CONNECTORS].map(([x1, z1, x2, z2]) => `M${x1} ${z1}L${x2} ${z2}`).join(' ')
const radarPosition = (worldPosition: number) => Math.max(-ISLAND_HALF, Math.min(ISLAND_HALF, worldPosition / CITY_SCALE))

function Radar({ telemetry, onOpen }: { telemetry: FlightTelemetry; onOpen: () => void }) {
  return <button className="radar" type="button" onClick={onOpen} aria-label="باز کردن نقشهٔ شهر">
    <svg viewBox={`${-radarSize} ${-radarSize} ${radarSize * 2} ${radarSize * 2}`} aria-hidden="true">
      <path d={coast} className="radar-land" />
      <path d={roads + streets} className="radar-road" />
      <g transform={`translate(${radarPosition(telemetry.x)}, ${radarPosition(telemetry.z)})`}>
        <circle r="19" className="radar-pulse" />
        <path d="M0 13 -9 -9 0 -4 9 -9Z" transform={`rotate(${-telemetry.heading * 180 / Math.PI})`} className="radar-player" />
      </g>
    </svg>
    <span>نقشه</span>
  </button>
}

export default function GameHUD({ lab, telemetrySink, active, view, onOpenMap }: {
  lab: RefObject<ClothLab | null>
  telemetrySink: RefObject<((telemetry: FlightTelemetry) => void) | null>
  active: boolean
  view: CameraView
  onOpenMap: () => void
}) {
  const [telemetry, setTelemetry] = useState(initialTelemetry)
  useEffect(() => {
    telemetrySink.current = setTelemetry
    return () => { telemetrySink.current = null }
  }, [telemetrySink])

  if (view === 'city') return null

  const released = telemetry.state === 'released'
  const recovering = telemetry.state === 'recovering'
  const airborne = telemetry.state === 'flying' || telemetry.state === 'landing'
  const disabled = !active || released || recovering

  return <div className="game-hud">
    <div className="flight-instruments" aria-label="وضعیت پرواز">
      <span className="flight-status"><i aria-hidden="true" />{flightLabels[telemetry.state]}</span>
      <span>ارتفاع <strong dir="ltr">{Math.round(telemetry.altitude)} m</strong></span>
      <span>سرعت <strong dir="ltr">{Math.round(telemetry.speed * 3.6)} km/h</strong></span>
    </div>

    <Radar telemetry={telemetry} onOpen={onOpenMap} />

    <div className="touch-movement" role="group" aria-label="کنترل جهت حرکت">
      {directions.map(([direction, symbol, label]) => <HoldButton key={direction} label={label}
        className={`move-${direction}`} disabled={disabled} onHold={pressed => lab.current?.setTouchDirection(direction, pressed)}>
        {symbol}
      </HoldButton>)}
    </div>

    <div className="flight-controls" role="group" aria-label="پرواز و قدرت‌ها">
      <HoldButton className="ascent-button" label="برخاستن و صعود؛ نگه دارید" disabled={disabled} active={airborne}
        onHold={pressed => lab.current?.setTouchFlight(pressed)}>
        <Wings /><span>{airborne ? 'صعود' : 'پرواز'}</span><kbd>Space</kbd>
      </HoldButton>
      <HoldButton label="فرود؛ نگه دارید" disabled={disabled || !airborne} onHold={pressed => lab.current?.setTouchDescending(pressed)}>
        فرود <kbd>C</kbd>
      </HoldButton>
      <HoldButton label="سرعت بیشتر؛ نگه دارید" disabled={disabled} onHold={pressed => lab.current?.setTouchRunning(pressed)}>
        شتاب <kbd>Shift</kbd>
      </HoldButton>
      <HoldButton className={`laser-button${telemetry.laserCooling ? ' is-recharging' : ''}`}
        label="لیزر چشم؛ نگه دارید" descriptionId="laser-charge-status" disabled={disabled}
        active={telemetry.laserFiring} onHold={pressed => lab.current?.setTouchLaser(pressed)}>
        {telemetry.laserCooling ? 'شارژ' : 'لیزر'} <kbd>F</kbd>
        <span className="laser-charge-track" aria-hidden="true">
          <span style={{ width: `${telemetry.laserCharge * 100}%` }} />
        </span>
      </HoldButton>
      <HoldButton label="فوت پرقدرت؛ نگه دارید" disabled={disabled} onHold={pressed => lab.current?.setTouchBlow(pressed)}>
        فوت <kbd>G</kbd>
      </HoldButton>
      <button type="button" className="release-button" disabled={!active || recovering}
        aria-label={released ? 'بازگشت کنترل' : 'رهاکردن بدن'} onClick={() => lab.current?.toggleRelease()}>
        {released ? 'بازگشت' : 'رهاسازی'} <kbd>X</kbd>
      </button>
    </div>
    <span className="visually-hidden" id="laser-charge-status" role="status">
      {telemetry.laserCooling ? 'لیزر در حال شارژ است' : 'لیزر آماده است'}
    </span>
  </div>
}
