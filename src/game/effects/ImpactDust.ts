import * as THREE from 'three'
import { BLOW_RANGE, BreathField } from './BlowEffect'
import { DustSprites } from './DustSprites'

const BURSTS = 320,
  SITES = 32,
  LAYERS = 12,
  LIFETIME = 90
const BURST_INTERVAL = 0.24
const COLLAPSE_OPACITY = 0.8
const IMPACT_SCALE = 2,
  COLLAPSE_SCALE = 4
const CAPACITY = BURSTS + SITES * LAYERS

/** Reusable soft dust puffs: one draw call, no per-impact meshes or textures. */
export class ImpactDust {
  readonly mesh: DustSprites
  private activeParticles = 0
  private activeClouds = 0
  private clouds = Array.from({ length: SITES }, () => ({
    layers: Array.from({ length: LAYERS }, () => ({
      offset: new THREE.Vector3(),
      velocity: new THREE.Vector3(),
      opacity: 1,
    })),
    center: new THREE.Vector3(),
    width: 0,
    age: LIFETIME,
    density: 0,
    cooldown: 0,
    drifting: false,
  }))
  private particles = Array.from({ length: BURSTS }, () => ({
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    age: -1,
    lifetime: 1,
    size: 1,
    smoke: false,
    collapse: false,
    recoil: false,
  }))
  private cursor = 0
  private normal = new THREE.Vector3()
  private tangent = new THREE.Vector3()
  private bitangent = new THREE.Vector3()
  private radial = new THREE.Vector3()

  constructor(
    scene: THREE.Scene,
    private breath = new BreathField(),
  ) {
    this.mesh = new DustSprites(CAPACITY, breath)
    scene.add(this.mesh)
  }

  private nextParticle() {
    const particle = this.particles[this.cursor++ % BURSTS]
    if (particle.age < 0) this.activeParticles++
    particle.age = 0
    return particle
  }

  burst = (point: THREE.Vector3Like, surfaceNormal: THREE.Vector3Like, speed: number, recoil = false) => {
    if (speed < 1.4) return
    const power = THREE.MathUtils.clamp(Math.sqrt(speed) / 3, 0.45, 2.6)
    this.normal.copy(surfaceNormal).normalize()
    this.radial.set(Math.abs(this.normal.y) < 0.9 ? 0 : 1, Math.abs(this.normal.y) < 0.9 ? 1 : 0, 0)
    this.tangent.crossVectors(this.normal, this.radial).normalize()
    this.bitangent.crossVectors(this.normal, this.tangent)
    const count = recoil ? 13 : Math.round(16 + power * 12)
    for (let i = 0; i < count; i++) {
      const particle = this.nextParticle()
      const angle = Math.random() * Math.PI * 2
      this.radial.copy(this.tangent).multiplyScalar(Math.cos(angle)).addScaledVector(this.bitangent, Math.sin(angle))
      particle.position
        .copy(point)
        .addScaledVector(this.normal, 0.06)
        .addScaledVector(this.radial, Math.random() * 0.16 * power)
      particle.velocity
        .copy(this.radial)
        .multiplyScalar((0.4 + Math.random() * 1.6) * power)
        .addScaledVector(this.normal, recoil ? 3.8 + Math.random() * 3 : (0.25 + Math.random() * 0.8) * power)
      particle.smoke = particle.collapse = false
      particle.recoil = recoil
      particle.lifetime = 0.7 + Math.random() * 0.8
      particle.size = (0.45 + Math.random() * 0.7) * power * IMPACT_SCALE
    }
  }

