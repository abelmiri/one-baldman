import { acquireStackGroup, releaseStackGroup } from './StackCollisionGroups'
import type { TowerFragments } from './TowerFragments'
import { subtractBox } from './TowerDamage'
import * as THREE from 'three'
import RAPIER from '@dimforge/rapier3d'

// Scale acceleration quadratically to preserve the trajectory at a faster pace.
export const FALL_RATE = 1.12
export const BUILDING_GRAVITY_SCALE = FALL_RATE ** 2

// Follow the loudest moving section, independent of the number of bodies.
export function collapseGain(distance: number, speed: number) {
  const range = Math.max(0, 1 - distance / 200)
  return range * range * Math.min(1, speed / 3) * (0.55 + 0.45 * Math.min(1, speed / 28))
}

export type FractureSurface = (
  collider: RAPIER.Collider,
  normal: THREE.Vector3,
  closing: number,
  point: THREE.Vector3,
  body: RAPIER.RigidBody,
) => boolean | 'support'
export type Strike = (collider: RAPIER.Collider, point: THREE.Vector3, normal: THREE.Vector3, speed: number) => void
type Panel = { matrix: THREE.Matrix4; mesh: THREE.InstancedMesh; index: number }
type Section = {
  body: RAPIER.RigidBody
  colliders: RAPIER.Collider[]
  pieces: Panel[]
  center: THREE.Vector3
  height: number
  broken: boolean
  moving: boolean
  courses?: readonly number[]
}
// A strong rebound breaks concrete into chips. Absorb smaller solver
// impulses without disturbing sliding, downward motion or sleeping bodies.
export function breaksOnRebound(body: RAPIER.RigidBody) {
  if (body.isSleeping()) return false
  const v = body.linvel()
  if (v.y > 4) return true
  if (v.y > 0) body.setLinvel({ x: v.x, y: 0, z: v.z }, false)
  return false
}

// Only intact moving surfaces participate. Loose rubble uses ordinary dynamics.
export interface MovingSurface {
  hit(point: THREE.Vector3Like, radius: number, speed: number): void
}
export const movingSurfaces = new WeakMap<RAPIER.Collider, MovingSurface>()
const hidden = new THREE.Matrix4().makeScale(0, 0, 0)
const unit = new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5))
type Hit = { point: THREE.Vector3; speed: number }

/** Detached storeys keep their original walls and slabs until a real contact.
 * After fracture the concrete settles under gravity wherever it lands. */
export class FallingStoreys {
  private sections: Section[] = []
  private groups = 0
  private intact = 0
  private breaks = new Map<Section, Hit>()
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

  constructor(
    private world: RAPIER.World,
    private width: number,
    private toward: THREE.Vector3,
    private strike: Strike,
    private canFracture: FractureSurface,
    private burst: (point: THREE.Vector3, width: number, speed: number) => void,
    private panel: (matrix: THREE.Matrix4, color: THREE.Color) => Panel,
    private ground: (collider: RAPIER.Collider) => boolean,
    private recycle: (piece: Panel) => void,
    private depth = width,
    private orientation = new THREE.Quaternion(),
    private deposit?: (point: THREE.Vector3Like, height: number) => void,
    private rubble?: (course: number, point: THREE.Vector3, rotation: THREE.Quaternion) => void,
    private fragments?: TowerFragments,
  ) {}

