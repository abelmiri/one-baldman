import * as THREE from 'three'
import { uploadInstances } from './InstanceUpdates.ts'
import { fireMaterial } from './FireMaterial.ts'

type Fire = {
  seed: number
  smoke: { age: number; position: THREE.Vector3; cleared: boolean }[]
  point: THREE.Vector3
  age: number
  duration: number
  size: number
  flames: number
  explosion: boolean
  anchors?: THREE.Vector3[]
  owner?: object
}
const MAX_FIRES = 96
const GROUND_FLAMES = 40
const SMOKE = 16
const SMOKE_LIFE = 2.4
const CAPACITY = MAX_FIRES * (GROUND_FLAMES + SMOKE)

/** Bounded billboard pool shared by vegetation fires and vehicle explosions. */
export class FireEffects {
  private fires: Fire[] = []
  private mesh: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.ShaderMaterial>
  private pose = new THREE.Object3D()
  private wind = new THREE.Vector3()
  private particles = new THREE.InstancedBufferAttribute(new Float32Array(CAPACITY * 4), 4)
  constructor(root: THREE.Group) {
    const geometry = new THREE.PlaneGeometry(1, 1)
    geometry.setAttribute('particle', this.particles)
    this.mesh = new THREE.InstancedMesh(geometry, fireMaterial(), CAPACITY)
    // Composite dust over the fire even when the two instance batches sort by their origins.
    this.mesh.renderOrder = -1
    this.mesh.name = 'vegetation-fire-and-car-explosions'
    this.mesh.userData.worldSpaceEffect = true
    this.mesh.frustumCulled = false
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.particles.setUsage(THREE.DynamicDrawUsage)
    this.mesh.count = 0
    root.add(this.mesh)
  }
  isBurning(owner: object) {
    return this.fires.some(fire => fire.owner === owner)
  }

  get canSpread() {
    // Reserve room for direct hits and explosions.
    return this.fires.length < MAX_FIRES - 12
  }

  igniteGround(point: THREE.Vector3) {
    return this.addFire(point, 1.85, GROUND_FLAMES, 1.6)
  }

  ignite(point: THREE.Vector3, size: number, explosion = false, anchors?: THREE.Vector3[], owner?: object) {
    this.addFire(point, size, 24, 2.5, explosion, anchors, owner)
  }

  private addFire(
    point: THREE.Vector3,
    size: number,
    flames: number,
    spacing: number,
    explosion = false,
    anchors?: THREE.Vector3[],
    owner?: object,
  ) {
    if (owner && this.fires.some(fire => fire.owner === owner)) return
    if (
      !owner &&
      !explosion &&
      this.fires.some(fire => !fire.owner && !fire.explosion && fire.point.distanceToSquared(point) < spacing ** 2)
    )
      return
    if (this.fires.length >= MAX_FIRES) this.fires.shift()
    this.fires.push({
      seed: Math.random() * 100,
      smoke: Array.from({ length: SMOKE }, (_, i) => ({
        age: (-i * SMOKE_LIFE) / SMOKE,
        position: new THREE.Vector3(),
        cleared: false,
      })),
      point: point.clone(),
      age: 0,
      duration: explosion ? 1.2 : 14,
      size,
      flames,
      explosion,
      anchors,
      owner,
    })
    return true
  }
  setWind(speed: number, degrees: number) {
    const angle = THREE.MathUtils.degToRad(degrees)
    this.wind.set(Math.cos(angle), 0, Math.sin(angle)).multiplyScalar(Math.max(0, speed) * 0.29)
  }

  blow(
    origin: THREE.Vector3,
    axis: THREE.Vector3,
    range: number,
    extinguished: (point: THREE.Vector3, owner?: object) => void,
  ) {
    if (!this.fires.length) return
    const offset = new THREE.Vector3()
    const inside = (point: THREE.Vector3) => {
      const along = offset.subVectors(point, origin).dot(axis)
      return along >= 0 && along < range && offset.lengthSq() - along * along <= (1.2 + along / 9) ** 2
    }
    for (let i = this.fires.length - 1; i >= 0; i--) {
      const fire = this.fires[i]
      if (inside(fire.point) || fire.anchors?.some(inside)) {
        this.fires.splice(i, 1)
        extinguished(fire.point, fire.owner)
      } else {
        for (const puff of fire.smoke) if (puff.age > 0 && inside(puff.position)) puff.cleared = true
      }
    }
    this.update(0)
  }

