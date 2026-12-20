import * as THREE from 'three'
import RAPIER from '@dimforge/rapier3d'

import { GROUND_HEIGHT } from '../world/cityLayout'
import { offshore, SEA_FLOOR } from '../fluid/CityWater'
import { rubbleLayer, rubbleSurface } from './RubbleGeometry'

const PILE_SIZE = 5
// Fraction of a storey left after crushing, shared with the falling stack.
export const COMPACTION = 0.16

const surface = rubbleSurface()
const indices = new Uint32Array(surface.indices)
type Column = {
  body: RAPIER.RigidBody
  floors: number
  layers: number[]
  landing: THREE.Vector2
  direction: THREE.Vector2
}

export class RubblePiles {
  private mesh?: THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
  private columns = new Map<string, Column>()
  constructor(private root: THREE.Group) {}

  // Each detached floor lands as four quarter-footprints. One fixed body
  // per site, one visual layer per five courses, including partial layers.
  deposit(
    world: RAPIER.World,
    point: THREE.Vector3Like,
    width: number,
    pitch: number,
    floors: number,
    fall?: THREE.Vector3Like,
  ) {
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
      column = { body, floors: 0, layers: [], landing: new THREE.Vector2(), direction: new THREE.Vector2() }
      this.columns.set(key, column)
    }
    const { body, layers, landing, direction } = column
    column.floors += floors
    // Weight by courses so splitting a landing into several deposits has no effect.
    landing.lerp(new THREE.Vector2(point.x, point.z), floors / column.floors)
    if (fall) direction.addScaledVector(new THREE.Vector2(fall.x, fall.z).normalize(), floors)
    const seed = Math.sin(ix * 73.4 + iz * 41.7) * 1357
    const variation = seed - Math.floor(seed) - 0.5
    const angle = direction.lengthSq() > 0.001 ? -direction.angle() + variation * 0.62 : seed
    const coherence = direction.length() / column.floors
    const sx = (span / 12) * (0.91 + 0.21 * coherence + variation * 0.14)
    const sz = (span / 12) * (1.08 - 0.12 * coherence - variation * 0.18)
    const rise = pitch * COMPACTION
    const matrix = new THREE.Matrix4()
    // Sink a partial upper layer into the previous one so the slopes meet
    // all the way around the perimeter, even for a single extra course.
    const height = Math.min(column.floors, PILE_SIZE) * rise
    const count = Math.ceil(column.floors / PILE_SIZE)
    // Spread the lower courses out under the load, keeping very tall
    // collapses within the neighbourhood of their actual landings.
    const load = column.floors / PILE_SIZE - 1
    const spread = Math.min(0.56, Math.max(0, load * 0.21))
    const crown = 1 - spread * 0.44
    for (let i = 0; i < count; i++) {
      const top = Math.min(column.floors, (i + 1) * PILE_SIZE) * rise
      const scale = crown + (load > 0 ? spread * Math.max(0, 1 - i / load) : 0)
      matrix
        .makeRotationY(angle)
        .scale(new THREE.Vector3(sx * scale, height, sz * scale))
        .setPosition(landing.x, base + top - height / 2, landing.y)
      layers[i] = this.draw(matrix, layers[i] ?? -1)
    }

    // Only the exposed surface needs collision. Extend its outer wall to ground.
    const vertices = new Float32Array(surface.vertices.length)
    const v = new THREE.Vector3()
    const origin = new THREE.Vector3(x, base, z)
    const rim = new THREE.Vector3()
    for (let i = 0; i < vertices.length; i += 3) {
      v.fromArray(surface.vertices, i)
      if (v.y < -0.5) {
        // Clip the bottom layer's flared skirt at ground height.
        rim.fromArray(surface.vertices, i - 3 * surface.ringSize)
        v.lerp(rim, 1 / (rim.y + 1.5)).multiplyScalar((crown + spread) / crown)
        v.y = 0.5 - (column.floors * rise) / height
      }
      v.applyMatrix4(matrix).sub(origin)
      v.toArray(vertices, i)
    }
    if (body.numColliders()) body.collider(0).setShape(new RAPIER.TriMesh(vertices, indices))
    else world.createCollider(RAPIER.ColliderDesc.trimesh(vertices, indices).setFriction(1).setRestitution(0), body)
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
