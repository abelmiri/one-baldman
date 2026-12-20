export const LASER_FIRE_SECONDS = 2
export const LASER_RECHARGE_SECONDS = 3

export class LaserCharge {
  private remaining = LASER_FIRE_SECONDS
  private cooling = false

  get level() {
    return this.remaining / LASER_FIRE_SECONDS
  }
  get isCooling() {
    return this.cooling
  }

  update(seconds: number, fired: boolean) {
    if (fired) {
      this.remaining = Math.max(0, this.remaining - seconds)
      if (this.remaining < 1e-8) {
        this.remaining = 0
        this.cooling = true
      }
    } else {
      this.remaining = Math.min(
        LASER_FIRE_SECONDS,
        this.remaining + (seconds * LASER_FIRE_SECONDS) / LASER_RECHARGE_SECONDS,
      )
      if (this.remaining > LASER_FIRE_SECONDS - 1e-8) this.reset()
    }
  }

  reset() {
    this.remaining = LASER_FIRE_SECONDS
    this.cooling = false
  }
}
