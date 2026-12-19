import { subtractBox } from './TowerDamage'
import * as THREE from 'three'
import RAPIER from '@dimforge/rapier3d'

// Scale acceleration quadratically to preserve the trajectory at a faster pace.
export const FALL_RATE = 1.12
export const BUILDING_GRAVITY_SCALE = FALL_RATE ** 2

// Follow the loudest moving section, independent of the number of bodies.
export function collapseGain(distance: number, speed: number) {
  const range = Math.max(0, 1 - distance / 200)
  return range * range * Math.min(1, speed / 3) * (.55 + .45 * Math.min(1, speed / 28))
}

export type FractureSurface = (collider: RAPIER.Collider, normal: THREE.Vector3, impulsePerMass: number) => boolean
export type Strike = (collider: RAPIER.Collider, point: THREE.Vector3, normal: THREE.Vector3, speed: number) => void
type Panel = { matrix: THREE.Matrix4; mesh: THREE.InstancedMesh; index: number }
type Section = {
  body: RAPIER.RigidBody; pieces: Panel[]; center: THREE.Vector3
  height: number; broken: boolean; moving: boolean
}
// Only intact moving surfaces participate. Loose rubble uses ordinary dynamics.
export interface MovingSurface {
  hit(point: THREE.Vector3Like, radius: number, speed: number): void
}
export const movingSurfaces = new WeakMap<RAPIER.Collider, MovingSurface>()
const hidden = new THREE.Matrix4().makeScale(0, 0, 0)
const unit = new THREE.Box3(new THREE.Vector3(-.5, -.5, -.5), new THREE.Vector3(.5, .5, .5))
type Hit = { collider: RAPIER.Collider; point: THREE.Vector3; normal: THREE.Vector3; speed: number }

/** Detached storeys keep their original walls and slabs until a real contact.
 * After fracture the concrete settles under gravity wherever it lands. */
export class FallingStoreys {
  private sections: Section[] = []
  private cuts: { point: THREE.Vector3; radius: number; speed: number }[] = []
  private fallSpeed = FALL_RATE
  private omega = 0
  private pivotY = 0
  private angle = 0
  private pose = new THREE.Matrix4()
  private matrix = new THREE.Matrix4()
  private rotation = new THREE.Quaternion()
  private position = new THREE.Vector3()
  private positionOffset = new THREE.Vector3()

  constructor(private world: RAPIER.World, private width: number, private toward: THREE.Vector3,
    private strike: Strike, private canFracture: FractureSurface,
    private burst: (point: THREE.Vector3, width: number, speed: number) => void,
    private panel: (matrix: THREE.Matrix4, color: THREE.Color) => Panel,
    private ground: (collider: RAPIER.Collider) => boolean,
    private recycle: (piece: Panel) => void,
    private depth = width, private orientation = new THREE.Quaternion()) {}