  release(
    center: THREE.Vector3,
    height: number,
    lever: number,
    lean: number,
    pieces: Panel[],
    colliders: RAPIER.Collider[],
    remove: (collider: RAPIER.Collider) => void,
    courses?: readonly number[],
  ) {
    // All courses rotate about the same falling hinge. Kinematic motion keeps
    // impacts and changes in centre of mass from steering the remaining stack.
    this.pivotY = center.y - lever
    this.omega = 0.115 * lean * FALL_RATE
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicVelocityBased()
        .setTranslation(center.x, center.y, center.z)
        .setGravityScale(BUILDING_GRAVITY_SCALE)
        .setAngvel({ x: this.toward.z * this.omega, y: 0, z: -this.toward.x * this.omega }),
    )
    this.velocity(body, lever)
    if (!this.groups) this.groups = acquireStackGroup(this.world)
    this.intact++
    const section: Section = { body, colliders: [], pieces, center, height, broken: false, moving: true, courses }
    // Merge vertically continuous wall faces only. Openings, floors and
    // partitions keep their authored outlines and gaps.
    const walls: { position: THREE.Vector3; half: THREE.Vector3; rotation: THREE.Quaternion }[] = []
    for (const collider of colliders) {
      const p = new THREE.Vector3().copy(collider.translation()).sub(center)
      const rotation = new THREE.Quaternion().copy(collider.rotation())
      const shape = collider.shape
      if (
        shape instanceof RAPIER.Cuboid &&
        shape.halfExtents.y > 0.5 &&
        Math.abs(rotation.x) + Math.abs(rotation.z) < 1e-6
      ) {
        const half = shape.halfExtents
        const adjacent = walls.find(
          w =>
            Math.abs(w.position.x - p.x) < 0.0001 &&
            Math.abs(w.position.z - p.z) < 0.0001 &&
            w.half.x === half.x &&
            w.half.z === half.z &&
            w.rotation.equals(rotation) &&
            Math.abs(w.position.y + w.half.y - (p.y - half.y)) < 0.0001,
        )
        if (adjacent) {
          adjacent.half.y += half.y
          adjacent.position.y += half.y
        } else walls.push({ position: p, half: new THREE.Vector3().copy(half), rotation })
      } else {
        this.attach(section, new RAPIER.ColliderDesc(shape).setTranslation(p.x, p.y, p.z).setRotation(rotation))
      }
      remove(collider)
    }
    for (const { position: p, half, rotation } of walls) {
      this.attach(
        section,
        RAPIER.ColliderDesc.cuboid(half.x, half.y, half.z).setTranslation(p.x, p.y, p.z).setRotation(rotation),
      )
    }
    this.sections.push(section)
  }

  levelAt(listener: THREE.Vector3) {
    let peak = 0
    for (const { body, broken } of this.sections) {
      if (body.isSleeping()) continue
      const distance = listener.distanceTo(body.translation())
      if (distance >= 200) continue
      const v = body.linvel()
      peak = Math.max(peak, collapseGain(distance, Math.hypot(v.x, v.y, v.z)) * (broken ? 0.38 : 1))
    }
    return peak
  }

  private attach(section: Section, desc: RAPIER.ColliderDesc) {
    const collider = this.world.createCollider(
      desc.setDensity(0).setCollisionGroups(this.groups).setActiveCollisionTypes(RAPIER.ActiveCollisionTypes.ALL),
      section.body,
    )
    section.colliders.push(collider)
    movingSurfaces.set(collider, this)
  }

  private velocity(body: RAPIER.RigidBody, lever: number) {
    const lateral = this.omega * (4 / 0.115 + lever * Math.cos(this.angle))
    body.setLinvel(
      {
        x: this.toward.x * lateral,
        z: this.toward.z * lateral,
        y: -this.fallSpeed - lever * this.omega * Math.sin(this.angle),
      },
      true,
    )
  }

  hit(point: THREE.Vector3Like, radius: number, speed: number) {
    if (this.cuts.some(c => c.point.distanceToSquared(point) < c.radius ** 2)) return
    this.cuts.push({ point: new THREE.Vector3().copy(point), radius, speed })
  }

  contacts() {
    if (!this.sections.length) return
    const dt = this.world.timestep
    this.fallSpeed -= this.world.gravity.y * BUILDING_GRAVITY_SCALE * dt
    this.angle += this.omega * dt
    const breaks = this.breaks
    for (let i = this.sections.length - 1; i >= 0; i--) {
      const section = this.sections[i]
      const { body } = section
      if (section.broken) {
        readImpacts(this.world, body, this.strike)
        const rebound = breaksOnRebound(body)
        let landed = body.isSleeping()
        if (this.deposit && !landed && !rebound) {
          const own = body.collider(0)
          this.world.contactPairsWith(own, other => {
            if (!this.ground(other)) return
            this.world.contactPair(own, other, m => {
              if (m.numContacts() && Math.abs(m.normal().y) > 0.45) landed = true
            })
          })
        }
        if (rebound || (this.deposit && landed)) {
          if (rebound) this.burst(new THREE.Vector3().copy(body.translation()), this.width * 0.4, body.linvel().y)
          this.deposit?.(body.translation(), section.height)
          this.removeSection(section)
          this.sections.splice(i, 1)
        }
        continue
      }
      for (const own of section.colliders) {
        if (breaks.has(section)) break
        this.world.contactPairsWith(own, other => {
          if (breaks.has(section)) return
          const moving = movingSurfaces.get(other)
          if (
            moving === this ||
            other.isSensor() ||
            other.parent()?.isDynamic() ||
            (!moving && !((other.collisionGroups() >>> 16) & 1))
          )
            return
          this.world.contactPair(own, other, (m, flipped) => {
            for (let j = 0; j < m.numContacts(); j++) {
              if (m.contactDist(j) > 0.005) continue
              const local = flipped ? m.localContactPoint1(j) : m.localContactPoint2(j)
              if (!local) continue
              const point = new THREE.Vector3()
                .copy(local)
                .applyQuaternion(this.rotation.copy(other.rotation()))
                .add(other.translation())
              const normal = new THREE.Vector3().copy(m.normal()).multiplyScalar(flipped ? 1 : -1)
              const v = new THREE.Vector3().copy(body.velocityAtPoint(point))
              const obstacle = other.parent()
              if (obstacle) v.sub(obstacle.velocityAtPoint(point))
              // Kinematic contacts have no solver impulse. Measure closing speed directly.
              const closing = -v.dot(normal)
              if (closing <= 0.15) continue
              const speed = Math.min(85, 20 + closing * 2)
              const surface = this.ground(other)
                ? 'support'
                : moving || this.canFracture(other, normal, closing, point, body)
              // A direct landing releases this section from the hinge. Keeping
              // it kinematic would drive it straight through the lower floors.
              if (surface === 'support') {
                breaks.set(section, { point, speed })
                return
              }
              if (!moving) this.strike(other, point, normal, speed)
              if (surface) {
                const radius = Math.min(4.8, 0.9 + speed * 0.09)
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
    if (breaks.size) {
      this.sections = this.sections.filter(s => !breaks.has(s))
      breaks.clear()
    }
    // Edit geometry only after Rapier has released all contact manifolds.
    for (const cut of this.cuts) this.carve(cut.point, cut.radius, cut.speed)
    this.cuts.length = 0
  }

  private carve(point: THREE.Vector3, radius: number, speed: number) {
    const bounds = new THREE.Box3(),
      size = new THREE.Vector3(),
      origin = new THREE.Vector3()
    const cut = new THREE.Box3()
    const inverse = new THREE.Matrix4().makeRotationFromQuaternion(this.orientation).invert()
    let changed = false
    for (const section of this.sections) {
      const { body, pieces, center, height, broken, colliders } = section
      if (broken) continue
      origin.copy(point).sub(body.translation()).applyQuaternion(this.rotation.copy(body.rotation()).invert())
      if (Math.abs(origin.y) > height / 2 + radius + 6) continue
      origin.applyMatrix4(inverse)
      cut.min.copy(origin).addScalar(-radius)
      cut.max.copy(origin).addScalar(radius)
      for (let i = colliders.length - 1; i >= 0; i--) {
        const collider = colliders[i]
        const shape = collider.shape
        if (!(shape instanceof RAPIER.Cuboid)) {
          if (
            collider.intersectsShape(
              new RAPIER.Cuboid(radius, radius, radius),
              point,
              this.rotation.copy(body.rotation()).multiply(this.orientation),
            )
          ) {
            colliders.splice(i, 1)
            this.world.removeCollider(collider, true)
            changed = true
          }
          continue
        }
        size.copy(shape.halfExtents).multiplyScalar(2)
        bounds
          .copy(unit)
          .applyMatrix4(
            this.matrix
              .compose(
                this.position.copy(collider.translationWrtParent()!),
                this.rotation.copy(collider.rotationWrtParent()!),
                size,
              )
              .premultiply(inverse),
          )
        if (!bounds.intersectsBox(cut)) continue
        const rest = subtractBox(bounds, cut)
        if (!rest) continue
        changed = true
        colliders.splice(i, 1)
        this.world.removeCollider(collider, true)
        for (const box of rest) {
          box.getSize(size).multiplyScalar(0.5)
          const p = box.getCenter(this.position).applyQuaternion(this.orientation)
          this.attach(
            section,
            RAPIER.ColliderDesc.cuboid(size.x, size.y, size.z)
              .setTranslation(p.x, p.y, p.z)
              .setRotation(this.orientation),
          )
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
        if (mesh.geometry.type === 'BoxGeometry')
          for (const box of rest) {
            box.getSize(size)
            pieces.push(
              this.panel(
                new THREE.Matrix4().compose(
                  box.getCenter(this.position).applyQuaternion(this.orientation),
                  this.orientation,
                  size,
                ),
                color,
              ),
            )
          }
      }
    }
    if (changed) this.burst(point, radius * 2, speed)
  }

  private removeSection({ body, pieces, broken }: Section) {
    if (!broken && --this.intact === 0) {
      releaseStackGroup(this.world, this.groups)
      this.groups = 0
    }
    this.world.removeRigidBody(body)
    for (const piece of pieces) {
      this.recycle(piece)
      piece.mesh.setMatrixAt(piece.index, hidden)
      piece.mesh.instanceMatrix.needsUpdate = true
    }
  }

  private fracture(section: Section, hit: Hit) {
    const { body, height } = section
    const center = new THREE.Vector3().copy(body.translation())
    const rotation = new THREE.Quaternion().copy(body.rotation())
    const velocity = new THREE.Vector3().copy(body.linvel()).clampLength(0, 20)
    // Grouped courses stay visible until impact; each distinct course emits once now.
    const courses = section.courses
    if (this.rubble && courses?.length) {
      const face = rotation.clone().multiply(this.orientation)
      const ground = hit.point.y + 0.25
      courses.forEach((course, i) => {
        const point = new THREE.Vector3(0, ((i + 0.5) / courses.length - 0.5) * height, 0)
          .applyQuaternion(rotation)
          .add(center)
        point.y = Math.max(ground, point.y)
        this.rubble!(course, point, face)
      })
    }
    if (this.fragments) {
      this.pose.makeRotationFromQuaternion(rotation)
      this.pose.setPosition(this.position.copy(section.center).applyQuaternion(rotation).negate().add(center))
      for (const { mesh, index, matrix } of section.pieces) {
        if (mesh.geometry.type !== 'BoxGeometry') continue
        const color = new THREE.Color()
        mesh.getColorAt(index, color)
        this.fragments.breakPanel(
          this.matrix.multiplyMatrices(this.pose, matrix),
          color,
          center,
          Math.max(0, -velocity.y),
        )
      }
    }
    this.removeSection(section)
    rotation.multiply(this.orientation)
    const span = this.width / 2,
      depth = this.depth / 2
    for (const x of [-1, 1])
      for (const z of [-1, 1]) {
        const p = new THREE.Vector3((x * span) / 2, 0, (z * depth) / 2).applyQuaternion(rotation).add(center)
        const v = velocity.clone().multiplyScalar(0.55).addScaledVector(this.toward, 3)
        const slab = this.world.createRigidBody(
          RAPIER.RigidBodyDesc.dynamic()
            .setTranslation(p.x, p.y, p.z)
            .setRotation(rotation)
            .setUserData('tower-rubble')
            .setLinvel(v.x + x, v.y, v.z + z)
            .setAngvel({ x: z * 0.35, y: 0.12, z: -x * 0.35 })
            .setGravityScale(BUILDING_GRAVITY_SCALE)
            .setAngularDamping(0.7)
            .setLinearDamping(0.16)
            .setCcdEnabled(true),
        )
        const thickness = Math.max(0.45, height * 0.12)
        this.world.createCollider(
          RAPIER.ColliderDesc.cuboid(span * 0.46, thickness / 2, depth * 0.46)
            .setDensity(720)
            .setFriction(0.95)
            .setRestitution(0),
          slab,
        )
        const blocks: Panel[] = []
        for (const dx of [-1, 1])
          for (const dz of [-1, 1]) {
            const m = new THREE.Matrix4().makeRotationFromEuler(
              new THREE.Euler((Math.random() - 0.5) * 0.18, (Math.random() - 0.5) * 0.48, (Math.random() - 0.5) * 0.18),
            )
            m.scale(
              new THREE.Vector3(span * (0.44 + Math.random() * 0.1), thickness, depth * (0.44 + Math.random() * 0.1)),
            )
            m.setPosition(dx * span * 0.235, 0, dz * depth * 0.235)
            blocks.push(
              this.panel(m, new THREE.Color([0x716c64, 0x9d9485, 0x525d60, 0xaba192][Math.floor(Math.random() * 4)])),
            )
          }
        this.sections.push({
          body: slab,
          colliders: [slab.collider(0)],
          pieces: blocks,
          center: new THREE.Vector3(),
          height,
          broken: true,
          moving: true,
        })
      }
    this.burst(hit.point, this.width * 0.6, hit.speed)
  }

  remap(old: THREE.InstancedMesh, next: THREE.InstancedMesh) {
    for (const section of this.sections)
      for (const piece of section.pieces) {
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
        this.removeSection(section)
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
      if (other.isSensor() || !((other.collisionGroups() >>> 16) & 1)) return
      if (other.parent()?.isDynamic()) return
      world.contactPair(own, other, (manifold, flipped) => {
        for (let j = 0; j < manifold.numContacts(); j++) {
          if (manifold.contactDist(j) > 0.005) continue
          const impulse = manifold.contactImpulse(j)
          if (impulse <= restingImpulse) continue
          const local = flipped ? manifold.localContactPoint1(j) : manifold.localContactPoint2(j)
          if (!local) continue
          const point = new THREE.Vector3()
            .copy(local)
            .applyQuaternion(new THREE.Quaternion().copy(other.rotation()))
            .add(other.translation())
          const normal = new THREE.Vector3().copy(manifold.normal()).multiplyScalar(flipped ? 1 : -1)
          // Persistent pressure under a pile of slabs is not a fresh crash.
          const speed = Math.min(85, Math.sqrt(impulse / 40), (5 * impulse) / mass)
          if (speed > 3) record(other, point, normal, speed)
        }
      })
    })
  }
}
