import { movingSurfaces } from './FallingStoreys'
import * as THREE from 'three'
import RAPIER from '@dimforge/rapier3d'

export type PressureHit = {
  collider: RAPIER.Collider
  point: THREE.Vector3
  normal: THREE.Vector3
  speed: number
}

/** Sample the visible cone against Rapier's spatial index. Loose rubble
 * absorbs a kick but does not shield the entire wall behind it. */
export function pressureWave(
  world: RAPIER.World,
  origin: THREE.Vector3,
  axis: THREE.Vector3,
  range: number,
  speed: number,
  resolve: (collider: RAPIER.Collider) => object | undefined,
) {
  const up = Math.abs(axis.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : THREE.Object3D.DEFAULT_UP
  const right = new THREE.Vector3().crossVectors(axis, up).normalize()
  const vertical = new THREE.Vector3().crossVectors(right, axis)
  const direction = new THREE.Vector3()
  const ray = new RAPIER.Ray(origin, direction)
  const hits = new Map<object, PressureHit>()
  const scenery = (collider: RAPIER.Collider) =>
    movingSurfaces.has(collider) || !!((collider.collisionGroups() >>> 16) & 1)
  for (let i = 0; i <= 32; i++) {
    const radius = Math.sqrt(i / 32),
      angle = i * 2.399963
    direction
      .copy(axis)
      .addScaledVector(right, (radius * Math.cos(angle)) / 9)
      .addScaledVector(vertical, (radius * Math.sin(angle)) / 9)
      .normalize()
    const maxDistance = range / direction.dot(axis)
    const surface = world.castRayAndGetNormal(
      ray,
      maxDistance,
      true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS | RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC,
      undefined,
      undefined,
      undefined,
      scenery,
    )
    const record = (hit: RAPIER.RayColliderIntersection) => {
      const key = resolve(hit.collider)
      if (!key) return true
      const pressure = speed * (1 - (0.52 * hit.timeOfImpact) / maxDistance) * (1 - 0.4 * radius ** 2)
      if (pressure > (hits.get(key)?.speed ?? 0)) {
        const normal = new THREE.Vector3().copy(hit.normal)
        if (!normal.lengthSq()) normal.copy(axis).negate()
        hits.set(key, {
          collider: hit.collider,
          speed: pressure,
          normal,
          point: origin.clone().addScaledVector(direction, hit.timeOfImpact),
        })
      }
      return true
    }
    if (surface) record(surface)
    world.intersectionsWithRay(
      ray,
      surface?.timeOfImpact ?? maxDistance,
      true,
      record,
      RAPIER.QueryFilterFlags.ONLY_DYNAMIC | RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined,
      undefined,
      undefined,
      scenery,
    )
  }
  return [...hits.values()].sort((a, b) => b.speed - a.speed)
}