  release(center: THREE.Vector3, height: number, lever: number, lean: number, pieces: Panel[],
    colliders: RAPIER.Collider[], remove: (collider: RAPIER.Collider) => void) {
    // All courses rotate about the same falling hinge. Kinematic motion keeps
    // impacts and changes in centre of mass from steering the remaining stack.
    this.pivotY = center.y - lever
    this.omega = .115 * lean * FALL_RATE
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicVelocityBased()
      .setTranslation(center.x, center.y, center.z).setGravityScale(BUILDING_GRAVITY_SCALE)
      .setAngvel({ x: this.toward.z * this.omega, y: 0, z: -this.toward.x * this.omega }))
    this.velocity(body, lever)
    for (const collider of colliders) {
      const p = new THREE.Vector3().copy(collider.translation()).sub(center)
      this.attach(body, new RAPIER.ColliderDesc(collider.shape)
        .setTranslation(p.x, p.y, p.z).setRotation(collider.rotation()))
      remove(collider)
    }
    this.sections.push({ body, pieces, center, height, broken: false, moving: true })
  }

  levelAt(listener: THREE.Vector3) {
    let peak = 0
    for (const { body, broken } of this.sections) {
      if (body.isSleeping()) continue
      const distance = listener.distanceTo(body.translation())
      if (distance >= 200) continue
      const v = body.linvel()
      peak = Math.max(peak, collapseGain(distance, Math.hypot(v.x, v.y, v.z)) * (broken ? .38 : 1))
    }
    return peak
  }

  private attach(body: RAPIER.RigidBody, desc: RAPIER.ColliderDesc) {
    const collider = this.world.createCollider(desc.setDensity(0).setCollisionGroups(0x0008ffff)
      .setActiveCollisionTypes(RAPIER.ActiveCollisionTypes.ALL), body)
    movingSurfaces.set(collider, this)
  }

  private velocity(body: RAPIER.RigidBody, lever: number) {
    const lateral = this.omega * (4 / .115 + lever * Math.cos(this.angle))
    body.setLinvel({ x: this.toward.x * lateral, z: this.toward.z * lateral,
      y: -this.fallSpeed - lever * this.omega * Math.sin(this.angle) }, true)
  }

  hit(point: THREE.Vector3Like, radius: number, speed: number) {
    if (this.cuts.some(c => c.point.distanceToSquared(point) < c.radius ** 2)) return
    this.cuts.push({ point: new THREE.Vector3().copy(point), radius, speed })
  }

  contacts() {
    const dt = this.world.timestep
    this.fallSpeed -= this.world.gravity.y * BUILDING_GRAVITY_SCALE * dt
    this.angle += this.omega * dt
    const breaks = new Map<Section, Hit>()
    for (const section of this.sections) {
      const { body } = section
      if (section.broken) {
        readImpacts(this.world, body, this.strike)
        continue
      }
      for (let i = 0; i < body.numColliders(); i++) {
        const own = body.collider(i)
        this.world.contactPairsWith(own, other => {
          const moving = movingSurfaces.get(other)
          if (moving === this || other.isSensor() || other.parent()?.isDynamic()
            || (!moving && !(other.collisionGroups() >>> 16 & 1))) return
          this.world.contactPair(own, other, (m, flipped) => {
            for (let j = 0; j < m.numContacts(); j++) {
              if (m.contactDist(j) > .005) continue
              const local = flipped ? m.localContactPoint1(j) : m.localContactPoint2(j)
              if (!local) continue
              const point = new THREE.Vector3().copy(local).applyQuaternion(this.rotation.copy(other.rotation())).add(other.translation())
              const normal = new THREE.Vector3().copy(m.normal()).multiplyScalar(flipped ? 1 : -1)
              const v = new THREE.Vector3().copy(body.velocityAtPoint(point))
              const obstacle = other.parent()
              if (obstacle) v.sub(obstacle.velocityAtPoint(point))
              // Kinematic contacts have no solver impulse. Measure closing speed directly.
              const closing = -v.dot(normal)
              if (closing <= .15) continue
              const speed = Math.min(85, 20 + closing * 2)
              if (this.ground(other)) {
                breaks.set(section, { collider: other, point, normal, speed })
                return
              }
              if (!moving) this.strike(other, point, normal, speed)
              if (moving || this.canFracture(other, normal, closing)) {
                const radius = Math.min(4.8, .9 + speed * .09)
                this.hit(point, radius, speed)
                moving?.hit(point, radius, speed)
              }
            }
          })
        })
      }
      this.velocity(body, section.center.y - this.pivotY)
    }
    for (const [section, hit] of breaks) this.fracture(section, hit)
    if (breaks.size) this.sections = this.sections.filter(s => !breaks.has(s))
    // Edit geometry only after Rapier has released all contact manifolds.
    for (const cut of this.cuts) this.carve(cut.point, cut.radius, cut.speed)
    this.cuts.length = 0
  }

  private carve(point: THREE.Vector3, radius: number, speed: number) {
    const bounds = new THREE.Box3(), size = new THREE.Vector3(), origin = new THREE.Vector3()
    const cut = new THREE.Box3()
    const inverse = new THREE.Matrix4().makeRotationFromQuaternion(this.orientation).invert()
    let changed = false
    for (const { body, pieces, center, height, broken } of this.sections) {
      if (broken) continue
      origin.copy(point).sub(body.translation()).applyQuaternion(this.rotation.copy(body.rotation()).invert())
      if (Math.abs(origin.y) > height / 2 + radius + 6) continue
      origin.applyMatrix4(inverse)
      cut.min.copy(origin).addScalar(-radius)
      cut.max.copy(origin).addScalar(radius)
      for (let i = body.numColliders() - 1; i >= 0; i--) {
        const collider = body.collider(i)
        const shape = collider.shape
        if (!(shape instanceof RAPIER.Cuboid)) {
          if (collider.intersectsShape(new RAPIER.Cuboid(radius, radius, radius), point, this.rotation.copy(body.rotation()).multiply(this.orientation))) {
            this.world.removeCollider(collider, true)
            changed = true
          }
          continue
        }
        size.copy(shape.halfExtents).multiplyScalar(2)
        bounds.copy(unit).applyMatrix4(this.matrix.compose(this.position.copy(collider.translationWrtParent()!),
          this.rotation.copy(collider.rotationWrtParent()!), size).premultiply(inverse))
        if (!bounds.intersectsBox(cut)) continue
        const rest = subtractBox(bounds, cut)
        if (!rest) continue
        changed = true
        this.world.removeCollider(collider, true)
        for (const box of rest) {
          box.getSize(size).multiplyScalar(.5)
          const p = box.getCenter(this.position).applyQuaternion(this.orientation)
          this.attach(body, RAPIER.ColliderDesc.cuboid(size.x, size.y, size.z).setTranslation(p.x, p.y, p.z).setRotation(this.orientation))
        }
      }
      // Panels retain the original city coordinates until render().
      cut.translate(this.position.copy(center).applyMatrix4(inverse))
      for (let i = pieces.length - 1; i >= 0; i--) {
        const piece = pieces[i]
        const { mesh, matrix, index } = piece
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox()
        bounds.copy(mesh.geometry.boundingBox!).applyMatrix4(this.matrix.multiplyMatrices(inverse, matrix))
        if (!bounds.intersectsBox(cut)) continue
        const rest = subtractBox(bounds, cut)
        if (!rest) continue
        changed = true
        const color = new THREE.Color()
        mesh.getColorAt(index, color)
        mesh.setMatrixAt(index, hidden)
        mesh.instanceMatrix.needsUpdate = true
        pieces.splice(i, 1)
        this.recycle(piece)
        if (mesh.geometry.type === 'BoxGeometry') for (const box of rest) {
          box.getSize(size)
          pieces.push(this.panel(new THREE.Matrix4().compose(box.getCenter(this.position).applyQuaternion(this.orientation),
            this.orientation, size), color))
        }
      }
    }
    if (changed) this.burst(point, radius * 2, speed)
  }

  private fracture(section: Section, hit: Hit) {
    const { body, pieces, height } = section
    const center = new THREE.Vector3().copy(body.translation())
    const rotation = new THREE.Quaternion().copy(body.rotation())
    const velocity = new THREE.Vector3().copy(body.linvel()).clampLength(0, 20)
    this.world.removeRigidBody(body)
    const hidden = this.matrix.makeScale(0, 0, 0)
    for (const piece of pieces) {
      const { mesh, index } = piece
      this.recycle(piece)
      mesh.setMatrixAt(index, hidden)
      mesh.instanceMatrix.needsUpdate = true
    }
    rotation.multiply(this.orientation)
    const span = this.width / 2, depth = this.depth / 2
    for (const x of [-1, 1]) for (const z of [-1, 1]) {
      const p = new THREE.Vector3(x * span / 2, 0, z * depth / 2).applyQuaternion(rotation).add(center)
      const v = velocity.clone().multiplyScalar(.55).addScaledVector(this.toward, 3)
      const slab = this.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(p.x, p.y, p.z).setRotation(rotation).setUserData('tower-rubble')
        .setLinvel(v.x + x, v.y, v.z + z).setAngvel({ x: z * .35, y: .12, z: -x * .35 })
        .setGravityScale(BUILDING_GRAVITY_SCALE)
        .setAngularDamping(.7).setLinearDamping(.16).setCcdEnabled(true))
      const thickness = Math.max(.45, height * .12)
      this.world.createCollider(RAPIER.ColliderDesc.cuboid(span * .46, thickness / 2, depth * .46)
        .setDensity(720).setFriction(.95).setRestitution(.01), slab)
      const blocks: Panel[] = []
      for (const dx of [-1, 1]) for (const dz of [-1, 1]) {
        const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(
          (Math.random() - .5) * .18, (Math.random() - .5) * .48, (Math.random() - .5) * .18))
        m.scale(new THREE.Vector3(span * (.44 + Math.random() * .1), thickness, depth * (.44 + Math.random() * .1)))
        m.setPosition(dx * span * .235, 0, dz * depth * .235)
        blocks.push(this.panel(m, new THREE.Color([0x716c64, 0x9d9485, 0x525d60, 0xaba192][Math.floor(Math.random() * 4)])))
      }
      this.sections.push({ body: slab, pieces: blocks, center: new THREE.Vector3(), height: thickness, broken: true, moving: true })
    }
    this.burst(hit.point, this.width * .6, hit.speed)
  }

  remap(old: THREE.InstancedMesh, next: THREE.InstancedMesh) {
    for (const section of this.sections) for (const piece of section.pieces) {
      if (piece.mesh === old) piece.mesh = next
    }
  }

  render() {
    for (let i = this.sections.length - 1; i >= 0; i--) {
      const section = this.sections[i]
      const { body, pieces, center } = section
      if (!section.moving && body.isSleeping()) continue
      section.moving = !body.isSleeping()
      this.position.copy(body.translation())
      if (this.position.y < -20) {
        const hidden = this.matrix.makeScale(0, 0, 0)
        for (const piece of pieces) {
          piece.mesh.setMatrixAt(piece.index, hidden)
          piece.mesh.instanceMatrix.needsUpdate = true
        }
        this.world.removeRigidBody(body)
        this.sections.splice(i, 1)
        continue
      }
      this.rotation.copy(body.rotation())
      this.pose.makeRotationFromQuaternion(this.rotation)
      this.pose.setPosition(this.position.sub(this.positionOffset.copy(center).applyQuaternion(this.rotation)))
      for (const { matrix, mesh, index } of pieces) {
        mesh.setMatrixAt(index, this.matrix.multiplyMatrices(this.pose, matrix))
        mesh.instanceMatrix.needsUpdate = true
      }
    }
  }
}

