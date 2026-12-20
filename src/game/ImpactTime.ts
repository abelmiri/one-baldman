export const HARD_IMPACT = 20 // m/s along the contact normal

/** Real seconds. Scale accumulated game time, never the solver's fixed step. */
export class ImpactTime {
  private age = Infinity
  private duration = 0
  private minimum = 1

  get phase() {
    return this.age < this.duration ? this.age / this.duration : 1
  }

  reset() {
    this.age = Infinity
  }

  hit(speed: number) {
    if (speed < HARD_IMPACT || this.age < this.duration + 0.55) return false
    const power = Math.min(1, (speed - HARD_IMPACT) / 60)
    this.minimum = 0.32 - 0.18 * power
    this.duration = 0.38 + 0.32 * power
    this.age = 0
    return true
  }

  advance(seconds: number) {
    this.age += seconds
    return this.scale
  }

  get scale() {
    if (this.age >= this.duration) return 1
    const t = Math.max(0, (this.age / this.duration - 0.42) / 0.58)
    return this.minimum + (1 - this.minimum) * t * t * (3 - 2 * t)
  }
}