  collapse(point: THREE.Vector3Like, width: number, speed: number) {
    // Keep nearby buildings independent as their visible plumes expand.
    const mergeRadius = width * IMPACT_SCALE * 0.65
    width *= COLLAPSE_SCALE
    const power = Math.min(1.6, speed / 32)
    let site = this.clouds.find(
      c => c.age < LIFETIME && (c.center.x - point.x) ** 2 + (c.center.z - point.z) ** 2 < mergeRadius ** 2,
    )
    if (!site) {
      site = this.clouds.reduce((oldest, c) => (c.age > oldest.age ? c : oldest))
      if (site.age >= LIFETIME) this.activeClouds++
      site.cooldown = 0
      site.drifting = false
      site.center.copy(point)
      site.width = width
      site.density = 0
      for (const layer of site.layers) {
        layer.offset.setScalar(0)
        layer.velocity.setScalar(0)
        layer.opacity = 1
      }
    }
    // Fresh debris replenishes even a previously dispersed plume.
    for (const layer of site.layers) layer.opacity = Math.min(1, layer.opacity + 0.22)
    site.width = Math.max(site.width, width)
    site.age = 0
    site.center.y = Math.min(site.center.y, point.y)
    site.density = Math.min(1, site.density + 0.22)
    // A cascade can report dozens of contacts at the same site in one tick.
    // Replenish the plume on every hit, but stagger the large perimeter puffs.
    if (site.cooldown > 0) return
    site.cooldown = BURST_INTERVAL
    for (let i = 0; i < 12; i++) {
      const p = this.nextParticle()
      p.collapse = true
      p.recoil = false
      p.smoke = i % 3 === 0
      const sign = i % 4 < 2 ? 1 : -1
      const edge = (Math.random() - 0.5) * width
      p.position.set(
        point.x + (i % 2 ? edge : (sign * width) / 2),
        point.y + Math.random(),
        point.z + (i % 2 ? (sign * width) / 2 : edge),
      )
      p.velocity
        .copy(p.position)
        .sub(point)
        .normalize()
        .multiplyScalar((6 + Math.random() * 9) * power)
      p.velocity.y = p.smoke ? 5 + Math.random() * 4 : Math.random() * 3
      p.size = (8 + Math.random() * 8) * power * COLLAPSE_SCALE
      p.lifetime = (p.smoke ? 4 : 2.5) + Math.random() * 1.8
    }
  }

  private layerPosition(center: THREE.Vector3, width: number, t: number, i: number, offset: THREE.Vector3) {
    const angle = i * 2.4 + t * 0.52
    const spread = width * (0.32 + 0.12 * (i % 4) + t * 0.45)
    return this.radial
      .set(Math.sin(angle) * spread, width * (0.12 + (i % 3) * 0.22 + t * 0.38), Math.cos(angle) * spread)
      .add(center)
      .add(offset)
  }

  private separation = new THREE.Vector3()

  private push(position: THREE.Vector3, velocity: THREE.Vector3, extent: number, dt: number) {
    const { origin, direction } = this.breath
    const offset = this.separation.subVectors(position, origin)
    const along = offset.dot(direction)
    if (along < -extent || along > BLOW_RANGE + extent) return 0
    offset.addScaledVector(direction, -along)
    const radius = 1.2 + Math.max(0, along) / 9 + extent
    const axial = Math.max(0, -along, along - BLOW_RANGE)
    const distanceSq = offset.lengthSq() + axial * axial
    if (distanceSq >= radius * radius) return 0
    const weight = 1 - Math.sqrt(distanceSq) / radius
    velocity.addScaledVector(direction, 80 * weight * dt).addScaledVector(offset, (55 * weight * dt) / radius)
    return weight
  }

  step(dt: number) {
    if (this.activeClouds) this.stepClouds(dt)
    if (this.activeParticles) this.stepParticles(dt)
  }

  private stepClouds(dt: number) {
    const drag = Math.exp(-2 * dt)
    for (const cloud of this.clouds) {
      if (cloud.age >= LIFETIME) continue
      cloud.age += dt
      if (cloud.age >= LIFETIME) {
        this.activeClouds--
        continue
      }
      cloud.cooldown -= dt
      if (!this.breath.active && !cloud.drifting) continue
      cloud.drifting = false
      for (let i = 0; i < LAYERS; i++) {
        const layer = cloud.layers[i]
        if (this.breath.active) {
          const point = this.layerPosition(cloud.center, cloud.width, cloud.age / LIFETIME, i, layer.offset)
          const weight = this.push(point, layer.velocity, cloud.width * 1.2, dt)
          layer.opacity *= Math.exp(-dt * weight * (1 + 5 * weight))
        }
        // Drifting dust keeps thinning briefly after the stream moves away.
        const speedSq = layer.velocity.lengthSq()
        if (speedSq < 0.0001) continue
        cloud.drifting = true
        const speed = Math.sqrt(speedSq)
        layer.opacity *= Math.exp(-speed * dt * 0.065)
        layer.offset.addScaledVector(layer.velocity, dt)
        layer.velocity.multiplyScalar(drag)
      }
    }
  }

