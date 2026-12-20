import { FabricAir, fabricMaterial } from './FabricAir'
import * as THREE from 'three'
import RAPIER from '@dimforge/rapier3d'
import type { CapePattern } from './CapePattern'

type Scrap = {
  cloth: RAPIER.SoftBody
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
  faces: Uint32Array
  normals: Float32Array
  meanArea: number
  life: number
}

const HOLD_SECONDS = 30
const FADE_SECONDS = 1 / 3
export class CapeScraps {
  private pieces: Scrap[] = []
  private air = new FabricAir()
  private velocity = new THREE.Vector3()

  constructor(private scene: THREE.Scene) {}

  release(world: RAPIER.World, cloth: RAPIER.SoftBody, before: CapePattern, after: CapePattern, stiffness: number) {
    const n = before.count
    const lost = new Set(before.panels.filter(id => !after.has(Math.floor(id / n), id % n)))
    const positions = cloth.particlePositions(),
      velocities = cloth.particleVelocities()
    while (lost.size) {
      const first = lost.values().next().value!
      const queue = [first],
        vertices = new Map<number, number>()
      const indices: number[] = [],
        coords: number[] = []
      // Subdivide each lost panel so even a single scrap can bend at its centre.
      // Shared half-grid coordinates keep adjacent panels stitched together.
      const initial: number[] = [],
        motion: number[] = []
      const vertex = (id: number, x: number, y: number) => {
        const key = (2 * Math.floor(id / n) + x) * (2 * n) + 2 * (id % n) + y
        const existing = vertices.get(key)
        if (existing !== undefined) return existing
        const local = vertices.size
        vertices.set(key, local)
        for (const [source, target] of [
          [before.rest, coords],
          [positions, initial],
          [velocities, motion],
        ] as const) {
          for (let axis = 0; axis < 3; axis++) {
            const value = (offset: number) => source[before.particle[id + offset] * 3 + axis]
            target.push(
              THREE.MathUtils.lerp(
                THREE.MathUtils.lerp(value(0), value(n), x / 2),
                THREE.MathUtils.lerp(value(1), value(n + 1), x / 2),
                y / 2,
              ),
            )
          }
        }
        return local
      }
      while (queue.length) {
        const id = queue.pop()!
        if (!lost.has(id) || Math.floor(id / n) - Math.floor(first / n) > 2 || Math.abs((id % n) - (first % n)) > 1)
          continue
        lost.delete(id)
        for (let x = 0; x < 2; x++)
          for (let y = 0; y < 2; y++) {
            const a = vertex(id, x, y),
              b = vertex(id, x, y + 1),
              c = vertex(id, x + 1, y),
              d = vertex(id, x + 1, y + 1)
            indices.push(a, b, c, b, d, c)
          }
        queue.push(id + n, id - n, id + 1, id - 1)
      }
      const faces = new Uint32Array(indices)
      const desc = RAPIER.SoftBodyDesc.trimesh(new Float32Array(coords), faces)
      if (!desc) continue
      const panels = indices.length / 24
      const scrap = world.createSoftBody(
        desc
          .setShapeMatching(false)
          .setSelfContacts(false)
          .setMaterial(fabricMaterial(stiffness))
          .setAdditionalPgsIterations(1)
          .setParticleMass((1.2 * panels) / ((n - 1) ** 2 * vertices.size))
          .setParticleRadius(0.018)
          .setLinearDamping(0.3)
          .setSurfaceCollider(RAPIER.ColliderDesc.ball(0.018).setFriction(0.85).setCollisionGroups(0x00020009)),
      )
      for (let i = 0; i < vertices.size; i++) {
        scrap.setParticlePosition(i, this.velocity.fromArray(initial, i * 3))
        scrap.setParticleVelocity(i, this.velocity.fromArray(motion, i * 3).clampLength(0, 24))
      }
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute(
        'position',
        new THREE.Float32BufferAttribute(scrap.particlePositions(), 3).setUsage(THREE.DynamicDrawUsage),
      )
      geometry.setIndex(indices)
      const mesh = new THREE.Mesh(
        geometry,
        new THREE.MeshStandardMaterial({
          color: '#a6242e',
          side: THREE.DoubleSide,
          roughness: 0.88,
          transparent: true,
          depthWrite: false,
        }),
      )
      mesh.frustumCulled = false
      mesh.name = 'cape-scrap'
      this.scene.add(mesh)
      this.pieces.push({
        cloth: scrap,
        mesh,
        faces,
        normals: new Float32Array(coords.length),
        meanArea: (((1.67 * (1.38 + 0.924)) / 2) * panels) / ((n - 1) ** 2 * vertices.size),
        life: HOLD_SECONDS + FADE_SECONDS,
      })
    }
  }

  step(world: RAPIER.World, dt: number, air: number, heading: number, time: number) {
    const angle = THREE.MathUtils.degToRad(heading)
    const windX = Math.cos(angle),
      windZ = Math.sin(angle),
      speed = Math.max(0, air) * 0.29
    for (let i = this.pieces.length - 1; i >= 0; i--) {
      const piece = this.pieces[i]
      piece.life -= dt
      if (piece.life <= 0) {
        this.remove(world, i)
        continue
      }
      const { cloth, faces, normals, meanArea } = piece
      const positions = cloth.particlePositions(),
        velocities = cloth.particleVelocities()
      this.air.measure(positions, faces, normals)
      for (let j = 0; j < positions.length / 3; j++) {
        this.velocity.fromArray(velocities, j * 3)
        this.air.apply(this.velocity, j, positions, normals, dt, time, windX, windZ, speed, meanArea, 1)
        cloth.setParticleVelocity(j, this.velocity)
      }
    }
  }

  render() {
    for (const { cloth, mesh, life } of this.pieces) {
      const position = mesh.geometry.getAttribute('position')
      position.array.set(cloth.particlePositions())
      position.needsUpdate = true
      mesh.geometry.computeVertexNormals()
      mesh.material.opacity = Math.min(1, life / FADE_SECONDS)
    }
  }

  private remove(world: RAPIER.World, index: number) {
    const { mesh, cloth } = this.pieces.splice(index, 1)[0]
    world.removeSoftBody(cloth)
    mesh.removeFromParent()
    mesh.geometry.dispose()
    mesh.material.dispose()
  }

  clear(world: RAPIER.World) {
    while (this.pieces.length) this.remove(world, 0)
  }
}