  private draw(index: number, width: number, height: number, kind: number, seed: number, time: number, alpha: number) {
    this.pose.scale.set(width, height, 1)
    this.pose.updateMatrix()
    this.mesh.setMatrixAt(index, this.pose.matrix)
    this.particles.setXYZW(index, kind, seed, time, alpha)
  }

  update(dt: number) {
    const elapsed = Math.max(0, dt)
    let live = 0
    let index = 0
    const pos = this.pose.position
    for (const fire of this.fires) {
      fire.age += elapsed
      if (fire.age >= fire.duration) continue
      this.fires[live++] = fire
      const growth = fire.owner || fire.flames === GROUND_FLAMES ? THREE.MathUtils.smoothstep(fire.age, 0, 0.75) : 1
      const fade = Math.min(1, (fire.duration - fire.age) / 2) * (0.25 + 0.75 * growth)
      const scale = fire.size * (0.45 + 0.55 * growth)
      for (let i = 0; i < fire.flames; i++) {
        const seed = fire.seed + i * 2.4
        const anchor = fire.anchors?.[Math.floor((i * fire.anchors.length) / fire.flames)]
        pos.copy(anchor ?? fire.point)
        if (fire.explosion) {
          const radius = scale * fire.age * 3
          pos.x += Math.sin(seed) * radius
          pos.z += Math.cos(seed) * radius
          pos.y += 0.3 + Math.sin(i * 1.7) * radius
          const size = scale * (0.7 + fire.age * 2)
          this.draw(index++, size, size, 2, seed, fire.age, fade * (1 - fire.age / fire.duration))
          continue
        }
        const spread = Math.sqrt((i + 0.5) / fire.flames)
        const radius = scale * spread * (anchor ? 0.13 : 0.58)
        pos.x += Math.sin(seed) * radius
        pos.z += Math.cos(seed) * radius
        const flicker = 1 + 0.18 * Math.sin(seed * 3 + fire.age * 8) + 0.12 * Math.sin(seed + fire.age * 13)
        const height = scale * (anchor ? 1.86 : 2.1 - spread * 1.18) * flicker
        pos.y += height * 0.4
        this.draw(index++, scale * (anchor ? 1.22 : 0.64), height, 0, seed, fire.age, fade * 0.85)
      }
      // Integrate each puff independently so a change of wind bends the plume gradually.
      for (const [i, puff] of fire.smoke.entries()) {
        const previous = puff.age
        puff.age += elapsed
        if (puff.age <= 0) continue
        const angle = fire.seed + i * 2.4
        if (previous <= 0 || puff.age >= SMOKE_LIFE) {
          puff.age %= SMOKE_LIFE
          puff.cleared = false
          const anchor = fire.anchors?.[Math.floor((i * fire.anchors.length) / SMOKE)]
          puff.position.copy(anchor ?? fire.point)
          puff.position.y += scale * (anchor ? 1.05 : 0.66)
          puff.position.x += Math.cos(angle) * scale * 0.27
          puff.position.z += Math.sin(angle) * scale * 0.27
        }
        if (puff.cleared) continue
        const step = Math.min(elapsed, puff.age)
        const phase = puff.age / SMOKE_LIFE
        puff.position.addScaledVector(this.wind, step)
        puff.position.y += step * fire.size * 1.42
        pos.copy(puff.position)
        const size = fire.size * ((fire.owner ? 1.65 : 0.87) + 1.86 * phase)
        const opacity = THREE.MathUtils.smoothstep(phase, 0, 0.18) * (1 - phase) ** 1.25
        this.draw(index++, size, size, 1, angle, fire.age, fade * opacity * (fire.owner ? 1 : 0.65))
      }
    }
    this.fires.length = live
    this.mesh.count = index
    if (index) {
      uploadInstances(this.mesh.instanceMatrix, index)
      uploadInstances(this.particles, index)
    }
  }
  reset() {
    this.fires.length = 0
    this.mesh.count = 0
  }
  dispose() {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
    this.mesh.dispose()
  }
}
