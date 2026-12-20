import * as THREE from 'three'

/** Bounded camera-only shake: no postprocessing, particles, timers, or per-frame allocations. */
export class ImpactShake {
  private rumble = 0
  private trauma = 0
  private time = 0
  private position = new THREE.Vector3()
  private rotation = new THREE.Quaternion()
  private offset = new THREE.Vector3()
  private angles = new THREE.Euler()
  private delta = new THREE.Quaternion()
  private applied = false

  hit(speed: number) {
    this.trauma = Math.min(1, this.trauma + THREE.MathUtils.clamp(speed / 180, 0.2, 0.5))
  }
  collapseHit(speed: number, distance: number) {
    const near = Math.max(0, 1 - distance / 90)
    this.trauma = Math.max(this.trauma, near * Math.min(0.56, speed / 95))
  }
  clear() {
    this.trauma = this.rumble = 0
  }

  apply(camera: THREE.Camera, dt: number, collapse = 0) {
    this.time += Math.max(0, dt)
    this.trauma = Math.max(0, this.trauma - Math.max(0, dt) * 2.8)
    const target = 0.19 * collapse * collapse
    this.rumble = THREE.MathUtils.damp(this.rumble, target, 10, dt)
    if (this.trauma <= 0 && this.rumble < 0.0001) return
    this.position.copy(camera.position)
    this.rotation.copy(camera.quaternion)
    const strength = Math.max(this.trauma * this.trauma, this.rumble),
      t = this.time
    this.offset
      .set(Math.sin(t * 83) * 0.065, Math.sin(t * 101 + 0.7) * 0.045, 0)
      .multiplyScalar(strength)
      .applyQuaternion(this.rotation)
    this.angles.set(
      Math.sin(t * 71) * 0.012 * strength,
      Math.sin(t * 89 + 2) * 0.009 * strength,
      Math.sin(t * 63) * 0.007 * strength,
    )
    camera.position.add(this.offset)
    camera.quaternion.multiply(this.delta.setFromEuler(this.angles))
    camera.updateMatrixWorld()
    this.applied = true
  }

  restore(camera: THREE.Camera) {
    if (!this.applied) return
    camera.position.copy(this.position)
    camera.quaternion.copy(this.rotation)
    camera.updateMatrixWorld()
    this.applied = false
  }
}
