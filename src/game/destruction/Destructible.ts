import type * as THREE from 'three'
import type RAPIER from '@dimforge/rapier3d'
import type { CarveInput } from './LaserCarving'

export type Tower = {
  center: THREE.Vector3
  width: number
  depth?: number
  rotation?: THREE.Quaternion
  floors: number
  pitch: number
  footprint: { height: number }
}

export type DestructiblePart = {
  geometry: THREE.BufferGeometry
  matrix: THREE.Matrix4
  color: THREE.Color
  fractureParts?: { geometry: THREE.BufferGeometry; matrix: THREE.Matrix4 }[]
  mesh?: THREE.InstancedMesh
  index?: number
  structural?: boolean
}
export type Destructible = {
  kind: CarveInput['kind']
  parts: DestructiblePart[]
  colliders: RAPIER.Collider[]
  damaged: boolean
  transform?: THREE.Object3D
  stop?: () => void
  tower?: Tower
  towerDebris?: boolean
  supportLength?: number
  velocity?: THREE.Vector3
}
