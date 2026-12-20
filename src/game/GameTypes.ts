export type MovementDirection = 'forward' | 'backward' | 'left' | 'right'
export type CameraView = 'city' | 'player'
export type FlightTelemetry = {
  state: 'grounded' | 'flying' | 'landing' | 'released' | 'recovering' | 'swimming'
  altitude: number
  speed: number
  x: number
  z: number
  heading: number
  laserCharge: number
  laserCooling: boolean
  laserFiring: boolean
}
export type Settings = {
  mode: 'cape' | 'falling'
  wind: number
  windDirection: number
  gravity: number
  stiffness: number
  playing: boolean
  standing: boolean
  gait: 'walk' | 'run'
  sitting: boolean
}
