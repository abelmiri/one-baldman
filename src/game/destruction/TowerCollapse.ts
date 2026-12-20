import { laserPlanes, laserSolid, solidGeometry, subtractLaser, type LaserSolid } from './LaserGeometry'
import * as THREE from 'three'
import RAPIER from '@dimforge/rapier3d'
import {
  BUILDING_GRAVITY_SCALE,
  FallingStoreys,
  breaksOnRebound,
  collapseGain,
  movingSurfaces,
  readImpacts,
  type Strike,
} from './FallingStoreys'
import { TowerFragments } from './TowerFragments'
import { CrushPlane } from './CrushPlane'
import { subtractBox, TowerSupports } from './TowerDamage'
import { COMPACTION, type RubblePiles } from './RubblePiles'
import { CITY_SCALE } from '../world/cityLayout'
import type { Destructible, DestructiblePart, Tower } from './Destructible'

type Piece = { solid?: LaserSolid; matrix: THREE.Matrix4; mesh: THREE.InstancedMesh; index: number }
type Support = { collider: RAPIER.Collider; position: THREE.Vector3; rotation: THREE.Quaternion }
const identity = new THREE.Quaternion()
type Level = { pieces: Piece[]; supports: Support[]; broken: boolean; offset: number }
const hidden = new THREE.Matrix4().makeScale(0, 0, 0)
const fallAcceleration = 9.81 * BUILDING_GRAVITY_SCALE

/** Keep supported lower floors in place. Only the unsupported stack above
 * the failing storey rotates and drops onto the compacted slabs. */
export class TowerCollapse {
  private fragments?: TowerFragments
  private roofMeshes = new Set<THREE.InstancedMesh>()
  private levels: Level[]
  private mesh: THREE.InstancedMesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>
  private flying: { body: RAPIER.RigidBody; scale: THREE.Vector3; index: number; age: number }[] = []
  private pose = new THREE.Matrix4()
  private position = new THREE.Vector3()
  private rotation = new THREE.Quaternion()
  readonly removed = new THREE.Box3()
  private standing: number
  private emittedCourses = new Set<number>()
  private first = -1
  private packedFloors = 0
  private packed: number
  private deposited = false
  private impact?: { point: THREE.Vector3; up: THREE.Vector3; speed: number }
  private incline?: CrushPlane
  private tilt = new THREE.Quaternion()
  private shift = new THREE.Vector3()
  private transform = new THREE.Matrix4()
  private yieldTime = 0
  private downwardImpulse = 0
  private settling = 0
  private movingCuts: { point: THREE.Vector3; radius: number; speed: number }[] = []
  private detached: FallingStoreys[] = []
  private supports: TowerSupports
  private vacant: number[] = []
  private toward = new THREE.Vector3()
  private lean = 0
  private speed = 0
  private drop = 0
  private crushed = 0
  private count = 0
  private tower: Tower
  private roof: Level

