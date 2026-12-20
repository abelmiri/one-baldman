import * as THREE from 'three'
import { uploadInstances } from './InstanceUpdates'

const COUNT = 240
const STONE_COLORS = [0x807165, 0x9f8e7b, 0xb1a394, 0x665d55]

/** Sub-palm debris is visual only. Larger fragments use Rapier. */
export class FractureChips {
  private mesh = new THREE.InstancedMesh(
    new THREE.DodecahedronGeometry(1, 0),
    new THREE.MeshStandardMaterial({ roughness: 0.94, flatShading: true }),
    COUNT,
  )
  private chips = Array.from({ length: COUNT }, () => ({
    center: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    age: 0,
    life: 0,
    spin: 0,
    radius: 0,
    color: new THREE.Color(),
  }))
  private pose = new THREE.Object3D()
  private cursor = 0
  private active = false

  constructor(root: THREE.Group) {
    this.mesh.name = 'fracture-chips'
    this.mesh.userData.worldSpaceEffect = true
    this.mesh.frustumCulled = false
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    this.mesh.count = 0
    root.add(this.mesh)
  }

  burst(point: THREE.Vector3, normal: THREE.Vector3, speed: number, hot: boolean, width = 0) {
    this.active = true
    const power = THREE.MathUtils.clamp(speed / 40, 0.25, 1)
    const count = width ? 18 : hot ? 7 : Math.ceil(32 * power)
    for (let i = 0; i < count; i++) {
      const chip = this.chips[this.cursor++ % COUNT]
      chip.age = 0
      chip.life = 0.45 + Math.random() * 0.75
      chip.radius = (0.025 + 0.105 * Math.random()) * power
      chip.spin = Math.random() * 22 - 11
      chip.velocity.randomDirection()
      chip.center
        .copy(point)
        .addScaledVector(chip.velocity, power * 0.45)
        .addScaledVector(normal, 0.08)
      chip.velocity.multiplyScalar(power * (2 + 6 * Math.random())).addScaledVector(normal, 2 * power)
      chip.velocity.y += 1.6
      if (width) {
        const side = i % 4,
          sign = side < 2 ? 1 : -1
        const edge = (Math.random() - 0.5) * width
        chip.center.set(
          point.x + (side % 2 ? edge : (sign * width) / 2),
          point.y,
          point.z + (side % 2 ? (sign * width) / 2 : edge),
        )
        chip.velocity
          .copy(chip.center)
          .sub(point)
          .normalize()
          .multiplyScalar(2 + Math.random() * 7)
        chip.velocity.y = 1 + Math.random() * 4
        chip.radius = 0.04 + Math.random() * 0.09
        chip.life = 2 + Math.random() * 2
        chip.spin *= 0.45
      }
      chip.color.set(hot ? '#ff8731' : i % 3 ? '#ad967f' : '#65554b')
    }
  }

  recoil(point: THREE.Vector3, outward: THREE.Vector3) {
    this.active = true
    for (let i = 0; i < 9; i++) {
      const chip = this.chips[this.cursor++ % COUNT]
      chip.age = 0
      chip.life = 0.65 + Math.random() * 0.6
      chip.radius = 0.023 + Math.random() ** 2 * 0.1
      chip.spin = Math.random() * 27 - 13.5
      chip.velocity.randomDirection()
      chip.velocity.addScaledVector(outward, -chip.velocity.dot(outward))
      chip.center.copy(point).addScaledVector(chip.velocity, 0.4 * Math.random())
      chip.velocity.multiplyScalar(1.1 + 3.2 * Math.random()).addScaledVector(outward, 3.0 + Math.random() * 5.0)
      chip.color.set(i % 3 ? '#b8a18c' : '#736558')
    }
  }

  /** Palm-sized masonry uses the existing visual pool, not physics bodies. */
  storeyRubble(
    point: THREE.Vector3,
    width: number,
    depth: number,
    rotation: THREE.Quaternion,
    outward?: THREE.Vector3,
  ) {
    this.active = true
    const local = outward?.clone().applyQuaternion(rotation.clone().invert())
    const frontX = !!local && Math.abs(local.x) > Math.abs(local.z)
    const edge = Math.sign((frontX ? local?.x : local?.z) || 1)
    const radial = new THREE.Vector3()
    const lift = new THREE.Vector3(0, 1, 0)
    if (outward) lift.addScaledVector(outward, -lift.dot(outward))
    const pieces = 11
    for (let i = 0; i < pieces; i++) {
      const chip = this.chips[this.cursor++ % COUNT]
      chip.age = 0
      chip.life = 1.25 + Math.random() * 0.9
      chip.radius = 0.16 + Math.random() * 0.15
      chip.spin = 8 + Math.random() * 9
      if (outward) {
        const spread = ((i + 0.2 + 0.6 * Math.random()) / pieces - 0.5) * 0.92
        chip.center
          .set(
            frontX ? (edge * width) / 2 : spread * width,
            (Math.random() - 0.5) * 0.8,
            frontX ? spread * depth : (edge * depth) / 2,
          )
          .applyQuaternion(rotation)
          .add(point)
          .addScaledVector(outward, 0.14)
        chip.velocity.randomDirection()
        chip.velocity
          .addScaledVector(outward, -chip.velocity.dot(outward))
          .multiplyScalar(1.5 + Math.random() * 2)
          .addScaledVector(outward, 4.5 + Math.random() * 4.5)
          .addScaledVector(lift, 1.8)
      } else {
        const angle = ((i + Math.random() * 0.55) * 2 * Math.PI) / pieces
        const x = Math.cos(angle),
          z = Math.sin(angle)
        const boundary = 0.49 / Math.max(Math.abs(x), Math.abs(z))
        chip.center
          .set(x * width * boundary, (Math.random() - 0.5) * 0.65, z * depth * boundary)
          .applyQuaternion(rotation)
          .add(point)
        radial.set(x, 0, z).applyQuaternion(rotation)
        radial.setY(0).normalize()
        chip.velocity.copy(radial).multiplyScalar(3 + Math.random() * 6)
        chip.velocity.y = 1.4 + Math.random() * 3.2
      }
      chip.color.set(STONE_COLORS[i % STONE_COLORS.length])
    }
  }

  update(dt: number) {
    if (!this.active) return
    let count = 0
    for (const chip of this.chips) {
      if (chip.age >= chip.life) continue
      chip.age += dt
      chip.velocity.y -= 9.81 * dt
      chip.center.addScaledVector(chip.velocity, dt)
      if (chip.center.y < 0.1) {
        chip.center.y = 0.1
        chip.velocity.multiplyScalar(0.52)
        chip.velocity.y *= -0.65
      }
      const scale = chip.radius * (1 - THREE.MathUtils.smoothstep(chip.age / chip.life, 0.65, 1))
      this.pose.position.copy(chip.center)
      this.pose.rotation.set(chip.age * chip.spin, chip.spin, chip.age * 6)
      this.pose.scale.set(scale * 1.45, scale * 0.6, scale)
      this.pose.updateMatrix()
      this.mesh.setMatrixAt(count, this.pose.matrix)
      this.mesh.setColorAt(count++, chip.color)
    }
    this.active = count > 0
    this.mesh.count = count
    if (count) {
      uploadInstances(this.mesh.instanceMatrix, count)
      uploadInstances(this.mesh.instanceColor!, count)
    }
  }

  clear() {
    this.active = false
    this.mesh.count = this.cursor = 0
    for (const chip of this.chips) chip.life = 0
  }

  dispose() {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
    this.mesh.dispose()
  }
}
