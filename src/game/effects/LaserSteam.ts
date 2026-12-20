import * as THREE from 'three'
import { BreathField } from './BlowEffect'
import { DustSprites } from './DustSprites'

export type WaterContact = (start: THREE.Vector3, end: THREE.Vector3, out: THREE.Vector3) => boolean

/** Both eyes share a small pool. Released puffs drift independently of the beam. */
export class LaserSteam {
  private puffs = Array.from({ length: 64 }, () => ({
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    age: 0,
    lifetime: 0,
    width: 0,
  }))
  private mesh: DustSprites
  private contact = new THREE.Vector3()
  private cursor = 0
  private cooldown = 0

  constructor(
    scene: THREE.Scene,
    private trace: WaterContact,
    breath = new BreathField(),
  ) {
    this.mesh = new DustSprites(this.puffs.length, breath)
    this.mesh.name = 'laser-steam'
    this.mesh.material.uniforms.tint.value.set('#e5f6ff')
    this.mesh.renderOrder = 2
    scene.add(this.mesh)
  }

  update(dt: number, camera: THREE.Camera, eyes: THREE.Mesh[], ends: THREE.Mesh[], firing: boolean) {
    if (!firing && !this.cursor) return
    this.cooldown = firing ? this.cooldown - dt : 0
    if (firing && this.cooldown <= 0) {
      this.cooldown = Math.max(0, this.cooldown + 1 / 28)
      for (let i = 0; i < eyes.length; i++) {
        if (!this.trace(eyes[i].position, ends[i].position, this.contact)) continue
        const puff = this.puffs[this.cursor++ % this.puffs.length]
        const angle = Math.random() * Math.PI * 2
        const spread = 0.18 + Math.random() * 0.48
        puff.velocity.set(Math.cos(angle) * spread, 1.1 + Math.random() * 1.2, Math.sin(angle) * spread)
        puff.position.copy(this.contact).addScaledVector(puff.velocity, 0.04)
        puff.age = 0
        puff.lifetime = 0.65 + Math.random() * 0.45
        puff.width = 0.9 + Math.random() * 0.8
      }
    }
    this.mesh.begin(camera)
    let alive = false
    for (const puff of this.puffs) {
      if (puff.age >= puff.lifetime) continue
      alive = true
      puff.age += dt
      const t = Math.min(1, puff.age / puff.lifetime)
      puff.position.addScaledVector(puff.velocity, dt)
      puff.position.x += dt * t * 0.55
      this.mesh.addPuff(puff.position, 0.32 + puff.width * t, 0.48 * (1 - t) ** 2, 0.12 * t)
    }
    if (!alive) this.cursor = 0
    this.mesh.finish()
  }

  dispose() {
    this.mesh.dispose()
  }
}