  private stepParticles(dt: number) {
    const collapseDrag = Math.exp(-0.75 * dt)
    const impactDrag = Math.exp(-1.8 * dt)
    for (const particle of this.particles) {
      if (particle.age < 0) continue
      // The brief counter-burst reads before the ongoing breath disperses it.
      const exposed = particle.recoil ? THREE.MathUtils.smoothstep(particle.age, 0.12, 0.28) : 1
      const weight =
        this.breath.active && exposed > 0
          ? exposed * this.push(particle.position, particle.velocity, particle.size * 0.45, dt * exposed)
          : 0
      particle.age += dt * (1 + weight * weight * particle.lifetime * 3)
      if (particle.age >= particle.lifetime) {
        particle.age = -1
        this.activeParticles--
        continue
      }
      particle.velocity.multiplyScalar(particle.collapse ? collapseDrag : impactDrag)
      particle.velocity.y += (particle.smoke ? 3.5 : 0.28) * dt
      particle.position.addScaledVector(particle.velocity, dt)
    }
  }

  render(camera: THREE.Camera) {
    if (!this.activeParticles && !this.activeClouds) {
      this.mesh.reset()
      return 0
    }
    this.mesh.begin(camera)
    if (this.activeParticles) this.drawParticles()
    const exposure = this.activeClouds ? this.drawClouds(camera) : 0
    this.mesh.finish()
    return exposure
  }

  private drawParticles() {
    for (const particle of this.particles) {
      if (particle.age < 0) continue
      const t = particle.age / particle.lifetime
      const fade = particle.collapse ? (1 - t) * 0.85 * COLLAPSE_OPACITY : (1 - t) ** 2
      this.mesh.addPuff(
        particle.position,
        particle.size * (1 + t * 2.6),
        fade * THREE.MathUtils.smoothstep(t, 0, particle.recoil || particle.collapse ? 0.025 : 0.06),
        particle.smoke ? 1 : 0,
        particle.recoil ? 1 - THREE.MathUtils.smoothstep(particle.age, 0.12, 0.28) : 0,
      )
    }
  }

  private drawClouds(camera: THREE.Camera) {
    let exposure = 0
    // Persist one cloud per site instead of retaining individual floor
    // bursts. Distant sites use three overlapping sprites in the same draw.
    for (const cloud of this.clouds) {
      if (cloud.age >= LIFETIME) continue
      const distance = camera.position.distanceTo(cloud.center)
      const count = distance > 260 ? 3 : distance > 125 ? 6 : LAYERS
      const t = cloud.age / LIFETIME
      const fade = (1 - THREE.MathUtils.smoothstep(t, 0.48, 1)) * cloud.density * COLLAPSE_OPACITY
      // Match the expanding plume and use the strongest site to bound overlapping haze.
      const radius = cloud.width * (1 + t * 0.45)
      const inside = 1 - THREE.MathUtils.smoothstep(distance / radius, 0.35, 1)
      if (inside > 0) {
        let remaining = 0
        for (const layer of cloud.layers) remaining += layer.opacity / LAYERS
        exposure = Math.max(exposure, inside * fade * remaining * THREE.MathUtils.smoothstep(cloud.age, 0, 0.6))
      }
      if (fade < 0.003) continue
      for (let i = 0; i < count; i++) {
        const layer = cloud.layers[i]
        this.layerPosition(cloud.center, cloud.width, t, i, layer.offset)
        const size = cloud.width * (2.35 + 0.33 * (i % 3) + t + (count === 3 ? 1 : 0))
        this.mesh.addPuff(
          this.radial,
          size,
          fade * layer.opacity * (count === 3 ? 0.98 : 0.83),
          i % 3 === 2 ? 0.82 : 0.12,
        )
      }
    }
    return exposure
  }

  clear() {
    for (const cloud of this.clouds) cloud.age = LIFETIME
    for (const particle of this.particles) particle.age = -1
    this.mesh.reset()
    this.activeParticles = this.activeClouds = 0
    this.cursor = 0
  }

  dispose() {
    this.mesh.dispose()
  }
}