  constructor(
    root: THREE.Group,
    private world: RAPIER.World,
    owner: Destructible,
    private strike: Strike,
    private ground: (collider: RAPIER.Collider) => boolean,
    private canFracture: (collider: RAPIER.Collider) => boolean,
    private remove: (collider: RAPIER.Collider) => void,
    private add: (desc: RAPIER.ColliderDesc) => RAPIER.Collider,
    private burst: (point: THREE.Vector3, width: number, speed: number) => void,
    private piles: RubblePiles,
    private rubble?: (point: THREE.Vector3, rotation: THREE.Quaternion, outward?: THREE.Vector3) => void,
  ) {
    const { floors, pitch } = (this.tower = owner.tower!)
    this.packed = this.tower.depth ? 0.29 : pitch * COMPACTION
    this.standing = floors
    const height = floors * pitch
    const coreAlongX = Math.abs(owner.parts[0].matrix.elements[0]) < 0.01
    this.supports = new TowerSupports(
      this.tower.center,
      this.tower.width,
      this.tower.rotation ? false : coreAlongX,
      this.tower.depth,
      this.tower.rotation,
    )
    const level = (): Level => ({ pieces: [], supports: [], broken: false, offset: 0 })
    this.levels = Array.from({ length: floors }, level)
    this.roof = level()
    // Only damaged towers need independently movable sections of the long
    // window frames and glass. All other pieces keep their original draw calls.
    const long = (part: DestructiblePart) =>
      Math.abs(part.matrix.elements[5] - height) < 0.01 && Math.abs(part.matrix.elements[13] - height / 2) < 0.01
    const capacity = (owner.parts.filter(long).length + 18) * floors + 1024
    this.mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(),
      new THREE.MeshStandardMaterial({ roughness: 0.86 }),
      capacity,
    )
    this.mesh.name = 'Tower sections'
    this.mesh.frustumCulled = false
    this.mesh.castShadow = this.mesh.receiveShadow = true
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    root.add(this.mesh)
    if (!this.tower.depth) this.fragments = new TowerFragments(root, this.mesh.material)
    // Low-rise shells put their spare ceiling height on the top floor.
    const storey = this.tower.depth && height > 6 * CITY_SCALE ? 2.9 * CITY_SCALE : pitch
    const at = (y: number) =>
      y >= height - 0.45 ? this.roof : this.levels[THREE.MathUtils.clamp(Math.floor(y / storey), 0, floors - 1)]
    for (const part of owner.parts) {
      if (!part.mesh || part.index === undefined) continue
      if (!long(part)) {
        at(part.matrix.elements[13]).pieces.push({ mesh: part.mesh, index: part.index, matrix: part.matrix })
        continue
      }
      part.mesh.setMatrixAt(part.index, hidden)
      part.mesh.instanceMatrix.needsUpdate = true
      for (let i = 0; i < floors; i++) {
        const m = part.matrix.clone()
        m.elements[5] = pitch
        m.elements[13] = (i + 0.5) * pitch
        this.piece(this.levels[i], m, part.color)
      }
    }
    for (const collider of [...owner.colliders]) {
      const position = new THREE.Vector3().copy(collider.translation())
      const half = collider.shape instanceof RAPIER.Cuboid && collider.shape.halfExtents
      if (half && Math.abs(half.y - height / 2) < 0.01 && Math.abs(position.y - height / 2) < 0.01) {
        const rotation = collider.rotation()
        remove(collider)
        for (let i = 0; i < floors; i++) {
          const p = position.clone().setY((i + 0.5) * pitch)
          const wall = add(
            RAPIER.ColliderDesc.cuboid(half.x, pitch / 2, half.z)
              .setRotation(rotation)
              .setTranslation(p.x, p.y, p.z),
          )
          this.levels[i].supports.push({ collider: wall, position: p, rotation: new THREE.Quaternion().copy(rotation) })
        }
      } else
        at(position.y).supports.push({ collider, position, rotation: new THREE.Quaternion().copy(collider.rotation()) })
    }
    this.upload()
  }

  get falling() {
    return this.first >= 0
  }
  get failedStorey() {
    return this.first
  }

  /** Damage is spatial. Repeated contact through the same opening removes no
   * additional support, and unrelated floors retain their full strength. */
  damage(
    point: THREE.Vector3,
    direction: THREE.Vector3,
    radius: number,
    depth: number,
    floorY?: number,
    outward?: THREE.Vector3,
  ) {
    if (this.falling) return false
    const { pitch, floors, center } = this.tower
    this.removed.makeEmpty()
    const cut = new THREE.Box3().setFromPoints([point, point.clone().addScaledVector(direction, depth)])
    for (const key of ['x', 'y', 'z'] as const) {
      const extent = Math.max(0.42, radius * Math.sqrt(Math.max(0, 1 - direction[key] ** 2)))
      cut.min[key] -= extent
      cut.max[key] += extent
    }
    if (floorY !== undefined) cut.min.y = Math.max(cut.min.y, floorY)
    if (cut.isEmpty()) return false
    // Break the corners off larger openings without tessellating the whole wall.
    const beam = this.tower.depth && radius < 1 ? laserPlanes(point, direction, radius) : undefined
    if (beam) beam.push(new THREE.Plane(direction, -direction.dot(point) - depth))
    const slices = [cut]
    if (radius > 1 && Math.abs(direction.y) < 0.6) {
      const across = Math.abs(direction.x) > Math.abs(direction.z) ? 'z' : 'x'
      const middle = cut.clone()
      const inset = (cut.max.y - cut.min.y) * 0.2
      middle.min.y += inset
      middle.max.y -= inset
      slices[0] = middle
      const lower = cut.clone(),
        upper = cut.clone()
      lower.max.y = middle.min.y
      upper.min.y = middle.max.y
      lower.min[across] += radius * 0.4
      lower.max[across] -= radius * 0.27
      upper.min[across] += radius * 0.25
      upper.max[across] -= radius * 0.44
      slices.push(lower, upper)
    }
    let changed = false
    const bottom = Math.min(floors, Math.max(0, Math.floor(cut.min.y / pitch) - 1))
    const top = Math.min(floors, Math.floor(cut.max.y / pitch) + 1)
    for (let i = bottom; i <= top; i++) {
      const level = this.levels[i] ?? this.roof
      if (level.broken) continue
      let bias: THREE.Vector3 | undefined
      for (const slice of slices) {
        if (!this.cutLevel(level, slice, beam)) continue
        changed = true
        if (i === floors || slice.min.y >= (i + 1) * pitch || slice.max.y <= i * pitch + 0.36) continue
        bias = this.supports.sever(i, slice, center, (floors - i) / floors)
        if (bias) break
      }
      if (!bias) continue
      this.settling = this.yieldTime = this.downwardImpulse = 0
      this.impact = undefined
      this.incline = undefined
      this.first = i
      this.crushed = this.speed = this.drop = 0
      this.lean = Math.min(1, bias.length() / 7)
      this.toward.copy(bias).normalize()
      this.fail(i, i, outward)
      if (this.lean > 0.12) this.detach(i)
      break
    }
    if (changed && this.fragments) {
      const intact = this.falling ? this.first : this.standing
      for (let i = bottom; i <= Math.min(top, intact - 1); i++) this.releaseLoose(i)
    }
    if (changed) this.upload()
    return changed
  }

  /** Only the failed course packs onto the stump. Give the higher stories
   * their own velocities and let contacts decide where they break and land. */
  private detach(first: number) {
    const packed = this.packed
    const { center, width, pitch, floors } = this.tower
    const fallDirection = this.toward.clone()
    const falling = new FallingStoreys(
      this.world,
      width,
      fallDirection,
      this.strike,
      (collider, normal, closing, point, body) => {
        if (this.canFracture(collider)) return true
        // A linked section loads its stump once. Side scrapes and resting
        // contacts must not repeatedly supply energy to a collapse.
        if (this.falling || !this.standing || normal.y < 0.25) return false
        const speed = closing * normal.y
        if (speed < 0.45) return false
        const top = this.levels[this.standing + this.packedFloors - 1]
        const below = this.levels[this.standing - 1]
        if (!top?.supports.some(s => s.collider === collider) && !below.supports.some(s => s.collider === collider))
          return false
        if (!this.impact || speed > this.impact.speed) {
          const up = new THREE.Vector3(0, 1, 0).applyQuaternion(body.rotation())
          this.impact = { point, up, speed }
        }
        return 'support'
      },
      this.burst,
      (matrix, color) => {
        const index = this.slot()
        this.mesh.setColorAt(index, color)
        this.mesh.count = this.count
        this.mesh.instanceColor!.needsUpdate = true
        return { matrix, mesh: this.mesh, index }
      },
      this.ground,
      piece => {
        if (piece.mesh === this.mesh) this.vacant.push(piece.index)
      },
      this.tower.depth,
      this.tower.rotation,
      this.tower.depth
        ? undefined
        : (point, height) =>
            this.piles.deposit(this.world, point, width, pitch, Math.max(1, Math.round(height / pitch)), fallDirection),
      this.tower.depth ? (course, point, rotation) => this.emitCourse(course, point, rotation) : undefined,
      this.fragments,
    )
    this.detached.push(falling)
    // Each pair shares a body until ground contact. The actual floor and wall shapes
    // retain any openings cut before failure, including the rooftop fixtures.
    for (let i = first + 1; i < this.standing; i += 2) {
      const end = Math.min(this.standing, i + 2)
      const levels = this.levels.slice(i, end)
      if (end === this.standing) levels.push(this.roof)
      const p = center.clone().setY(((i + end) * pitch) / 2)
      const panels = levels.flatMap(level => level.pieces)
      // The city batches are culled at their original street coordinates.
      // Transfer moving boxes to this tower's uncropped batch before flight.
      for (const piece of panels) {
        if (piece.mesh === this.mesh || piece.mesh.geometry.type !== 'BoxGeometry') continue
        const color = new THREE.Color()
        piece.mesh.getColorAt(piece.index, color)
        piece.mesh.setMatrixAt(piece.index, hidden)
        piece.mesh.instanceMatrix.needsUpdate = true
        piece.index = this.slot()
        piece.mesh = this.mesh
        this.mesh.setColorAt(piece.index, color)
        this.mesh.setMatrixAt(piece.index, piece.matrix)
      }
      const colliders = levels.flatMap(level => level.supports.map(s => s.collider))
      const courses = this.tower.depth ? Array.from({ length: end - i }, (_, offset) => i + offset) : undefined
      if (colliders.length)
        falling.release(p, (end - i) * pitch, p.y - first * pitch, this.lean, panels, colliders, this.remove, courses)
      else {
        for (const course of courses ?? [])
          this.emitCourse(course, center.clone().setY((course + 0.5) * pitch), this.tower.rotation ?? identity)
        for (const part of panels) {
          part.mesh.setMatrixAt(part.index, hidden)
          part.mesh.instanceMatrix.needsUpdate = true
        }
      }
      for (const level of levels) {
        level.broken = true
        level.pieces = []
        level.supports = []
      }
    }
    // A second failure may dislodge the crushed course from a previous one.
    for (let i = this.standing; i < floors; i++) {
      const level = this.levels[i]
      if (!level.supports.length) continue
      const p = new THREE.Vector3().copy(level.supports[0].collider.translation())
      const panels = level.pieces.map(piece => {
        const matrix = new THREE.Matrix4()
        piece.mesh.getMatrixAt(piece.index, matrix)
        return { ...piece, matrix }
      })
      falling.release(
        p,
        packed,
        p.y - first * pitch,
        this.lean,
        panels,
        level.supports.map(s => s.collider),
        this.remove,
      )
      level.pieces = []
      level.supports = []
    }
    if (first + 1 === this.standing) this.clearLevel(this.roof)
    this.standing = first
    this.packedFloors = 1
    this.first = -1
    this.tower.footprint.height = (first * pitch + packed) / CITY_SCALE
  }

  levelAt(listener: THREE.Vector3) {
    const packed = this.packed
    let peak = 0
    if (this.falling) {
      const { center, pitch } = this.tower
      const y = this.first * pitch + this.crushed * packed
      const distance = Math.hypot(listener.x - center.x, listener.y - y, listener.z - center.z)
      peak = collapseGain(distance, this.speed)
    }
    for (const stack of this.detached) peak = Math.max(peak, stack.levelAt(listener))
    return peak
  }

  hit(point: THREE.Vector3Like, radius: number, speed: number) {
    if (!this.movingCuts.some(c => c.point.distanceToSquared(point) < c.radius ** 2)) {
      this.movingCuts.push({ point: new THREE.Vector3().copy(point), radius, speed })
    }
  }

  contacts() {
    // Vertical collapses slide existing fixed colliders down in city space.
    // Cut in the original level coordinates, then restore its current offset.
    for (const { point, radius, speed } of this.movingCuts) {
      if (!this.falling) break
      let changed = false
      for (let i = this.first + this.crushed + 1; i <= this.standing; i++) {
        const level = this.levels[i] ?? this.roof
        const offset = level.offset
        const local = point.clone().setY(point.y + offset)
        if (Math.abs(local.y - i * this.tower.pitch) > radius + 8) continue
        if (!this.cutLevel(level, new THREE.Box3(local.clone().addScalar(-radius), local.addScalar(radius)))) continue
        changed = true
        level.offset = NaN
        this.move(level, offset)
      }
      if (changed) {
        this.upload()
        this.burst(point, radius * 2, speed)
      }
    }
    this.movingCuts.length = 0
    for (const falling of this.detached) falling.contacts()
    // The contact callbacks only record loads. Edit the shapes outside Rapier.
    if (this.impact && !this.settling && !this.yieldTime) this.loadFloor()
    for (let i = this.flying.length - 1; i >= 0; i--) {
      const { body, scale } = this.flying[i]
      readImpacts(this.world, body, this.strike)
      if (breaksOnRebound(body)) {
        this.burst(new THREE.Vector3().copy(body.translation()), scale.z, body.linvel().y)
        this.removeFlying(i)
      }
    }
  }

  private loadFloor() {
    const { pitch, center, width, depth = width } = this.tower
    const impact = this.impact
    this.impact = undefined
    if (impact) {
      // A glancing impact can dent a course without breaking all its supports.
      this.downwardImpulse = Math.max(this.downwardImpulse, impact.speed - 2)
      this.incline = new CrushPlane(this.tower, impact.point, impact.up, impact.speed)
      this.burst(impact.point, Math.min(width, depth) * 0.45, impact.speed)
    }
    if (!this.incline) return
    const top = this.standing * pitch
    const radius = Math.hypot(width, depth)
    const cut = new THREE.Box3(
      new THREE.Vector3(center.x - radius, top - pitch, center.z - radius),
      new THREE.Vector3(center.x + radius, top + pitch, center.z + radius),
    )
    this.cutLevel(this.levels[this.standing - 1], cut, undefined, this.incline)
    // Let the struck edge yield before the remaining supports give way.
    if (this.downwardImpulse > 0.26) this.yieldTime = Math.min(0.18, (pitch * 0.32) / this.downwardImpulse)
    for (let i = this.standing; i < this.standing + this.packedFloors; i++) {
      const level = this.levels[i]
      this.move(level, level.offset, i, 1)
    }
    this.upload()
  }

  private crushLowerFloor() {
    const packed = this.packed
    this.standing--
    this.packedFloors++
    this.fail(this.standing, this.standing)
    this.settling = this.tower.pitch - packed
    // Fracture dissipates most of the impulse. Carry only the remainder
    // into the next slab, and only once the falling course reaches it.
    this.downwardImpulse = Math.min(3.4, this.downwardImpulse) * 0.53
    this.upload()
  }

  // Keep sloped roofs convex. The same clipped solids supply the drawing
  // and the collision shapes, including subsequent hits on a remaining wedge.
  private cutRoof(level: Level, piece: Piece, cut: THREE.Box3, color: THREE.Color, beam?: THREE.Plane[]) {
    const source = piece.solid ?? laserSolid(piece.mesh.geometry, piece.matrix, color)
    const center = source.bounds.getCenter(new THREE.Vector3())
    const index = level.supports.findIndex(
      s => s.collider.shape instanceof RAPIER.ConvexPolyhedron && s.position.distanceToSquared(center) < 0.001,
    )
    if (index < 0) return false
    const planes =
      beam ??
      (['x', 'y', 'z'] as const).flatMap(axis => {
        const n = new THREE.Vector3()
        n[axis] = 1
        return [new THREE.Plane(n, -cut.max[axis]), new THREE.Plane(n.clone().negate(), cut.min[axis])]
      })
    const remaining = subtractLaser(source, planes)
    if (remaining[0] === source) return false
    this.remove(level.supports.splice(index, 1)[0].collider)
    for (const solid of remaining) {
      if (solid.volume < 0.002) continue
      const position = solid.bounds.getCenter(new THREE.Vector3())
      const vertices = new Float32Array(solid.vertices.length * 3)
      solid.vertices.forEach((v, i) =>
        this.position
          .copy(v)
          .sub(position)
          .toArray(vertices, i * 3),
      )
      const desc = RAPIER.ColliderDesc.convexHull(vertices)
      if (!desc) continue
      const collider = this.add(desc.setTranslation(position.x, position.y, position.z))
      level.supports.push({ collider, position, rotation: identity })
      const mesh = new THREE.InstancedMesh(solidGeometry([solid], position), this.mesh.material, 1)
      const matrix = new THREE.Matrix4().setPosition(position)
      mesh.setMatrixAt(0, matrix)
      mesh.setColorAt(0, color)
      mesh.frustumCulled = false
      mesh.castShadow = mesh.receiveShadow = true
      this.mesh.parent!.add(mesh)
      this.roofMeshes.add(mesh)
      level.pieces.push({ mesh, matrix, index: 0, solid })
    }
    return true
  }

  private cutLevel(level: Level, worldCut: THREE.Box3, beam?: THREE.Plane[], plane?: CrushPlane) {
    const orientation = this.tower.rotation ?? identity
    const inverse = new THREE.Matrix4().makeRotationFromQuaternion(orientation).invert()
    const cut = this.tower.rotation ? worldCut.clone().applyMatrix4(inverse) : worldCut
    let changed = false
    const bounds = new THREE.Box3(),
      size = new THREE.Vector3()
    const unit = new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5))
    for (let i = level.pieces.length - 1; i >= 0; i--) {
      const { matrix, mesh, index } = level.pieces[i]
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox()
      const box = mesh.geometry.type === 'BoxGeometry'
      bounds.copy(box ? unit : mesh.geometry.boundingBox!).applyMatrix4(this.pose.multiplyMatrices(inverse, matrix))
      if (!cut.intersectsBox(bounds)) continue
      const removed: THREE.Box3[] | undefined = this.fragments && box ? [] : undefined
      const pieces = plane ? plane.clip(bounds, this.standing * this.tower.pitch, removed) : subtractBox(bounds, cut)
      if (!pieces) continue
      const color = new THREE.Color()
      mesh.getColorAt(index, color)
      if (this.fragments && removed) {
        if (!plane) removed.push(bounds.clone().intersect(cut))
        for (const lost of removed) {
          const p = lost.getCenter(this.position)
          p.y -= level.offset
          this.fragments.breakPanel(this.pose.compose(p, identity, lost.getSize(size)), color, this.tower.center)
        }
      }
      if (
        (mesh.geometry.type === 'ExtrudeGeometry' || level.pieces[i].solid) &&
        !this.cutRoof(level, level.pieces[i], worldCut, color, beam)
      )
        continue
      changed = true
      mesh.setMatrixAt(index, hidden)
      mesh.instanceMatrix.needsUpdate = true
      level.pieces.splice(i, 1)
      if (mesh === this.mesh) this.vacant.push(index)
      if (box)
        for (const piece of pieces) {
          piece.getSize(size)
          const m = new THREE.Matrix4().compose(
            piece.getCenter(this.position).applyQuaternion(orientation),
            orientation,
            size,
          )
          this.piece(level, m, color)
        }
    }
    for (let i = level.supports.length - 1; i >= 0; i--) {
      const { collider, position, rotation } = level.supports[i]
      const shape = collider.shape
      if (shape instanceof RAPIER.Cuboid) {
        size.copy(shape.halfExtents).multiplyScalar(2)
        bounds.copy(unit).applyMatrix4(this.pose.compose(position, rotation, size).premultiply(inverse))
      } else {
        if (
          this.tower.depth &&
          shape instanceof RAPIER.ConvexPolyhedron &&
          level.pieces.some(
            p =>
              (p.solid || p.mesh.geometry.type === 'ExtrudeGeometry') &&
              this.position.setFromMatrixPosition(p.matrix).distanceToSquared(position) < 0.001,
          )
        )
          continue
        if (
          !collider.intersectsShape(
            new RAPIER.Cuboid(...worldCut.getSize(size).multiplyScalar(0.5).toArray()),
            worldCut.getCenter(this.position),
            identity,
          )
        )
          continue
        bounds.copy(cut)
      }
      if (!bounds.intersectsBox(cut)) continue
      const pieces = plane ? plane.clip(bounds, this.standing * this.tower.pitch) : subtractBox(bounds, cut)
      if (!pieces) continue
      changed = true
      if (!plane && shape instanceof RAPIER.Cuboid) {
        bounds.intersect(cut)
        const volume = (box: THREE.Box3) => {
          const v = box.getSize(size)
          return v.x * v.y * v.z
        }
        if (volume(bounds) > volume(this.removed))
          this.removed.copy(bounds).applyMatrix4(this.pose.makeRotationFromQuaternion(orientation))
      }
      level.supports.splice(i, 1)
      this.remove(collider)
      for (const piece of pieces) {
        const p = piece.getCenter(new THREE.Vector3()).applyQuaternion(orientation)
        piece.getSize(size).multiplyScalar(0.5)
        const part = this.add(
          RAPIER.ColliderDesc.cuboid(size.x, size.y, size.z).setTranslation(p.x, p.y, p.z).setRotation(orientation),
        )
        level.supports.push({ collider: part, position: p, rotation: orientation })
      }
    }
    return changed
  }

  // Follow connections from the floor below through the actual cut boxes.
  // A trim strip can hang from a wall, but cannot hold up a concrete island.
  private releaseLoose(index: number) {
    const level = this.levels[index]
    const unit = new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5))
    const box = ({ position, rotation, collider }: Support) => {
      const half = (collider.shape as RAPIER.Cuboid).halfExtents
      return unit
        .clone()
        .applyMatrix4(this.pose.compose(position, rotation, this.position.copy(half).multiplyScalar(2)))
        .expandByScalar(0.005)
    }
    const connected = index ? this.levels[index - 1].supports.map(box) : []
    const loose = <T>(items: T[], bounds: (item: T) => THREE.Box3) => {
      const pending = new Map(items.map(item => [item, bounds(item)] as const))
      if (!index) {
        for (const [item, b] of pending) {
          if (b.min.y > 0) continue
          connected.push(b)
          pending.delete(item)
        }
      }
      for (const anchor of connected) {
        for (const [item, b] of pending) {
          if (!anchor.intersectsBox(b)) continue
          connected.push(b)
          pending.delete(item)
        }
      }
      return pending
    }
    const supports = loose(level.supports, box)
    for (const support of supports.keys()) this.remove(support.collider)
    level.supports = level.supports.filter(s => !supports.has(s))
    const pieces = loose(level.pieces, p => unit.clone().applyMatrix4(p.matrix).expandByScalar(0.005))
    for (const { mesh, index, matrix } of pieces.keys()) {
      const color = new THREE.Color()
      mesh.getColorAt(index, color)
      this.fragments!.breakPanel(matrix, color, this.tower.center)
      mesh.setMatrixAt(index, hidden)
      mesh.instanceMatrix.needsUpdate = true
      if (mesh === this.mesh) this.vacant.push(index)
    }
    level.pieces = level.pieces.filter(p => !pieces.has(p))
  }

  private slot() {
    const slot = this.vacant.pop()
    if (slot !== undefined) return slot
    if (this.count === this.mesh.instanceMatrix.count) {
      const old = this.mesh
      this.mesh = new THREE.InstancedMesh(old.geometry, old.material, this.count * 2)
      this.mesh.name = old.name
      this.mesh.frustumCulled = false
      this.mesh.castShadow = this.mesh.receiveShadow = true
      this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      this.mesh.instanceMatrix.array.set(old.instanceMatrix.array)
      this.mesh.setColorAt(0, new THREE.Color())
      this.mesh.instanceColor!.array.set(old.instanceColor!.array)
      for (const level of [...this.levels, this.roof])
        for (const piece of level.pieces) {
          if (piece.mesh === old) piece.mesh = this.mesh
        }
      for (const falling of this.detached) falling.remap(old, this.mesh)
      old.parent!.add(this.mesh)
      old.removeFromParent()
      old.dispose()
    }
    return this.count++
  }

  private piece(level: Level, matrix: THREE.Matrix4, color: THREE.Color) {
    const index = this.slot()
    this.mesh.setMatrixAt(index, matrix)
    this.mesh.setColorAt(index, color)
    level.pieces.push({ matrix, mesh: this.mesh, index })
  }

  private emitCourse(index: number, point: THREE.Vector3, rotation: THREE.Quaternion, outward?: THREE.Vector3) {
    if (!this.rubble || this.emittedCourses.has(index)) return
    this.emittedCourses.add(index)
    this.rubble(point, rotation, outward)
  }

  private fail(index: number, base = this.first, outward?: THREE.Vector3) {
    const packed = this.packed
    const level = this.levels[index]
    const { pitch, center, width } = this.tower
    level.broken = true
    const offset = (index - base) * (pitch - packed)
    if (this.fragments) {
      for (const { mesh, index, matrix } of level.pieces) {
        this.pose.copy(matrix).elements[13] -= offset
        const color = new THREE.Color()
        mesh.getColorAt(index, color)
        this.fragments.breakPanel(this.pose, color, center, this.speed)
      }
    }
    this.clearLevel(level)
    const y = index * pitch + packed / 2
    // Ejected material spreads around the foot of the stack. The upper
    // courses are narrower, with larger tilted fragments along the edges.
    const shrink = 1.12 - 0.49 * (index / this.tower.floors) ** 2
    const span = width * shrink,
      depth = (this.tower.depth ?? width) * shrink
    const rotation = this.tower.rotation ?? identity
    const slab = this.add(
      RAPIER.ColliderDesc.cuboid(span / 2, packed / 2, depth / 2)
        .setRotation(rotation)
        .setTranslation(center.x, y, center.z),
    )
    level.supports.push({ collider: slab, position: new THREE.Vector3(center.x, y, center.z), rotation })
    for (let i = 0; i < 4; i++)
      for (let j = 0; j < 4; j++) {
        const edge = i === 0 || i === 3 || j === 0 || j === 3
        const tilt = edge ? 0.5 : 0.09
        const matrix = new THREE.Matrix4().makeRotationFromEuler(
          new THREE.Euler((Math.random() - 0.5) * tilt, (Math.random() - 0.5) * 1.1, (Math.random() - 0.5) * tilt),
        )
        matrix.scale(
          new THREE.Vector3(
            span / 4 + Math.random() * 2,
            packed + (edge ? Math.random() : 0),
            depth / 4 + Math.random(),
          ),
        )
        matrix.setPosition(
          ((i - 1.5) * span) / 4 + Math.random() * 2 - 1,
          y,
          ((j - 1.5) * depth) / 4 + Math.random() * 2 - 1,
        )
        matrix.premultiply(this.pose.makeRotationFromQuaternion(rotation).setPosition(center))
        this.piece(
          level,
          matrix,
          new THREE.Color([0x827b70, 0xaca18e, 0x535f62, 0x8f867b][Math.floor(Math.random() * 4)]),
        )
      }
    level.offset = NaN
    const front = center.clone().setY(y - offset)
    if (this.rubble)
      this.emitCourse(
        index,
        front.clone().setY(front.y + (outward ? pitch * 0.46 : Math.min(0.9, pitch * 0.2))),
        rotation,
        outward,
      )
    this.move(level, offset)
    this.burst(front, width, this.speed)
    if (this.crushed % 3 === 0) this.eject(front)
  }

  private clearLevel(level: Level) {
    for (const { mesh, index } of level.pieces) {
      if (mesh === this.mesh) this.vacant.push(index)
      mesh.setMatrixAt(index, hidden)
      mesh.instanceMatrix.needsUpdate = true
    }
    level.pieces.length = 0
    for (const { collider } of level.supports) this.remove(collider)
    level.supports.length = 0
  }

  // A few large pieces have real mass and collision. Fine debris is pooled separately.
  private removeFlying(i: number) {
    const { body, index } = this.flying[i]
    this.world.removeRigidBody(body)
    this.mesh.setMatrixAt(index, hidden)
    this.mesh.instanceMatrix.needsUpdate = true
    this.vacant.push(index)
    this.flying.splice(i, 1)
  }

  private eject(front: THREE.Vector3) {
    const angle = (Math.PI / 2) * (this.crushed % 4)
    const axis = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle))
    const p = front
      .clone()
      .addScaledVector(axis, this.tower.width * 0.58 + 2)
      .addScaledVector(new THREE.Vector3(-axis.z, 0, axis.x), Math.random() * 16 - 8)
    p.y += 1
    const scale = new THREE.Vector3(1.8 + Math.random() * 2, 0.35 + Math.random() * 0.4, 1.7)
    const body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(p.x, p.y, p.z)
        .setLinvel(axis.x * 3, 0, axis.z * 3)
        .setAngvel({ x: 1.3, y: 0.6, z: -1.1 })
        .setCcdEnabled(true),
    )
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(scale.x / 2, scale.y / 2, scale.z / 2)
        .setDensity(560)
        .setFriction(0.92)
        .setRestitution(0),
      body,
    )
    const index = this.slot()
    this.mesh.setColorAt(index, new THREE.Color('#81796c'))
    this.mesh.setMatrixAt(index, this.pose.makeScale(scale.x, scale.y, scale.z).setPosition(p))
    this.flying.push({ body, scale, index, age: 0 })
  }

  private move(level: Level, offset: number, course?: number, fraction = 0) {
    if (level.offset === offset && course === undefined) return
    level.offset = offset
    // Interpolate back to level while descending. Rebuild from the original
    // pose so subsequent impacts never accumulate rotation or translation.
    const inclined = course !== undefined && this.incline
    if (inclined) {
      this.tilt.slerpQuaternions(identity, inclined.rotation, fraction)
      const pivot = this.position.copy(this.tower.center).setY(course * this.tower.pitch)
      const shift = this.shift.copy(pivot).applyQuaternion(this.tilt).negate().add(pivot)
      shift.y -= inclined.drop * fraction
      this.transform.makeRotationFromQuaternion(this.tilt).setPosition(shift)
    }
    for (const { matrix, mesh, index } of level.pieces) {
      if (inclined) this.pose.multiplyMatrices(this.transform, matrix)
      else this.pose.copy(matrix)
      this.pose.elements[13] -= offset
      mesh.setMatrixAt(index, this.pose)
      mesh.instanceMatrix.needsUpdate = true
    }
    for (const { collider, position, rotation } of level.supports) {
      this.position.copy(position)
      if (inclined) {
        this.position.applyMatrix4(this.transform)
        collider.setRotation(this.rotation.multiplyQuaternions(this.tilt, rotation))
      } else if (level.broken) collider.setRotation(rotation)
      this.position.y -= offset
      collider.setTranslation(this.position)
      if (this.falling && !level.broken) movingSurfaces.set(collider, this)
    }
  }

  // Symmetric support loss still produces a vertical progressive collapse.
  private draw() {
    const packed = this.packed
    const { pitch, floors } = this.tower
    const offset = this.crushed * (pitch - packed) + this.drop
    for (let i = this.first; i < floors; i++) {
      const collected = i <= this.first + this.crushed
      const previousDrop = Math.max(0, i - this.standing) * (pitch - packed)
      this.move(this.levels[i], collected ? (i - this.first) * (pitch - packed) : offset + previousDrop)
    }
    this.move(this.roof, offset)
    this.tower.footprint.height = (this.standing * pitch + this.packedFloors * packed - offset) / CITY_SCALE
    this.upload()
  }

  private upload() {
    this.mesh.count = this.count
    this.mesh.instanceMatrix.needsUpdate = true
    this.mesh.instanceColor!.needsUpdate = true
  }

  step(dt: number) {
    this.fragments?.step(dt)
    const packed = this.packed
    const { pitch, floors, width, center } = this.tower
    for (let i = this.flying.length - 1; i >= 0; i--) {
      const piece = this.flying[i]
      piece.age += dt
      if (piece.age > 14) {
        this.removeFlying(i)
      } else {
        this.pose.compose(
          this.position.copy(piece.body.translation()),
          this.rotation.copy(piece.body.rotation()),
          piece.scale,
        )
        this.mesh.setMatrixAt(piece.index, this.pose)
      }
      this.mesh.instanceMatrix.needsUpdate = true
    }
    for (const falling of this.detached) falling.render()
    if (this.yieldTime > 0) {
      this.yieldTime = Math.max(0, this.yieldTime - dt)
      if (!this.yieldTime) this.crushLowerFloor()
    }
    if (this.settling > 0) {
      const travel = pitch - packed
      const velocity = Math.sqrt(2 * fallAcceleration * Math.max(0, travel - this.settling))
      this.settling = Math.max(0, this.settling - velocity * dt - 0.5 * fallAcceleration * dt * dt)
      for (let i = 1; i < this.packedFloors; i++) {
        this.move(this.levels[this.standing + i], i * travel - this.settling, this.standing + i, this.settling / travel)
      }
      this.tower.footprint.height = (this.standing * pitch + this.packedFloors * packed + this.settling) / CITY_SCALE
      if (!this.settling && this.standing) this.loadFloor()
      else {
        if (!this.standing) {
          this.impact = undefined
          this.downwardImpulse = 0
        }
        this.mesh.instanceMatrix.needsUpdate = true
      }
    }
    // A packed stump can still drop if supports below it fail. Only bake
    // it into permanent rubble once the last supporting floor is gone.
    if (!this.tower.depth && !this.deposited && !this.standing && !this.settling && !this.falling) {
      this.deposited = true
      for (const level of this.levels) this.clearLevel(level)
      for (const dx of [-1, 1])
        for (const dz of [-1, 1]) {
          const point = center.clone().add(new THREE.Vector3((dx * width) / 4, 0, (dz * width) / 4))
          this.piles.deposit(this.world, point, width, pitch, this.packedFloors, this.toward)
        }
    }
    if (!this.falling) return
    this.drop += this.speed * dt + 0.5 * fallAcceleration * dt * dt
    this.speed += fallAcceleration * dt
    while (this.drop >= pitch - packed) {
      this.drop -= pitch - packed
      this.crushed++
      if (this.first + this.crushed === this.standing) {
        this.clearLevel(this.roof)
        for (let i = this.standing; i < floors; i++) {
          const level = this.levels[i]
          for (const support of level.supports) support.collider.setRotation(support.rotation)
          level.offset = NaN
          this.move(level, (i - this.first) * (pitch - packed))
        }
        this.standing = this.first
        this.first = -1
        this.packedFloors += this.crushed
        const top = this.standing * pitch + packed * this.packedFloors
        this.tower.footprint.height = top / CITY_SCALE
        this.burst(center.clone().setY(top), width, this.speed)
        this.upload()
        return
      }
      const mass = Math.min(floors, floors - this.first + this.crushed)
      this.speed *= (0.97 * mass) / (mass + 1)
      this.fail(this.first + this.crushed)
    }
    this.draw()
  }

  dispose() {
    this.fragments?.dispose()
    for (const mesh of this.roofMeshes) {
      mesh.removeFromParent()
      mesh.geometry.dispose()
      mesh.dispose()
    }
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    this.mesh.material.dispose()
    this.tower.footprint.height = (this.tower.floors * this.tower.pitch) / CITY_SCALE
    this.mesh.dispose()
  }
}
