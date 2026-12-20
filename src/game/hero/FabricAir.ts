import * as THREE from 'three'
import RAPIER from '@dimforge/rapier3d'

export function fabricMaterial(stiffness: number) {
  const material = RAPIER.SoftBodyMaterial.uniform(stiffness, 1)
  material.bendSoftness = { naturalFrequency: stiffness * 0.3, dampingRatio: 0.8 }
  return material
}

/** Shared wind field and two-sided drag for attached and torn cloth. */
export class FabricAir {
  private position = new THREE.Vector3()
  private normal = new THREE.Vector3()
  private across = new THREE.Vector3()
  private down = new THREE.Vector3()
  private airVelocity = new THREE.Vector3()
  private relativeAir = new THREE.Vector3()

  measure(positions: Float32Array, faces: Uint32Array, normals: Float32Array) {
    // Sum oriented triangle areas. Folded faces shield each other, and
    // particles on a torn edge catch less air for the same particle mass.
    normals.fill(0)
    for (let f = 0; f < faces.length; f += 3) {
      const a = faces[f] * 3,
        b = faces[f + 1] * 3,
        c = faces[f + 2] * 3
      this.position.fromArray(positions, a)
      this.down.fromArray(positions, b).sub(this.position)
      this.across.fromArray(positions, c).sub(this.position)
      this.normal.crossVectors(this.down, this.across)
      for (let j = f; j < f + 3; j++) {
        const at = faces[j] * 3
        normals[at] += this.normal.x
        normals[at + 1] += this.normal.y
        normals[at + 2] += this.normal.z
      }
    }
  }

  apply(
    velocity: THREE.Vector3,
    i: number,
    positions: Float32Array,
    normals: Float32Array,
    dt: number,
    time: number,
    windX: number,
    windZ: number,
    windSpeed: number,
    meanArea: number,
    exposure: number,
    groundStride = 0,
    wake?: THREE.Vector3,
  ) {
    this.normal.fromArray(normals, i * 3)
    const area = this.normal.length()
    if (area > 0) this.normal.multiplyScalar(1 / area)
    const pressureScale = Math.min(1.6, area / (6 * meanArea))
    this.position.fromArray(positions, i * 3)
    // Advect gusts along the wind, with a slower crosswind eddy and
    // independent vertical fluctuations at the exposed hem.
    const along = windX * this.position.x + windZ * this.position.z
    const side = windX * this.position.z - windZ * this.position.x
    const phase = time * 2.1 - along * 0.72
    const eddy = phase * 1.83 + side * 2.4 - this.position.y * 1.7
    const gust = 1 + 0.16 * Math.sin(phase) + 0.09 * Math.sin(eddy)
    this.airVelocity.set(windX, 0, windZ).multiplyScalar(windSpeed * gust)
    const flutter = windSpeed * exposure * (0.16 * Math.sin(eddy) + 0.07 * Math.sin(phase * 3 - side))
    this.airVelocity.x -= windZ * flutter
    this.airVelocity.z += windX * flutter
    this.airVelocity.y =
      windSpeed * exposure * (0.09 + 0.19 * Math.sin(eddy * 0.8 - exposure * 3) + 0.08 * Math.sin(phase * 2.7 + side)) +
      2.3 * groundStride * exposure ** 2
    if (wake) this.airVelocity.add(wake)
    this.relativeAir.copy(velocity).sub(this.airVelocity)
    const normalSpeed = this.relativeAir.dot(this.normal)
    // Implicit quadratic drag cannot overshoot the air velocity at full boost.
    // Normal pressure dominates; light tangential drag lets cloth stream out.
    const normalDrag = pressureScale * (0.85 + 3.7 * groundStride * exposure) * Math.abs(normalSpeed) * dt
    const skinDrag =
      pressureScale * (0.025 + 0.08 * exposure * Math.min(1, windSpeed / 4)) * this.relativeAir.length() * dt
    this.relativeAir
      .addScaledVector(this.normal, (-normalSpeed * normalDrag) / (1 + normalDrag))
      .multiplyScalar(1 / (1 + skinDrag))
    velocity.copy(this.airVelocity).add(this.relativeAir)
  }
}
