import * as THREE from 'three'
import type { Tower } from './Destructible'

const up = new THREE.Vector3(0, 1, 0)

/** Plane under a compacted course. A falling floor's rotated up axis points
 * toward its low edge. Work in the same yaw-aligned space as cutLevel. */
export class CrushPlane {
  readonly rotation: THREE.Quaternion
  readonly drop: number
  private gradient: THREE.Vector3
  private center: THREE.Vector3

  constructor(tower: Tower, point: THREE.Vector3, normal: THREE.Vector3, speed: number) {
    const { width, depth = width, pitch } = tower
    const inverse = tower.rotation?.clone().invert() ?? new THREE.Quaternion()
    this.center = tower.center.clone().applyQuaternion(inverse)
    const contact = point.clone().applyQuaternion(inverse).sub(this.center)
    const slope = normal.clone().applyQuaternion(inverse)
    slope.divideScalar(Math.max(0.1, slope.y)).setY(0)
    // Resolve a steep strike one storey at a time, keeping the high edge
    // supported and the low edge above the next floor.
    const span = (Math.abs(slope.x) * width + Math.abs(slope.z) * depth) / 2
    const limit = pitch * 0.46
    if (span > limit) slope.multiplyScalar(limit / span)
    const extent = Math.min(span, limit)
    const penetration = pitch * Math.min(0.92, speed / 13)
    this.drop = THREE.MathUtils.clamp(penetration - slope.dot(contact), extent, pitch * 0.92 - extent)
    this.gradient = slope
    const axis = slope.clone().setY(1).normalize()
    if (tower.rotation) axis.applyQuaternion(tower.rotation)
    this.rotation = new THREE.Quaternion().setFromUnitVectors(up, axis)
  }

  /** Approximate the cut with bounded box strips so the same instanced
   * panels and cuboid colliders can still be hit and detached later. */
  clip(box: THREE.Box3, top: number, removed?: THREE.Box3[]) {
    const { min, max } = box
    const { x, z } = this.gradient
    const height = (u: number, v: number) => top - this.drop - x * (u - this.center.x) - z * (v - this.center.z)
    const dx = max.x - min.x,
      dz = max.z - min.z
    const sx = Math.abs(dx * x),
      sz = Math.abs(dz * z)
    const middle = height(min.x + dx / 2, min.z + dz / 2)
    if (max.y <= middle - (sx + sz) / 2) return
    const parts: THREE.Box3[] = []
    if (min.y >= middle + (sx + sz) / 2) return parts
    const strips = (rise: number) => THREE.MathUtils.clamp(Math.ceil(rise / 0.38), 1, 8)
    const nx = strips(sx),
      nz = strips(sz)
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < nz; j++) {
        const u = min.x + (dx * i) / nx,
          v = min.z + (dz * j) / nz
        const y = Math.min(max.y, height(u + dx / (2 * nx), v + dz / (2 * nz)))
        if (removed && max.y - y > 0.001)
          removed.push(
            new THREE.Box3(
              new THREE.Vector3(u, y - min.y > 0.06 ? y : min.y, v),
              new THREE.Vector3(u + dx / nx, max.y, v + dz / nz),
            ),
          )
        if (y - min.y > 0.06)
          parts.push(new THREE.Box3(new THREE.Vector3(u, min.y, v), new THREE.Vector3(u + dx / nx, y, v + dz / nz)))
      }
    }
    return parts
  }
}
