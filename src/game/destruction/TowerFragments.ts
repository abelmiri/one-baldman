import * as THREE from 'three'

type Fragment = {
  position: THREE.Vector3
  rotation: THREE.Quaternion
  size: THREE.Vector3
  velocity: THREE.Vector3
  spin: THREE.Vector3
  color: THREE.Color
  age: number
  lifetime: number
}

// Short-lived facade fragments share one draw call. Heavy slabs and ejected
// concrete still use Rapier, even when many storeys break in the same frame.
export class TowerFragments {
  private cursor = 0
  private pieces: Fragment[] = []
  private mesh: THREE.InstancedMesh
  private pose = new THREE.Matrix4()
  private position = new THREE.Vector3()
  private rotation = new THREE.Quaternion()
  private size = new THREE.Vector3()
  private angles = new THREE.Euler()

  constructor(root: THREE.Group, material: THREE.Material) {
    this.mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), material, 2048)
    this.mesh.name = 'Falling tower facade'
    this.mesh.frustumCulled = false
    this.mesh.count = 0
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    root.add(this.mesh)
  }

  breakPanel(matrix: THREE.Matrix4, color: THREE.Color, center: THREE.Vector3, speed = 0) {
    const size = new THREE.Vector3()
    const rotation = new THREE.Quaternion()
    matrix.decompose(this.position, rotation, size)
    // Leave the broad horizontal slabs to the existing compaction model.
    if (Math.min(size.x, size.z) > 3) return
    const nx = Math.ceil(size.x / 2.6),
      ny = Math.ceil(size.y / 2),
      nz = Math.ceil(size.z / 2.6)
    size.divide(new THREE.Vector3(nx, ny, nz))
    const random = () => Math.random() * 2 - 1
    for (let x = 0; x < nx; x++)
      for (let y = 0; y < ny; y++)
        for (let z = 0; z < nz; z++) {
          // Reuse slots in a cascade so later floors still break visibly.
          const index = this.pieces.length < this.mesh.instanceMatrix.count ? this.pieces.length : this.cursor
          this.cursor = (index + 1) % this.mesh.instanceMatrix.count
          const position = new THREE.Vector3(
            (x + 0.5) / nx - 0.5,
            (y + 0.5) / ny - 0.5,
            (z + 0.5) / nz - 0.5,
          ).applyMatrix4(matrix)
          const velocity = position
            .clone()
            .sub(center)
            .setY(0)
            .normalize()
            .multiplyScalar(2.7 + random())
          velocity.x += random()
          velocity.z += random()
          velocity.y = -Math.min(12, speed) - Math.random()
          this.pieces[index] = {
            position,
            rotation,
            size,
            velocity,
            color,
            spin: new THREE.Vector3(random(), random(), random()).multiplyScalar(3),
            age: 0,
            lifetime: 0.95 + random() * 0.23,
          }
          this.mesh.setMatrixAt(index, this.pose.compose(position, rotation, size))
          this.mesh.setColorAt(index, color)
        }
    this.mesh.count = this.pieces.length
    this.mesh.instanceMatrix.needsUpdate = true
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true
  }

  step(dt: number) {
    if (!this.pieces.length) return
    let count = 0
    for (const piece of this.pieces) {
      const t = (piece.age += dt)
      if (t >= piece.lifetime) continue
      this.position.copy(piece.position).addScaledVector(piece.velocity, t)
      this.position.y -= 4.905 * t * t
      const { x, y, z } = piece.spin
      this.rotation.setFromEuler(this.angles.set(x * t, y * t, z * t)).multiply(piece.rotation)
      this.size.copy(piece.size).multiplyScalar(1 - THREE.MathUtils.smoothstep(t / piece.lifetime, 0.38, 1))
      this.mesh.setMatrixAt(count, this.pose.compose(this.position, this.rotation, this.size))
      if (this.pieces[count] !== piece) this.mesh.setColorAt(count, piece.color)
      this.pieces[count++] = piece
    }
    if (count !== this.mesh.count) this.mesh.instanceColor!.needsUpdate = true
    this.mesh.count = this.pieces.length = count
    this.mesh.instanceMatrix.needsUpdate = true
  }

  dispose() {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.dispose()
  }
}