// Only collect impacts here. Rapier must finish the query before an object
// can be broken or removed. The point is on the surface receiving the blow.
export function readImpacts(world: RAPIER.World, body: RAPIER.RigidBody, record: Strike) {
  if (body.isSleeping()) return
  const mass = body.mass()
  const restingImpulse = mass * world.timestep * 12 * body.gravityScale()
  for (let i = 0; i < body.numColliders(); i++) {
    const own = body.collider(i)
    world.contactPairsWith(own, other => {
      if (other.isSensor() || !(other.collisionGroups() >>> 16 & 1)) return
      if (other.parent()?.isDynamic()) return
      world.contactPair(own, other, (manifold, flipped) => {
        for (let j = 0; j < manifold.numContacts(); j++) {
          if (manifold.contactDist(j) > .005) continue
          const impulse = manifold.contactImpulse(j)
          if (impulse <= restingImpulse) continue
          const local = flipped ? manifold.localContactPoint1(j) : manifold.localContactPoint2(j)
          if (!local) continue
          const point = new THREE.Vector3().copy(local).applyQuaternion(new THREE.Quaternion().copy(other.rotation())).add(other.translation())
          const normal = new THREE.Vector3().copy(manifold.normal()).multiplyScalar(flipped ? 1 : -1)
          // Persistent pressure under a pile of slabs is not a fresh crash.
          const speed = Math.min(85, Math.sqrt(impulse / 40), 5 * impulse / mass)
          if (speed > 3) record(other, point, normal, speed)
        }
      })
    })
  }
}
