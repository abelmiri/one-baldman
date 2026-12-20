import * as THREE from 'three'
import RAPIER from '@dimforge/rapier3d'

import { GROUND_HEIGHT } from '../world/cityLayout'
import { offshore, SEA_FLOOR } from '../fluid/CityWater'
import { rubbleLayer } from './RubbleGeometry'

const PILE_SIZE = 5
// Fraction of a storey left after crushing, shared with the falling stack.
export const COMPACTION = 0.16

type Column = { body: RAPIER.RigidBody; floors: number; index: number }

export class RubblePiles {
  private mesh?: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
  private columns = new Map<string, Column>()
  constructor(private root: THREE.Group) {}

  // Each detached floor lands as four quarter-footprints. One fixed body
  // per site, one visual layer per five courses, including partial layers.
  deposit(world: RAPIER.World, point: THREE.Vector3Like, width: number, pitch: number, floors: number) {
    if (floors <= 0) return
    const span = width / 2
    const ix = Math.floor(point.x / span),
      iz = Math.floor(point.z / span)
    const key = ix + ',' + iz
    const x = (ix + 0.5) * span,
      z = (iz + 0.5) * span
    const base = offshore(x, z) ? SEA_FLOOR : GROUND_HEIGHT
    let column = this.columns.get(key)
    if (!column) {
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.fixed().setUserData('rubble-pile').setTranslation(x, base, z),
      )
      column = { body, floors: 0, index: -1 }
      this.columns.set(key, column)
    }
    const { body } = column
    const rise = pitch * COMPACTION
    while (floors > 0) {
      const partial = column.floors % PILE_SIZE
      const add = Math.min(floors, PILE_SIZE - partial)
      const height = (partial + add) * rise
      const y = (column.floors - partial) * rise + height / 2
      const angle = ((ix + iz * 3 + Math.floor(column.floors / PILE_SIZE)) * Math.PI) / 2
      const matrix = new THREE.Matrix4()
        .makeRotationY(angle)
        .scale(new THREE.Vector3(span / 12, height, span / 12))
        .setPosition(x, base + y, z)
      column.index = this.draw(matrix, partial ? column.index : -1)
      column.floors += add
      floors -= add
    }
    const half = (column.floors * rise) / 2
    if (!body.numColliders()) {
      world.createCollider(
        RAPIER.ColliderDesc.cuboid(span / 2, half, span / 2)
          .setTranslation(0, half, 0)
          .setFriction(1)
          .setRestitution(0),
        body,
      )
    } else {
      const collider = body.collider(0)
      collider.setHalfExtents({ x: span / 2, y: half, z: span / 2 })
      collider.setTranslationWrtParent({ x: 0, y: half, z: 0 })
    }
  }

  private draw(matrix: THREE.Matrix4, index: number) {
    const old = this.mesh
    if (!old || (index < 0 && old.count === old.instanceMatrix.count)) {
      const mesh = (this.mesh = new THREE.InstancedMesh(
        old?.geometry ?? rubbleLayer(),
        old?.material ?? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }),
        old ? old.count * 2 : 64,
      ))
      mesh.name = 'Compacted tower rubble'
      mesh.count = old?.count ?? 0
      mesh.castShadow = mesh.receiveShadow = true
      if (old) {
        mesh.instanceMatrix.array.set(old.instanceMatrix.array)
        old.removeFromParent()
        old.dispose()
      }
      this.root.add(mesh)
    }
    const mesh = this.mesh!
    if (index < 0) index = mesh.count++
    mesh.setMatrixAt(index, matrix)
    mesh.instanceMatrix.needsUpdate = true
    mesh.boundingSphere = null
    return index
  }

  dispose() {
    this.columns.clear()
    if (!this.mesh) return
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
    this.mesh.dispose()
    this.mesh = undefined
  }
}
