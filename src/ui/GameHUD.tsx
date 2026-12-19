import { useEffect, useState, type RefObject } from 'react'
import type { CameraView, ClothLab, FlightTelemetry } from '../game/ClothLab'
import {
  OUTER_ROAD_HALF, OUTER_ROAD_RADIUS, OUTER_CONNECTORS, BRIDGE_CENTER, BRIDGE_JUNCTION,
  CITY_SCALE, ISLAND_HALF, ISLAND_RADIUS, CITY_STREETS, COASTAL_CONNECTORS,
  INNER_ROAD_HALF, INNER_ROAD_RADIUS, COASTAL_ROAD_HALF, COASTAL_ROAD_RADIUS,
} from '../game/world/cityLayout'
import DirectionPad from './DirectionPad'
import HoldButton from './HoldButton'
import Wings from './Wings'

const initialTelemetry: FlightTelemetry = {
  state: 'grounded', altitude: 0, speed: 0, x: 0, z: 0, heading: 0,
  laserCharge: 1, laserCooling: false, laserFiring: false,
}
function PowerIcon({ path }: { path: string }) {
  return <svg className="power-icon" viewBox="0 0 24 24" aria-hidden="true">
    <path d={path} />
  </svg>
}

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
  + roundedLoop(OUTER_ROAD_HALF, OUTER_ROAD_RADIUS)
  + `M${BRIDGE_JUNCTION} ${BRIDGE_JUNCTION}L${BRIDGE_CENTER} ${BRIDGE_CENTER}`
const streets = [...CITY_STREETS, ...COASTAL_CONNECTORS, ...OUTER_CONNECTORS].map(([x1, z1, x2, z2]) => `M${x1} ${z1}L${x2} ${z2}`).join(' ')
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

    <DirectionPad lab={lab} disabled={disabled} />

    <div className="flight-controls" role="group" aria-label="پرواز و قدرت‌ها">
      <HoldButton className="ascent-button" label="برخاستن و صعود؛ نگه دارید" disabled={disabled} active={airborne}
        onHold={pressed => lab.current?.setTouchFlight(pressed)}>
        <Wings /><span>{airborne ? 'صعود' : 'پرواز'}</span><kbd>Space</kbd>
      </HoldButton>
      <HoldButton className="descent-button" label="فرود؛ نگه دارید" disabled={disabled || !airborne} onHold={pressed => lab.current?.setTouchDescending(pressed)}>
        <PowerIcon path="M12 3v13m-6-6 6 6 6-6M4 21h16" />فرود <kbd>C</kbd>
      </HoldButton>
      <HoldButton className="boost-button" label="سرعت بیشتر؛ نگه دارید" disabled={disabled} onHold={pressed => lab.current?.setTouchRunning(pressed)}>
        <PowerIcon path="M5 12l7-7 7 7M5 20l7-7 7 7" />شتاب <kbd>Shift</kbd>
      </HoldButton>
      <HoldButton className={`laser-button${telemetry.laserCooling ? ' is-recharging' : ''}`}
        label="لیزر چشم؛ نگه دارید" descriptionId="laser-charge-status" disabled={disabled}
        active={telemetry.laserFiring} onHold={pressed => lab.current?.setTouchLaser(pressed)}>
        <PowerIcon path="M2 12Q12 -2 22 12Q12 26 2 12ZM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0Z" />
        {telemetry.laserCooling ? 'شارژ' : 'لیزر'} <kbd>F</kbd>
        <span className="laser-charge-track" aria-hidden="true">
          <span style={{ width: `${telemetry.laserCharge * 100}%` }} />
        </span>
      </HoldButton>
      <HoldButton className="wind-button" label="فوت پرقدرت؛ نگه دارید" disabled={disabled} onHold={pressed => lab.current?.setTouchBlow(pressed)}>
        <PowerIcon path="M3 8h10a3 3 0 1 0-3-3M2 12h17a3 3 0 1 0-3-3M4 16h10a3 3 0 1 1-3 3" />فوت <kbd>G</kbd>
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
