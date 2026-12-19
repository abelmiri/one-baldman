import * as THREE from 'three'

const COUNT = 240

/** Sub-palm debris is visual only. Larger fragments use Rapier. */
export class FractureChips {
  private mesh = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1, 0),
    new THREE.MeshStandardMaterial({ roughness: .94, flatShading: true }), COUNT)
  private chips = Array.from({ length: COUNT }, () => ({
    center: new THREE.Vector3(), velocity: new THREE.Vector3(), age: 0, life: 0,
    spin: 0, radius: 0, color: new THREE.Color(),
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
    const power = THREE.MathUtils.clamp(speed / 40, .25, 1)
    const count = width ? 18 : hot ? 7 : Math.ceil(32 * power)
    for (let i = 0; i < count; i++) {
      const chip = this.chips[this.cursor++ % COUNT]
      chip.age = 0
      chip.life = .45 + Math.random() * .75
      chip.radius = (.025 + .105 * Math.random()) * power
      chip.spin = Math.random() * 22 - 11
      chip.velocity.randomDirection()
      chip.center.copy(point).addScaledVector(chip.velocity, power * .45).addScaledVector(normal, .08)
      chip.velocity.multiplyScalar(power * (2 + 6 * Math.random())).addScaledVector(normal, 2 * power)
      chip.velocity.y += 1.6
      if (width) {
        const side = i % 4, sign = side < 2 ? 1 : -1
        const edge = (Math.random() - .5) * width
        chip.center.set(point.x + (side % 2 ? edge : sign * width / 2), point.y,
          point.z + (side % 2 ? sign * width / 2 : edge))
        chip.velocity.copy(chip.center).sub(point).normalize().multiplyScalar(2 + Math.random() * 7)
        chip.velocity.y = Math.random() * 5
        chip.radius = .18 + Math.random() * .85
        chip.life = 2 + Math.random() * 2
        chip.spin *= .45
      }
      chip.color.set(hot ? '#ff8731' : i % 3 ? '#ad967f' : '#65554b')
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
      if (chip.center.y < .1) {
        chip.center.y = .1
        chip.velocity.multiplyScalar(.52)
        chip.velocity.y *= -.65
      }
      const scale = chip.radius * (1 - THREE.MathUtils.smoothstep(chip.age / chip.life, .65, 1))
      this.pose.position.copy(chip.center)
      this.pose.rotation.set(chip.age * chip.spin, chip.spin, chip.age * 6)
      this.pose.scale.set(scale * 1.45, scale * .6, scale)
      this.pose.updateMatrix()
      this.mesh.setMatrixAt(count, this.pose.matrix)
      this.mesh.setColorAt(count++, chip.color)
    }
    this.active = count > 0
    this.mesh.count = count
    if (count) {
      this.mesh.instanceMatrix.needsUpdate = true
      this.mesh.instanceColor!.needsUpdate = true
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
