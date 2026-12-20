import * as THREE from 'three'

const TAU = 2 * Math.PI
const spectralBands = [
  { k: 2.6, angle: 0, height: 0.031, phase: 0, speed: 1.0 },
  { k: 4.35, angle: 0.38, height: 0.015, phase: 1.9, speed: 0.74 },
  { k: 7.15, angle: -0.51, height: 0.007, phase: 4.2, speed: 0.55 },
] as const

/** Directional wind ripples, independent of the particle solver and super-breath. */
export class WaterWeather {
  readonly uniforms = {
    waterWindA: { value: new THREE.Vector4() },
    waterWindB: { value: new THREE.Vector4() },
    waterWindC: { value: new THREE.Vector4() },
  }
  private readonly bands = Object.values(this.uniforms)
  private time = -1
  private direction = 0
  private strength = 0

  update(time: number, speed: number, degrees: number, focus: THREE.Vector3Like) {
    const target = THREE.MathUtils.degToRad(degrees)
    const reset = time < this.time || this.time < 0
    const dt = reset ? 1 / 60 : Math.min(0.08, time - this.time)
    this.time = time
    if (reset) {
      this.direction = target
      this.strength = 0
    } else {
      const turn = target - this.direction
      this.direction += Math.atan2(Math.sin(turn), Math.cos(turn)) * (1 - Math.exp(-4 * dt))
    }
    this.strength = THREE.MathUtils.damp(this.strength, Math.min(1.65, Math.sqrt(Math.max(0, speed) / 36)), 5, dt)
    this.bands.forEach(({ value }, i) => {
      const band = spectralBands[i]
      const a = this.direction + band.angle
      const x = Math.cos(a) * band.k,
        z = Math.sin(a) * band.k
      // Keep phase continuous at the player while turning. Integrate travel
      // instead of multiplying absolute time by the current gust strength.
      const phase = reset ? band.phase : value.z + (value.x - x) * focus.x + (value.y - z) * focus.z
      const travel = band.k * band.speed * (0.32 + this.strength * 0.66) * dt
      value.set(x, z, (phase - travel) % TAU, band.height * this.strength)
    })
  }
}

const calm = new WaterWeather().uniforms

export function waterWeatherUniforms(source?: Record<string, THREE.IUniform>) {
  return {
    waterWindA: source?.waterWindA ?? calm.waterWindA,
    waterWindB: source?.waterWindB ?? calm.waterWindB,
    waterWindC: source?.waterWindC ?? calm.waterWindC,
  }
}

// Height and analytical world-space slope of three directional gravity/ripple bands.
export const waterWeatherShader = /* glsl */ `
uniform vec4 waterWindA, waterWindB, waterWindC;
vec3 airWave(vec2 p, vec4 band) {
  float phase=dot(p,band.xy)+band.z;
  float pulse=sin(phase);
  return band.w*vec3(pulse,band.xy*cos(phase));
}
vec3 ambientWater(vec2 p) {
  if(waterWindA.w<.00005) return vec3(0.);
  return airWave(p,waterWindA)+airWave(p,waterWindB)+airWave(p,waterWindC);
}
`
