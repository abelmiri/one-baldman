import * as THREE from 'three'
import RAPIER from '@dimforge/rapier3d'
import type { CapePattern } from './CapePattern'

type Scrap = {
  cloth: RAPIER.SoftBody
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>
  life: number
}

/** Detached pieces retain the motion and curvature of the parent cloth.
 * Bound the dynamic debris to three short-lived patches, each at most 3x3 cells. */
export class CapeScraps {
  private pieces: Scrap[] = []
  private velocity = new THREE.Vector3()

  constructor(private scene: THREE.Scene) {}

  release(world: RAPIER.World, cloth: RAPIER.SoftBody, before: CapePattern, after: CapePattern) {
    const n = before.count
    const lost = new Set(before.panels.filter(id => !after.has(Math.floor(id / n), id % n)))
    const positions = cloth.particlePositions(), velocities = cloth.particleVelocities()
    let spawned = 0
    while (lost.size && spawned < 3) {
      const first = lost.values().next().value!
      const queue = [first], vertices = new Map<number, number>()
      const indices: number[] = [], coords: number[] = []
      const vertex = (id: number) => {
        let local = vertices.get(id)
        if (local === undefined) {
          const start = before.particle[id] * 3
          local = vertices.size
          vertices.set(id, local)
          coords.push(before.rest[start], before.rest[start+1], before.rest[start+2])
        }
        return local
      }
      while (queue.length) {
        const id = queue.pop()!
        if (!lost.has(id) || Math.floor(id / n) - Math.floor(first / n) > 2 || Math.abs(id % n - first % n) > 1) continue
        lost.delete(id)
        const a = vertex(id), b = vertex(id+1), c = vertex(id+n), d = vertex(id+n+1)
        indices.push(a,b,c, b,d,c)
        queue.push(id+n, id-n, id+1, id-1)
      }
      const desc = RAPIER.SoftBodyDesc.trimesh(new Float32Array(coords), new Uint32Array(indices))
      if (!desc) continue
      if (this.pieces.length === 3) this.remove(world, 0)
      const scrap = world.createSoftBody(desc.setShapeMatching(false).setSelfContacts(false)
        .setParticleMass(.007).setParticleRadius(.012).setLinearDamping(1.45)
        .setSurfaceCollider(RAPIER.ColliderDesc.ball(.012).setCollisionGroups(0x00020001)))
      for (const [id, local] of vertices) {
        const at = before.particle[id] * 3
        scrap.setParticlePosition(local, this.velocity.fromArray(positions, at))
        this.velocity.fromArray(velocities, at).clampLength(0, 24)
        this.velocity.y += 1.5 * Math.sin(id * 1.7)
        scrap.setParticleVelocity(local, this.velocity)
      }
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(scrap.particlePositions(), 3).setUsage(THREE.DynamicDrawUsage))
      geometry.setIndex(indices)
      const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
        color: '#a6242e', side: THREE.DoubleSide, roughness: .88, transparent: true, depthWrite: false,
      }))
      mesh.frustumCulled = false
      mesh.name = 'cape-scrap'
      this.scene.add(mesh)
      this.pieces.push({ cloth: scrap, mesh, life: 1.8 })
      spawned++
    }
  }

  step(world: RAPIER.World, dt: number, air: number, heading: number) {
    for (let i = this.pieces.length - 1; i >= 0; i--) {
      const piece = this.pieces[i]
      piece.life -= dt
      if (piece.life <= 0) { this.remove(world, i); continue }
      const angle = THREE.MathUtils.degToRad(heading)
      this.velocity.set(Math.cos(angle), .08, Math.sin(angle)).multiplyScalar(air * .003)
      piece.cloth.resetForces(true)
      piece.cloth.addForce(this.velocity, true)
    }
  }

  render() {
    for (const { cloth, mesh, life } of this.pieces) {
      const position = mesh.geometry.getAttribute('position')
      position.array.set(cloth.particlePositions())
      position.needsUpdate = true
      mesh.geometry.computeVertexNormals()
      mesh.material.opacity = Math.min(1, life * 3)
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
