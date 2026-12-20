import { useEffect, useState, type RefObject } from 'react'
import type { ClothLab } from '../game/ClothLab'
import type { CameraView, FlightTelemetry } from '../game/GameTypes'
import Radar from './Radar'
import DirectionPad from './DirectionPad'
import HoldButton from './HoldButton'
import Wings from './Wings'

const initialTelemetry: FlightTelemetry = {
  state: 'grounded',
  altitude: 0,
  speed: 0,
  x: 0,
  z: 0,
  heading: 0,
  laserCharge: 1,
  laserCooling: false,
  laserFiring: false,
}
function PowerIcon({ path }: { path: string }) {
  return (
    <svg className="power-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={path} />
    </svg>
  )
}

const flightLabels: Record<FlightTelemetry['state'], string> = {
  grounded: 'روی زمین',
  swimming: 'در حال شنا',
  flying: 'در پرواز',
  landing: 'در حال فرود',
  released: 'بدن رها',
  recovering: 'در حال بلندشدن',
}

export default function GameHUD({
  lab,
  telemetrySink,
  active,
  view,
  onOpenMap,
}: {
  lab: RefObject<ClothLab | null>
  telemetrySink: RefObject<((telemetry: FlightTelemetry) => void) | null>
  active: boolean
  view: CameraView
  onOpenMap: () => void
}) {
  const [telemetry, setTelemetry] = useState(initialTelemetry)
  useEffect(() => {
    telemetrySink.current = setTelemetry
    return () => {
      telemetrySink.current = null
    }
  }, [telemetrySink])

  if (view === 'city') return null

  const released = telemetry.state === 'released'
  const recovering = telemetry.state === 'recovering'
  const airborne = telemetry.state === 'flying' || telemetry.state === 'landing'
  const disabled = !active || released || recovering

  return (
    <div className="game-hud">
      <div className="flight-instruments" aria-label="وضعیت پرواز">
        <span className="flight-status">
          <i aria-hidden="true" />
          {flightLabels[telemetry.state]}
        </span>
        <span>
          ارتفاع <strong dir="ltr">{Math.round(telemetry.altitude)} m</strong>
        </span>
        <span>
          سرعت <strong dir="ltr">{Math.round(telemetry.speed * 3.6)} km/h</strong>
        </span>
      </div>

      <Radar buildings={lab.current?.mapBuildings} telemetry={telemetry} onOpen={onOpenMap} />

      <DirectionPad lab={lab} disabled={disabled} />

      <div className="flight-controls" role="group" aria-label="پرواز و قدرت‌ها">
        <HoldButton
          className="ascent-button"
          label="برخاستن و صعود؛ نگه دارید"
          disabled={disabled}
          active={airborne}
          onHold={pressed => lab.current?.setTouchFlight(pressed)}
        >
          <Wings />
          <span>{airborne ? 'صعود' : 'پرواز'}</span>
          <kbd>Space</kbd>
        </HoldButton>
        <HoldButton
          className="descent-button"
          label="فرود؛ نگه دارید"
          disabled={disabled || !airborne}
          onHold={pressed => lab.current?.setTouchDescending(pressed)}
        >
          <PowerIcon path="M12 3v13m-6-6 6 6 6-6M4 21h16" />
          فرود <kbd>C</kbd>
        </HoldButton>
        <HoldButton
          className="boost-button"
          label="سرعت بیشتر؛ نگه دارید"
          disabled={disabled}
          onHold={pressed => lab.current?.setTouchRunning(pressed)}
        >
          <PowerIcon path="M5 12l7-7 7 7M5 20l7-7 7 7" />
          شتاب <kbd>Shift</kbd>
        </HoldButton>
        <HoldButton
          className={`laser-button${telemetry.laserCooling ? ' is-recharging' : ''}`}
          label="لیزر چشم؛ نگه دارید"
          descriptionId="laser-charge-status"
          disabled={disabled}
          active={telemetry.laserFiring}
          onHold={pressed => lab.current?.setTouchLaser(pressed)}
        >
          <PowerIcon path="M2 12Q12 -2 22 12Q12 26 2 12ZM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0Z" />
          {telemetry.laserCooling ? 'شارژ' : 'لیزر'} <kbd>F</kbd>
          <span className="laser-charge-track" aria-hidden="true">
            <span style={{ width: `${telemetry.laserCharge * 100}%` }} />
          </span>
        </HoldButton>
        <HoldButton
          className="wind-button"
          label="فوت پرقدرت؛ نگه دارید"
          disabled={disabled}
          onHold={pressed => lab.current?.setTouchBlow(pressed)}
        >
          <PowerIcon path="M3 8h10a3 3 0 1 0-3-3M2 12h17a3 3 0 1 0-3-3M4 16h10a3 3 0 1 1-3 3" />
          فوت <kbd>G</kbd>
        </HoldButton>
        <button
          type="button"
          className="release-button"
          disabled={!active || recovering}
          aria-label={released ? 'بازگشت کنترل' : 'رهاکردن بدن'}
          onClick={() => lab.current?.toggleRelease()}
        >
          {released ? 'بازگشت' : 'رهاسازی'} <kbd>X</kbd>
        </button>
      </div>
      <span className="visually-hidden" id="laser-charge-status" role="status">
        {telemetry.laserCooling ? 'لیزر در حال شارژ است' : 'لیزر آماده است'}
      </span>
    </div>
  )
}
