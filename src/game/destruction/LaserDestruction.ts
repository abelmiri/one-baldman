import { VegetationSpread } from './VegetationSpread'
import {
  FLIGHT_RADIUS,
  heatBridgeReach,
  impactRadius,
  fractureMaterial,
  isBox,
  propPieces,
  type HeatMark,
  type Damage,
} from './Fracture'
import { BUILDING_GRAVITY_SCALE, breaksOnRebound, movingSurfaces } from './FallingStoreys'
import { RubblePiles } from './RubblePiles'
import { TowerCollapse } from './TowerCollapse'
import type { Destructible, DestructiblePart, Tower } from './Destructible'
import { HARD_IMPACT } from '../ImpactTime'
import { pressureWave } from './PressureWave'
import * as THREE from 'three'
import RAPIER from '@dimforge/rapier3d'
import { FractureChips } from '../effects/FractureChips'
import { FireEffects } from '../effects/FireEffects'
import { LaserBurnMarks } from '../effects/LaserBurnMarks'
import { DestructionArchive, type ArchivedChunk } from './DestructionArchive'
import {
  carveGeometry,
  collisionCells,
  reviveSolid,
  groupMaterial,
  type CarveInput,
  type CarveOutput,
  type CarveReply,
  type CarveRequest,
  type CarveSnapshot,
  type ConvexMeshData,
} from './LaserCarving'
import { MAX_BUILDING_FRAGMENTS } from './BuildingFragments'
import { GROUND_HEIGHT } from '../world/cityLayout'
import {
  clipSolid,
  laserSolid,
  solidGeometry,
  translatedSolid,
  type LaserSolid,
  type SolidConnections,
} from './LaserGeometry'

export function breaksOnContact(owner: Destructible, speed: number) {
  if (owner.kind === 'building') return false
  if (owner.kind === 'pebble') return speed > 0.6
  if (owner.kind === 'prop') return speed > 3
  return speed * 3.6 > 50
}

type Chunk = {
  heatMarks?: HeatMark[]
  owner: Destructible
  solids: LaserSolid[]
  mesh: THREE.Mesh
  body?: RAPIER.RigidBody
  settled?: boolean
  debrisAge?: number
  idleAge?: number
  archiveKey?: string
  archiving?: boolean
  hydrating?: Promise<boolean>
  colliders: RAPIER.Collider[]
  cells: Map<LaserSolid, RAPIER.Collider>
  connections: SolidConnections
}
type RubbleHit = {
  target: Destructible | Chunk
  point: THREE.Vector3
  normal: THREE.Vector3
  speed: number
  radius: number
}
type LaserHit = {
  collider: RAPIER.Collider
  point: THREE.Vector3
  direction: THREE.Vector3
  eye: number
  radius?: number
  depth?: number
  surfaceNormal?: THREE.Vector3
}
type Burn = {
  owner: Destructible
  target: Destructible | Chunk
  elapsed: number
  duration: number
  radius?: number
  depth?: number
  drawIndex?: number
  dirty: boolean
  workerFailures?: number
  tool: NonNullable<Damage['tool']>
  speed?: number
  floorY?: number
  point: THREE.Vector3
  direction: THREE.Vector3
  normal: THREE.Vector3
  worldPoint: THREE.Vector3
  worldDirection: THREE.Vector3
  worldNormal: THREE.Vector3
}
type CarveJob = {
  id: number
  owner: Destructible
  burns: Burn[]
  sources: { chunk?: Chunk; solids: LaserSolid[]; input: CarveInput }[]
  staged: Map<LaserSolid, RAPIER.Collider>
  stagedBodies: Set<RAPIER.RigidBody>
  results?: CarveOutput[]
  error?: string
  preparing?: Generator<void, (PreparedSource | null)[]>
  prepared?: (PreparedSource | null)[]
}
type PreparedSource = {
  solids: LaserSolid[]
  connections: SolidConnections
  prepared: PreparedCarve
}
type PreparedCarve = {
  groups: LaserSolid[][]
  geometry: CarveOutput['geometry']
  localSolids: (LaserSolid[] | null)[]
  groupInfo: CarveOutput['groupInfo']
  bodies: (RAPIER.RigidBody | undefined)[]
  connections: SolidConnections[]
}
const MELT_TIME = 1.5
const BUILDING_LASER_RADIUS = 0.4 * Math.SQRT2
const BUILDING_LASER_DEPTH = 1.24
const MAX_BURNS = 256
const MAX_DEBRIS = 128
const DEBRIS_LIFETIME = 30
const BUILDING_DEBRIS_LIFETIME = 60
const DEBRIS_DISTANCE = 300
const COLD_STORAGE_DELAY = 8

// Rapier's descriptor factories defer validation to WASM. A collapsed convex
// shape returns undefined despite the non-nullable Shape.intoRaw() declaration.
class PreparedConvexShape extends RAPIER.ConvexPolyhedron {
  private raw?: ReturnType<RAPIER.ConvexPolyhedron['intoRaw']>

  prepare() {
    this.raw = super.intoRaw()
    return this.raw !== undefined
  }

  override intoRaw() {
    const raw = this.raw
    this.raw = undefined
    return raw ?? super.intoRaw()
  }

  releaseUnused() {
    this.raw?.free()
    this.raw = undefined
  }
}

/** Lazy geometry replacement: untouched scenery retains the original instanced draws. */
export class LaserDestruction {
  readonly objects: Destructible[] = []
  private chunks: Chunk[] = []
  private collapses = new Map<Destructible, TowerCollapse>()
  private panel = new THREE.BoxGeometry()
  private impactPatches = new Map<Destructible, RubbleHit[]>()
  private originalTreeColors = new Map<DestructiblePart, THREE.Color>()
  private fire: FireEffects
  private spread: VegetationSpread
  private piles: RubblePiles
  private chips: FractureChips
  private vegetation: THREE.Box3[] = []
  private targets = new Map<number, Destructible | Chunk>()
  private material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88 })
  private ground?: RAPIER.Collider
  private world: RAPIER.World | null = null
  private previous = new Map<number, { owner: Destructible; point: THREE.Vector3 }>()
  private burns: Burn[] = []
  private flightTargets = new Map<Destructible, THREE.Box3>()
  private flightBounds = new THREE.Box3()
  private debrisBounds = new THREE.Box3()
  private burnTime = 0
  private carveWorker?: Worker
  private carveJob?: CarveJob
  private nextCarveId = 0
  private workerSnapshot?: number
  private carveSnapshots = new WeakMap<LaserSolid[], CarveSnapshot>()
  private stagedColliders?: Map<LaserSolid, RAPIER.Collider>
  private physicsMeshes = new WeakMap<LaserSolid, ConvexMeshData>()
  private archive = new DestructionArchive()
  private archiveIndex = 0
  private generation = 0
  private burnMarks: LaserBurnMarks

  constructor(
    private root: THREE.Group,
    private dust: (
      point: THREE.Vector3Like,
      normal: THREE.Vector3Like,
      speed: number,
      width?: number,
      recoil?: boolean,
    ) => void = () => {},
    private fireBlocked: (point: THREE.Vector3) => boolean = () => false,
  ) {
    this.fire = new FireEffects(root)
    this.spread = new VegetationSpread(root, this.fire, (tree, point) => this.igniteTree(tree, point), fireBlocked)
    this.piles = new RubblePiles(root)
    this.chips = new FractureChips(root)
    this.burnMarks = new LaserBurnMarks(MAX_BURNS, BUILDING_LASER_RADIUS, MELT_TIME)
    root.add(this.burnMarks)
  }

  private hitTower(
    owner: Destructible,
    point: THREE.Vector3,
    direction: THREE.Vector3,
    radius: number,
    depth: number,
    speed: number,
    floorY?: number,
  ) {
    if (!this.world || !owner.tower) return false
    const tower = this.collapses.get(owner) ?? this.prepareTower(owner, this.world)
    if (
      !tower.damage(
        point,
        direction,
        radius,
        depth,
        floorY,
        speed && owner.tower.depth ? direction.clone().negate() : undefined,
      )
    )
      return false
    const normal = direction.clone().negate()
    if (speed && owner.tower.depth && tower.failedStorey >= 0) {
      this.breathStoreyRecoil(owner.tower, tower.failedStorey, normal, point)
    } else if (speed && !tower.removed.isEmpty()) {
      // Feed the actual missing wall section to the same fragment and impulse
      // path as ordinary loose debris. Subsequent gusts can pick it up again.
      const size = tower.removed.getSize(new THREE.Vector3())
      const matrix = new THREE.Matrix4()
        .makeScale(size.x, size.y, size.z)
        .setPosition(tower.removed.getCenter(new THREE.Vector3()))
      const part = { geometry: this.panel, matrix, color: owner.parts[0].color }
      this.shatter(
        { kind: 'prop', towerDebris: true, parts: [part], damaged: false, colliders: [] },
        point,
        direction,
        speed,
        2,
      )
    } else {
      this.dust(point, normal, 14)
      this.chips.burst(point, normal, 24, false)
    }
    return true
  }

  /** Replace the vanished face with a short visual recoil, without adding rigid bodies. */
  private breathStoreyRecoil(tower: Tower, floor: number, outward: THREE.Vector3, hit: THREE.Vector3) {
    const rotation = tower.rotation ?? new THREE.Quaternion()
    const inverse = rotation.clone().invert()
    const front = outward.clone().applyQuaternion(inverse)
    if (Math.hypot(front.x, front.z) < 0.2) front.copy(hit).sub(tower.center).applyQuaternion(inverse)
    const onX = Math.abs(front.x) > Math.abs(front.z)
    const hx = tower.width / 2,
      hz = (tower.depth ?? tower.width) / 2
    const side = (onX ? front.x : front.z) < 0 ? -1 : 1
    const point = new THREE.Vector3()
    // Spread across the failed band instead of using the original small impact point.
    const sites = 5
    for (let i = 0; i < sites; i++) {
      const across = ((2 * (i + 0.5)) / sites - 1) * 0.92
      const height = (floor + (i % 2 ? 0.6 : 0.38)) * tower.pitch
      point
        .set(onX ? side * hx : across * hx, height, onX ? across * hz : side * hz)
        .applyQuaternion(rotation)
        .add(tower.center)
        .addScaledVector(outward, 0.12)
      this.chips.recoil(point, outward)
      if (i % 2 === 0) this.dust(point, outward, 16, undefined, true)
    }
  }

  private prepareTower(owner: Destructible, world: RAPIER.World) {
    owner.damaged = true
    const remove = (collider: RAPIER.Collider) => {
      this.targets.delete(collider.handle)
      const index = owner.colliders.indexOf(collider)
      if (index !== -1) owner.colliders.splice(index, 1)
      world.removeCollider(collider, true)
    }
    const add = (desc: RAPIER.ColliderDesc) => {
      const collider = world.createCollider(desc.setFriction(0.9))
      this.register(owner, collider)
      return collider
    }
    const up = new THREE.Vector3(0, 1, 0)
    const tower = new TowerCollapse(
      this.root,
      world,
      owner,
      (collider, point, normal, speed) => this.strikeNeighbor(owner, collider, point, normal, speed),
      collider => collider === this.ground || collider.parent()?.userData === 'rubble-pile',
      collider => {
        if (collider === this.ground) return true
        const other = this.ownerOf(collider)
        return other !== owner && other?.kind === 'building' && !collider.parent()?.isDynamic()
      },
      remove,
      add,
      (center, width, speed) => {
        this.dust(center, up, 24 + speed, width)
        this.chips.burst(center, up, 40, false, width)
      },
      this.piles,
      owner.tower?.depth
        ? (point, rotation, outward) =>
            this.chips.storeyRubble(point, owner.tower!.width, owner.tower!.depth!, rotation, outward)
        : undefined,
    )
    this.collapses.set(owner, tower)
    return tower
  }

  private strikeNeighbor(
    source: Destructible,
    collider: RAPIER.Collider,
    point: THREE.Vector3,
    normal: THREE.Vector3,
    speed: number,
  ) {
    const target = this.targets.get(collider.handle)
    if (!target || ('owner' in target && target.body)) return
    const other = 'owner' in target ? target.owner : target
    if (other === source || (other.kind !== 'building' && other.damaged)) return
    const radius = Math.min(4.8, 0.9 + speed * 0.09)
    const patches = this.impactPatches.get(other) ?? []
    const patch = patches.find(
      p => p.normal.dot(normal) > 0.7 && p.point.distanceToSquared(point) < Math.max(p.radius, radius) ** 2,
    )
    const hit = { target, point, normal, speed, radius }
    if (!patch) patches.push(hit)
    else if (patch.speed < speed) Object.assign(patch, hit)
    this.impactPatches.set(other, patches)
  }

  /** A CCD strike can last just one solver step. Resolve all contacts before
   * removing any target, since one wall can be struck in several places. */
  afterPhysicsStep() {
    for (const collapse of this.collapses.values()) collapse.contacts()
    for (const [other, patches] of this.impactPatches) {
      for (const { target, point, normal, speed, radius } of patches) {
        const direction = normal.clone().negate()
        if (other.kind !== 'building') {
          this.shatter(other, point, direction, Math.max(20, speed))
          break
        }
        // A falling floor pulverizes the wall instead of blasting out prop-sized blocks.
        if (other.tower) this.hitTower(other, point, direction, radius, radius, 0)
        else if (
          !this.burns.some(
            b =>
              b.owner === other &&
              b.tool === 'impact' &&
              b.worldPoint.distanceToSquared(point) < (b.radius ?? 0) ** 2 &&
              b.worldNormal.dot(normal) > 0.7,
          )
        ) {
          this.punch(target, point, direction, normal, 'impact', speed, radius, radius)
        }
      }
    }
    this.impactPatches.clear()
    let shattered: Set<Chunk> | undefined
    for (const chunk of this.chunks) {
      if (!chunk.body || chunk.settled || (chunk.owner.kind !== 'building' && !chunk.owner.towerDebris)) continue
      if (!breaksOnRebound(chunk.body)) continue
      this.chips.burst(new THREE.Vector3().copy(chunk.body.worldCom()), new THREE.Vector3(0, 1, 0), 40, false, 1)
      shattered ??= new Set()
      shattered.add(chunk)
    }
    if (shattered) this.removeDebris(shattered)
  }

  collapseLevel(listener: THREE.Vector3) {
    let peak = 0
    for (const collapse of this.collapses.values()) peak = Math.max(peak, collapse.levelAt(listener))
    return peak
  }

  private clearCollapses() {
    for (const collapse of this.collapses.values()) collapse.dispose()
    this.collapses.clear()
    this.piles.dispose()
    this.impactPatches.clear()
  }

  /** A first contact starts an independent fuse; repeated hits never restart it. */
  ignite(collider: RAPIER.Collider, point: THREE.Vector3, direction: THREE.Vector3, normal: THREE.Vector3Like) {
    const target = this.targets.get(collider.handle)
    const owner = target && ('owner' in target ? target.owner : target)
    if (!target || !owner) {
      this.igniteVegetation(point)
      return
    }
    if (this.collapses.get(owner)?.falling) return
    if (owner.kind === 'building' && Math.hypot(normal.x, normal.y, normal.z) < 1e-4) return
    this.touch(owner)
    if ('owner' in target && this.deferUntilHot(owner, () => this.ignite(collider, point, direction, normal), target))
      return
    if (owner.kind === 'rock' || owner.kind === 'prop' || owner.kind === 'pebble') {
      this.shatter(owner, point, direction, 23)
      return
    }
    if (owner.kind === 'car') {
      if (!owner.damaged) {
        this.shatter(owner, point, direction, 28)
        this.fire.ignite(point, 3, true)
        this.fire.ignite(point, 1.4)
        this.dust(point, normal, 28)
      }
      return
    }
    if (owner.kind === 'tree') {
      this.igniteTree(owner, point)
      return
    }
    if (
      this.burns.some(
        burn =>
          burn.duration > 0 &&
          burn.target === target &&
          burn.worldPoint.distanceToSquared(point) <= 0.22 * 0.22 &&
          burn.worldNormal.dot(normal) > 0.95,
      ) ||
      this.burns.length >= MAX_BURNS
    )
      return
    const burn: Burn = {
      owner,
      target,
      tool: 'heat',
      elapsed: 0,
      duration: MELT_TIME,
      radius: BUILDING_LASER_RADIUS,
      depth: BUILDING_LASER_DEPTH,
      dirty: true,
      point: new THREE.Vector3(),
      direction: new THREE.Vector3(),
      normal: new THREE.Vector3(),
      worldPoint: point.clone(),
      worldDirection: direction.clone(),
      worldNormal: new THREE.Vector3().copy(normal),
    }
    this.attachBurn(burn, target)
    this.burns.push(burn)
    this.drawBurn(this.burnMarks.count++, burn)
  }

  queueContact(collider: RAPIER.Collider, point: THREE.Vector3, normal: THREE.Vector3, speed = 0, floorY?: number) {
    if (normal.lengthSq() < 1e-8) return
    const target = this.targets.get(collider.handle)
    if (!target) return
    const owner = 'owner' in target ? target.owner : target
    const inward = normal.clone().normalize().negate()
    if (owner.kind !== 'building') {
      if (!owner.damaged && breaksOnContact(owner, speed)) this.shatter(owner, point, inward, speed)
      return
    }
    const energy = Math.min(1, (speed / 55) ** 2)
    this.punch(target, point, inward, normal, 'impact', speed, impactRadius(speed), 0.65 + energy * 1.8, floorY)
  }

  private punch(
    target: Destructible | Chunk,
    point: THREE.Vector3,
    direction: THREE.Vector3,
    normal: THREE.Vector3,
    tool: 'pressure' | 'impact' | 'flight',
    speed: number,
    radius: number,
    depth: number,
    floorY?: number,
  ) {
    const owner = 'owner' in target ? target.owner : target
    if (owner.tower) {
      if (tool === 'pressure' || speed >= HARD_IMPACT || floorY !== undefined) {
        this.hitTower(owner, point, direction, radius, depth, tool === 'pressure' ? speed : 0, floorY)
      }
      return
    }
    this.touch(owner)
    if (
      this.deferUntilHot(owner, () => this.punch(target, point, direction, normal, tool, speed, radius, depth, floorY))
    )
      return
    // Leave space for direct player actions during a large collapse.
    if (this.burns.length >= MAX_BURNS - (tool === 'impact' ? 16 : 0)) return
    if (
      this.burns.some(
        b =>
          b.tool === tool &&
          b.owner === owner &&
          b.worldPoint.distanceToSquared(point) < (tool === 'flight' ? 0.01 : 0.25) &&
          b.worldNormal.dot(normal) > 0.5,
      )
    )
      return
    const burn: Burn = {
      owner,
      target,
      tool,
      speed,
      radius,
      depth,
      floorY,
      elapsed: 0,
      duration: 0,
      dirty: true,
      point: new THREE.Vector3(),
      direction: new THREE.Vector3(),
      normal: new THREE.Vector3(),
      worldPoint: point.clone(),
      worldDirection: direction.clone(),
      worldNormal: normal.clone().normalize(),
    }
    this.attachBurn(burn, target)
    this.burns.push(burn)
    const job = this.carveJob
    if (job && job.burns.every(sample => sample.duration - sample.elapsed > 0.08)) {
      // Ignore the old reply by job id. Keep the warm worker and its hull cache.
      this.carveJob = undefined
      this.workerSnapshot = undefined
      this.discardStaged(job)
    }
  }

  queueFlightPath(collider: RAPIER.Collider, from: THREE.Vector3, to: THREE.Vector3, normal: THREE.Vector3) {
    const target = this.targets.get(collider.handle)
    const owner = target && ('owner' in target ? target.owner : target)
    const distance = from.distanceTo(to)
    if (!target || owner?.kind !== 'building' || distance < 1e-6) return
    if (owner.tower) {
      const axis = to.clone().sub(from).normalize()
      // Include both end caps. A grazing sweep may only touch trim alongside the hero.
      const steps = Math.ceil(distance / FLIGHT_RADIUS)
      for (let i = 0; i < steps; i++) {
        const start = from
          .clone()
          .lerp(to, i / steps)
          .addScaledVector(axis, -FLIGHT_RADIUS * 0.6)
        this.hitTower(owner, start, axis, FLIGHT_RADIUS, distance / steps + FLIGHT_RADIUS * 1.6, 0)
      }
      return
    }
    if (this.burns.length >= MAX_BURNS) return
    if (!this.flightTargets.has(owner)) {
      const bounds = new THREE.Box3()
      for (const part of owner.parts) {
        if (!part.geometry.boundingBox) part.geometry.computeBoundingBox()
        bounds.union(part.geometry.boundingBox!.clone().applyMatrix4(part.matrix))
      }
      if (owner.transform) bounds.applyMatrix4(owner.transform.matrixWorld)
      this.flightTargets.set(owner, bounds)
    }
    const direction = to
      .clone()
      .sub(from)
      .multiplyScalar(1 / distance)
    let last: Burn | undefined
    for (let i = this.burns.length - 1; i >= 0; i--) {
      const b = this.burns[i]
      if (b.tool === 'flight' && b.owner === owner) {
        last = b
        break
      }
    }
    if (last && !this.carveJob?.burns.includes(last) && last.direction.dot(direction) > 0.9999) {
      const along = from.clone().sub(last.point).dot(last.direction)
      if (along >= 0 && along <= last.depth! && along < 12 && from.distanceToSquared(last.point) - along ** 2 < 0.01) {
        last.depth = Math.max(last.depth!, along + distance + FLIGHT_RADIUS)
        return
      }
    }
    this.punch(
      target,
      from,
      direction,
      normal.lengthSq() ? normal : direction.clone().negate(),
      'flight',
      0,
      FLIGHT_RADIUS,
      distance + FLIGHT_RADIUS,
    )
  }

  continueFlightPath(from: THREE.Vector3, to: THREE.Vector3) {
    this.flightBounds.min.copy(from).min(to).addScalar(-FLIGHT_RADIUS)
    this.flightBounds.max.copy(from).max(to).addScalar(FLIGHT_RADIUS)
    for (const [owner, bounds] of this.flightTargets) {
      if (!this.flightBounds.intersectsBox(bounds)) {
        this.flightTargets.delete(owner)
        continue
      }
      const collider = !owner.damaged
        ? owner.colliders[0]
        : this.chunks.find(chunk => chunk.owner === owner && chunk.colliders.length)?.colliders[0]
      if (collider) this.queueFlightPath(collider, from, to, to.clone().sub(from).normalize().negate())
      else this.flightTargets.delete(owner)
    }
  }

  endFlightPath() {
    this.flightTargets.clear()
  }

  setFireWind(speed: number, direction: number) {
    this.fire.setWind(speed, direction)
  }

  updateBurns(dt: number) {
    this.spread.update(dt)
    this.fire.update(dt)
    this.chips.update(dt)
    if (this.burns.length === 0) {
      this.burnMarks.count = 0
      if (this.carveJob) {
        const job = this.carveJob
        this.clearCarving()
        this.discardStaged(job)
      }
      return
    }
    const elapsed = Math.max(0, dt)
    this.burnTime += elapsed
    this.burnMarks.material.uniforms.burnTime.value = this.burnTime
    let active = 0
    for (const burn of this.burns) {
      if (!this.resolveBurn(burn)) continue
      this.burnWorldPose(burn)
      burn.elapsed += elapsed
      if (burn.owner.tower && burn.elapsed >= burn.duration) {
        this.hitTower(burn.owner, burn.worldPoint, burn.worldDirection, BUILDING_LASER_RADIUS, BUILDING_LASER_DEPTH, 0)
        continue
      }
      this.burns[active++] = burn
    }
    this.burns.length = active
    this.finishCarve()
    if (!this.carveJob) {
      // Use the fuse time to prepare cuts away from the animation thread.
      const first = this.burns.reduce<Burn | undefined>((first, burn) => {
        if (burn.owner.tower || burn.elapsed < Math.max(0, burn.duration - 0.5)) return first
        return !first || burn.duration - burn.elapsed < first.duration - first.elapsed ? burn : first
      }, undefined)
      if (first) this.startCarve(first.owner)
    }
    let mark = 0
    for (const burn of this.burns) if (burn.duration > 0) this.drawBurn(mark++, burn)
    this.burnMarks.count = mark
  }

  private igniteTree(owner: Destructible, point: THREE.Vector3) {
    if (this.fire.isBurning(owner) || this.originalTreeColors.has(owner.parts[0])) return
    const charcoal = new THREE.Color('#241b16')
    for (const part of owner.parts) {
      if (this.originalTreeColors.has(part)) continue
      this.originalTreeColors.set(part, part.color.clone())
      part.color = part.color.clone().lerp(charcoal, 0.94)
      if (part.mesh && part.index !== undefined) {
        part.mesh.setColorAt(part.index, part.color)
        if (part.mesh.instanceColor) part.mesh.instanceColor.needsUpdate = true
      }
    }
    const anchors: THREE.Vector3[] = []
    const sample = (geometry: THREE.BufferGeometry, matrix: THREE.Matrix4) => {
      const vertices = geometry.getAttribute('position')
      geometry.computeBoundingBox()
      const center = geometry.boundingBox!.getCenter(new THREE.Vector3()).applyMatrix4(matrix)
      const candidates = Array.from({ length: vertices.count }, (_, index) =>
        new THREE.Vector3().fromBufferAttribute(vertices, index).applyMatrix4(matrix),
      )
      // Extremal vertices distribute emitters around each primitive, including indexed meshes.
      for (let i = 0; i < 8; i++) {
        const direction = new THREE.Vector3(Math.sin((i * Math.PI) / 4), 0.15, Math.cos((i * Math.PI) / 4))
        const vertex = candidates.reduce((best, candidate) =>
          candidate.dot(direction) > best.dot(direction) ? candidate : best,
        )
        anchors.push(vertex.clone().addScaledVector(vertex.clone().sub(center).normalize(), 0.18))
      }
    }
    if (!owner.damaged) {
      owner.transform?.updateWorldMatrix(true, false)
      const pose = owner.transform?.matrixWorld ?? new THREE.Matrix4()
      for (const part of owner.parts) sample(part.geometry, pose.clone().multiply(part.matrix))
    } else
      for (const chunk of this.chunks)
        if (chunk.owner === owner) {
          for (const cell of chunk.solids) for (const face of cell.faces) face.color = charcoal
          chunk.mesh.geometry.dispose()
          chunk.mesh.geometry = solidGeometry(chunk.solids, new THREE.Vector3())
          chunk.mesh.updateWorldMatrix(true, false)
          sample(chunk.mesh.geometry, chunk.mesh.matrixWorld)
        }
    this.fire.ignite(point, 1.8, false, anchors, owner)
    this.spread.treeLit(owner)
  }

  registerVegetation(bounds: THREE.Box3, lawn = true) {
    if (lawn) this.spread.addLawn(bounds)
    this.vegetation.push(bounds.clone().expandByScalar(0.4))
  }

  private igniteVegetation(point: THREE.Vector3) {
    if (this.fireBlocked(point) || this.spread.ignite(point)) return
    if (this.vegetation.some(bounds => bounds.containsPoint(point))) this.fire.igniteGround(point)
  }

  /** Clip embedded stones at grade so newly spawned bodies start above ground. */
  private shatter(owner: Destructible, point: THREE.Vector3, direction: THREE.Vector3, speed: number, force = 1) {
    if (!this.world || owner.damaged) return
    const source = this.activate(owner)!
    let solids = source.solids
    const stone = owner.kind === 'rock' || owner.kind === 'pebble'
    if (stone) {
      const grade = new THREE.Plane(new THREE.Vector3(0, -1, 0), GROUND_HEIGHT)
      solids = solids
        .map(cell => clipSolid(cell, grade, owner.parts[0].color))
        .filter((cell): cell is LaserSolid => !!cell)
    }
    const limit = owner.kind === 'pebble' ? 1 : owner.kind === 'prop' ? 4 : stone ? 6 : 10
    // Keep authored prop fragments independent instead of merging them back into large slabs.
    const authored = owner.kind === 'prop' && owner.parts.some(part => part.fractureParts?.length)
    const groups = authored ? solids.map(cell => [cell]) : propPieces(solids, point, limit)
    this.chunks.splice(this.chunks.indexOf(source), 1)
    source.mesh.geometry.dispose()
    for (const [index, cells] of groups.entries()) {
      const bounds = new THREE.Box3()
      cells.forEach(cell => bounds.union(cell.bounds))
      const center = bounds.getCenter(new THREE.Vector3())
      const offset = center.clone().negate()
      const solids = cells.map(cell => translatedSolid(cell, offset))
      const mesh = new THREE.Mesh(solidGeometry(solids, new THREE.Vector3()), this.material)
      mesh.name = `Shattered ${owner.kind}`
      mesh.castShadow = mesh.receiveShadow = true
      mesh.position.copy(center)
      const body = this.world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(center.x, center.y, center.z)
          .setLinearDamping(0.12)
          .setAngularDamping(0.18)
          .setCcdEnabled(true),
      )
      const chunk: Chunk = {
        owner,
        solids,
        mesh,
        body,
        debrisAge: 0,
        colliders: [],
        cells: new Map(),
        connections: new Map(),
      }
      this.updateColliders(chunk)
      const outward = center.clone().sub(point).normalize()
      const velocity = owner.velocity?.clone() ?? new THREE.Vector3()
      velocity
        .addScaledVector(direction, Math.min(speed * 0.3, 18) * force)
        .addScaledVector(outward, (3 + Math.min(speed * 0.12, 8)) * force)
      velocity.y += 3 * force
      body.setLinvel(velocity, true)
      body.setAngvel({ x: Math.sin(index * 2.4) * 3, y: Math.cos(index * 1.7) * 3, z: Math.sin(index + 0.8) * 3 }, true)
      this.root.add(mesh)
      this.chunks.push(chunk)
    }
    const normal = direction.clone().negate()
    this.chips.burst(point, normal, speed, false)
    this.dust(point, normal, speed)
  }

  private fractureParts(owner: Destructible) {
    if (!owner.parts.some(part => part.fractureParts)) return owner.parts
    return owner.parts.flatMap(
      part =>
        part.fractureParts?.map(({ geometry, matrix }) => ({
          geometry,
          matrix: part.matrix.clone().multiply(matrix),
          color: part.color,
          structural: part.structural,
        })) ?? [part],
    )
  }

  private sourceSolids(owner: Destructible) {
    owner.transform?.updateWorldMatrix(true, false)
    const pose = owner.transform?.matrixWorld ?? new THREE.Matrix4()
    return this.fractureParts(owner).map(part =>
      laserSolid(part.geometry, pose.clone().multiply(part.matrix), part.color, part.structural),
    )
  }

  private startCarve(owner: Destructible) {
    const oldest = this.burns.reduce(
      (age, burn) => (burn.owner === owner ? Math.max(age, burn.elapsed - burn.duration) : age),
      -Infinity,
    )
    // Nearby deadlines share work; old fuses never wait for a much newer point.
    const burns = this.burns.filter(
      burn =>
        burn.owner === owner &&
        burn.elapsed >= Math.max(0, burn.duration - 0.5) &&
        burn.elapsed - burn.duration >= oldest - 0.08,
    )
    const chunks = this.chunks.filter(chunk => chunk.owner === owner)
    const sources = (owner.damaged ? chunks : [undefined]).flatMap(chunk => {
      const body = chunk?.body
      const inverse = body ? new THREE.Quaternion().copy(body.rotation()).invert() : null
      const localCenter = chunk?.mesh.geometry.boundingSphere?.center
      const localRadius = chunk?.mesh.geometry.boundingSphere?.radius
      const sweep = new THREE.Line3(),
        closest = new THREE.Vector3()
      const shots = burns.flatMap(burn => {
        if (chunk && burn.tool !== 'flight' && burn.target !== chunk) return []
        const point = burn.worldPoint.clone(),
          direction = burn.worldDirection.clone()
        const surfaceNormal = burn.duration > 0 ? burn.worldNormal.clone() : undefined
        // The worker cuts moving fragments in body-local coordinates.
        const floor = burn.floorY === undefined ? undefined : new THREE.Plane(new THREE.Vector3(0, -1, 0), burn.floorY)
        if (inverse && body) {
          if (floor) {
            floor.constant -= body.translation().y
            floor.normal.applyQuaternion(inverse)
          }
          point.sub(body.translation()).applyQuaternion(inverse)
          direction.applyQuaternion(inverse)
          surfaceNormal?.applyQuaternion(inverse)
        }
        if (burn.tool === 'flight' && localCenter && localRadius !== undefined) {
          sweep.start.copy(point)
          sweep.end.copy(point).addScaledVector(direction, burn.depth!)
          sweep.closestPointToPoint(localCenter, true, closest)
          if (closest.distanceTo(localCenter) > localRadius + burn.radius! + 0.08) return []
        }
        return [
          {
            point,
            direction,
            radius: burn.radius,
            depth: burn.depth,
            surfaceNormal,
            floor,
            tool: burn.tool,
            speed: burn.speed,
          },
        ]
      })
      if (!shots.length) return []
      const solids = chunk?.solids ?? []
      return [
        {
          chunk,
          solids,
          input: {
            solids,
            connections: chunk?.connections,
            shots,
            heatMarks: shots.some(s => s.tool === 'heat') ? chunk?.heatMarks : undefined,
            kind: owner.kind,
            supportLength: owner.supportLength,
            moving: !!body,
            visible: !!chunk?.mesh.parent,
          } as CarveInput,
        },
      ]
    })
    if (!sources.length) {
      this.burns = this.burns.filter(burn => !burns.includes(burn))
      return
    }
    if (owner.kind === 'building') {
      let available = MAX_BUILDING_FRAGMENTS - chunks.length
      for (const [index, source] of sources.entries()) {
        const share = Math.ceil(available / (sources.length - index))
        source.input.fragmentLimit = source.chunk ? 1 + share : MAX_BUILDING_FRAGMENTS
        available -= share
      }
    }
    if (!owner.damaged) {
      const templates = new Map<THREE.BufferGeometry, Float32Array>()
      owner.transform?.updateWorldMatrix(true, false)
      const pose = owner.transform?.matrixWorld ?? new THREE.Matrix4()
      sources[0].input.parts = this.fractureParts(owner).map(part => {
        let positions = templates.get(part.geometry)
        if (!positions) {
          const source = part.geometry.getAttribute('position')
          positions = new Float32Array(source.count * 3)
          for (let i = 0; i < source.count; i++) {
            positions[i * 3] = source.getX(i)
            positions[i * 3 + 1] = source.getY(i)
            positions[i * 3 + 2] = source.getZ(i)
          }
          templates.set(part.geometry, positions)
        }
        return {
          positions,
          structural: part.structural,
          matrix: pose.clone().multiply(part.matrix).elements,
          color: part.color.toArray(),
        }
      })
    }
    const job: CarveJob = { id: this.nextCarveId++, owner, burns, sources, staged: new Map(), stagedBodies: new Set() }
    this.carveJob = job
    try {
      if (!this.carveWorker) {
        const worker = new Worker(new URL('./LaserWorker.ts', import.meta.url), { type: 'module' })
        this.carveWorker = worker
        worker.onmessage = ({ data }: MessageEvent<CarveReply>) => {
          const current = this.carveJob
          if (this.carveWorker !== worker || current?.id !== data.id) return
          if ('error' in data) current.error = data.error
          else {
            current.results = data.results
            this.workerSnapshot = data.id
          }
        }
        worker.onerror = event => {
          if (this.carveWorker === worker && this.carveJob)
            this.carveJob.error = event.message || 'Worker failed to load'
        }
        worker.onmessageerror = () => {
          if (this.carveWorker === worker && this.carveJob) this.carveJob.error = 'Could not read carve result'
        }
      }
      const request: CarveRequest = {
        id: job.id,
        sources: sources.map(({ input, solids }) => {
          const snapshot = this.carveSnapshots.get(solids)
          if (!snapshot || snapshot.job !== this.workerSnapshot) return input
          const { solids: _solids, connections: _connections, ...parameters } = input
          return { ...parameters, snapshot }
        }),
      }
      this.carveWorker.postMessage(request)
    } catch (error) {
      job.error = String(error)
    }
  }

  private finishCarve() {
    const job = this.carveJob
    if (!job || (!job.results && !job.error)) return
    // Direct cuts or a reset may have invalidated the worker's snapshot.
    const count = this.chunks.filter(chunk => chunk.owner === job.owner).length
    const exceedsLimit =
      job.owner.kind === 'building' &&
      job.results &&
      count + job.results.reduce((sum, result, i) => sum + result.groups.length - Number(!!job.sources[i].chunk), 0) >
        MAX_BUILDING_FRAGMENTS
    if (
      exceedsLimit ||
      job.sources.some(source =>
        source.chunk ? source.chunk.solids !== source.solids || !source.chunk.mesh.parent : job.owner.damaged,
      )
    ) {
      this.discardStaged(job)
      this.carveJob = undefined
      return
    }
    if (!job.error && job.results && !job.prepared) {
      job.preparing ??= this.prepareCarve(job)
      const deadline = performance.now() + 2
      do {
        const step = job.preparing.next()
        if (step.done) {
          job.prepared = step.value
          break
        }
      } while (performance.now() < deadline)
      if (!job.prepared) return
    }
    if (!job.error && job.burns.some(burn => this.burns.includes(burn) && burn.elapsed < burn.duration - 1e-8)) return
    this.carveJob = undefined
    const completed = new Set(job.burns)
    if (job.error) {
      this.clearCarving()
      this.discardStaged(job)
      console.error('Laser carving worker failed:', job.error)
      // Retry from the live building. A synchronous fallback can stall the entire frame.
      for (const burn of job.burns) burn.workerFailures = (burn.workerFailures ?? 0) + 1
      this.burns = this.burns.filter(burn => !completed.has(burn) || burn.workerFailures! < 3)
      return
    }
    this.burns = this.burns.filter(burn => !completed.has(burn))
    this.stagedColliders = job.staged
    job.sources.forEach((source, i) => {
      const replacement = job.prepared![i]
      if (!replacement) return
      const { solids, connections, prepared } = replacement
      const chunk = source.chunk ?? this.activate(job.owner, source.solids)!
      chunk.connections = connections
      for (const sample of source.input.shots) {
        if (sample.tool === 'heat' && sample.surfaceNormal) {
          chunk.heatMarks ??= []
          chunk.heatMarks.push({ point: sample.point, normal: sample.surfaceNormal })
        }
      }
      const shot = source.input.shots.reduce((a, b) => ((a.speed ?? 0) > (b.speed ?? 0) ? a : b))
      const contact = shot.point.clone()
      const direction = shot.direction.clone()
      if (chunk.body) {
        const rotation = new THREE.Quaternion().copy(chunk.body.rotation())
        contact.applyQuaternion(rotation).add(chunk.body.translation())
        direction.applyQuaternion(rotation)
      }
      this.rebuild(
        chunk,
        solids,
        direction,
        contact,
        prepared,
        shot.tool === 'pressure' || shot.tool === 'impact' ? shot.speed : undefined,
      )
      for (const [group, cells] of prepared.groups.entries()) {
        this.carveSnapshots.set(prepared.localSolids[group] ?? cells, { job: job.id, source: i, group })
      }
      for (const body of prepared.bodies) if (body) job.stagedBodies.delete(body)
    })
    this.stagedColliders = undefined
    this.discardStaged(job)
    this.burns = this.burns.filter(burn => this.resolveBurn(burn))
    if (!job.prepared!.some(Boolean)) return
    // The dust pool is finite; sample large batches instead of repeatedly overwriting it.
    for (let i = 0; i < job.burns.length; i += Math.max(1, Math.ceil(job.burns.length / 8))) {
      const burn = job.burns[i]
      const speed = burn.tool === 'flight' ? 45 : burn.speed || 8
      this.chips.burst(burn.worldPoint, burn.worldNormal, speed, burn.tool === 'heat')
      this.dust(burn.worldPoint, burn.worldNormal, speed)
    }
  }

  /** Hydrate worker results within a small per-frame CPU budget before the fuse expires. */
  private *prepareCarve(job: CarveJob): Generator<void, (PreparedSource | null)[]> {
    const prepared: (PreparedSource | null)[] = []
    for (let sourceIndex = 0; sourceIndex < job.sources.length; sourceIndex++) {
      const result = job.results![sourceIndex],
        source = job.sources[sourceIndex]
      if (
        source.chunk &&
        result.solids.length === source.solids.length &&
        result.solids.every((cell, index) => cell === index)
      ) {
        if (result.groupInfo[0]?.preserve && result.groups[0].every((cell, index) => cell === index)) {
          this.carveSnapshots.set(source.solids, { job: job.id, source: sourceIndex, group: 0 })
        }
        prepared.push(null)
        continue
      }
      const solids: LaserSolid[] = []
      for (let i = 0; i < result.solids.length; i++) {
        const cell = result.solids[i]
        solids.push(typeof cell === 'number' ? source.solids[cell] : reviveSolid(cell))
        if (i % 32 === 0) yield
      }
      const groups = result.groups.map(group => group.map(index => solids[index]))
      const connections = new Map(solids.map(cell => [cell, new Set<LaserSolid>()]))
      for (let edge = 0; edge < result.edges.length; edge += 2) {
        const a = solids[result.edges[edge]],
          b = solids[result.edges[edge + 1]]
        connections.get(a)!.add(b)
        connections.get(b)!.add(a)
        if (edge % 256 === 0) yield
      }
      const localSolids: (LaserSolid[] | null)[] = []
      const bodies: (RAPIER.RigidBody | undefined)[] = []
      const groupConnections: SolidConnections[] = []
      for (let groupIndex = 0; groupIndex < groups.length; groupIndex++) {
        const local = result.localSolids[groupIndex]
        const cells = local ? ([] as LaserSolid[]) : groups[groupIndex]
        const count = local?.length ?? cells.length
        for (let i = 0; i < count; i++) {
          if (local) cells.push(reviveSolid(local[i]))
          const physics = result.physics[groupIndex][i]
          if (physics) this.physicsMeshes.set(cells[i], physics)
          if (i % 32 === 0) yield
        }
        const info = result.groupInfo[groupIndex]
        if (groups.length === 1 && !local) groupConnections.push(connections)
        else {
          const graph = new Map(cells.map(cell => [cell, new Set<LaserSolid>()]))
          for (let edge = 0; edge < info.edges.length; edge += 2) {
            const a = cells[info.edges[edge]],
              b = cells[info.edges[edge + 1]]
            graph.get(a)!.add(b)
            graph.get(b)!.add(a)
            if (edge % 256 === 0) yield
          }
          groupConnections.push(graph)
        }
        // Keep the old scenery active while both static and detached shapes are prepared disabled.
        const body =
          !info.grounded && !info.preserve
            ? this.world!.createRigidBody(
                (source.chunk?.settled ? RAPIER.RigidBodyDesc.fixed() : RAPIER.RigidBodyDesc.dynamic())
                  .setEnabled(false)
                  .setLinearDamping(0.12)
                  .setAngularDamping(0.18)
                  .setCcdEnabled(true),
              )
            : undefined
        bodies.push(body)
        if (body) job.stagedBodies.add(body)
        const parent = body ?? (info.preserve ? source.chunk?.body : undefined)
        const wanted = collisionCells(cells, job.owner.kind, !!parent)
        for (const [i, cell] of wanted.entries()) {
          if (source.chunk?.cells.has(cell)) continue
          const collider = this.createCellCollider(cell, job.owner.kind, parent, false)
          if (collider) job.staged.set(cell, collider)
          if (i % 16 === 0) yield
        }
        localSolids.push(local ? cells : null)
      }
      prepared.push({
        solids,
        connections,
        prepared: {
          groups,
          geometry: result.geometry,
          localSolids,
          groupInfo: result.groupInfo,
          bodies,
          connections: groupConnections,
        },
      })
    }
    return prepared
  }

  private discardStaged(job: CarveJob) {
    for (const collider of job.staged.values()) this.world!.removeCollider(collider, true)
    job.staged.clear()
    for (const body of job.stagedBodies) this.world!.removeRigidBody(body)
    job.stagedBodies.clear()
  }

  private clearCarving() {
    this.carveWorker?.terminate()
    this.carveWorker = undefined
    this.workerSnapshot = undefined
    this.carveJob = undefined
    this.stagedColliders = undefined
  }

  private releaseCarveSnapshot(solids: LaserSolid[]) {
    const snapshot = this.carveSnapshots.get(solids)
    if (!snapshot || snapshot.job !== this.workerSnapshot) return
    const request: CarveRequest = { release: snapshot.job }
    this.carveWorker?.postMessage(request)
    this.workerSnapshot = undefined
  }

  private attachBurn(burn: Burn, target: Destructible | Chunk) {
    burn.dirty = true
    burn.target = target
    burn.point.copy(burn.worldPoint)
    burn.direction.copy(burn.worldDirection)
    burn.normal.copy(burn.worldNormal)
    if (burn.tool !== 'flight' && 'owner' in target && target.body) {
      const inverse = new THREE.Quaternion().copy(target.body.rotation()).invert()
      burn.point.sub(target.body.translation()).applyQuaternion(inverse)
      burn.direction.applyQuaternion(inverse)
      burn.normal.applyQuaternion(inverse)
    }
  }

  private burnWorldPose(burn: Burn) {
    burn.worldPoint.copy(burn.point)
    burn.worldDirection.copy(burn.direction)
    burn.worldNormal.copy(burn.normal)
    if (burn.tool !== 'flight' && 'owner' in burn.target && burn.target.body) {
      const rotation = new THREE.Quaternion().copy(burn.target.body.rotation())
      burn.worldPoint.applyQuaternion(rotation).add(burn.target.body.translation())
      burn.worldDirection.applyQuaternion(rotation)
      burn.worldNormal.applyQuaternion(rotation)
    }
  }

  private resolveBurn(burn: Burn) {
    if (burn.owner.tower) return !this.collapses.get(burn.owner)?.falling
    if ('owner' in burn.target ? burn.target.mesh.parent : !burn.owner.damaged) return true
    if (burn.tool === 'flight') {
      const next = this.chunks.find(chunk => chunk.owner === burn.owner && chunk.colliders.length)
      if (next) {
        this.attachBurn(burn, next)
        return true
      }
      return false
    }
    // A previous melt may remove the center while the rim still touches the wall.
    let overlap: Chunk | undefined
    for (const chunk of this.chunks) {
      if (chunk.owner !== burn.owner) continue
      const point = burn.worldPoint.clone()
      if (chunk.body)
        point.sub(chunk.body.translation()).applyQuaternion(new THREE.Quaternion().copy(chunk.body.rotation()).invert())
      if (
        chunk.solids.some(
          cell =>
            cell.bounds.distanceToPoint(point) <= 0.03 &&
            cell.planes.every(plane => plane.distanceToPoint(point) <= 0.03),
        )
      ) {
        this.attachBurn(burn, chunk)
        return true
      }
      if (
        !overlap &&
        burn.tool === 'heat' &&
        chunk.heatMarks?.some(mark => point.distanceToSquared(mark.point) <= BUILDING_LASER_RADIUS ** 2) &&
        chunk.solids.some(
          cell =>
            cell.bounds.distanceToPoint(point) <= BUILDING_LASER_RADIUS &&
            cell.planes.every(plane => plane.distanceToPoint(point) <= BUILDING_LASER_RADIUS),
        )
      )
        overlap = chunk
    }
    if (overlap) this.attachBurn(burn, overlap)
    return !!overlap
  }

  private drawBurn(index: number, burn: Burn) {
    if (burn.drawIndex === index && !burn.dirty && !('owner' in burn.target && burn.target.body)) return
    this.burnMarks.updateMark(index, burn.worldPoint, burn.worldNormal, this.burnTime - burn.elapsed)
    burn.drawIndex = index
    burn.dirty = false
  }

  create(kind: Destructible['kind']): Destructible {
    const owner: Destructible = { kind, parts: [], colliders: [], damaged: false }
    this.objects.push(owner)
    return owner
  }

  register(owner: Destructible, collider: RAPIER.Collider) {
    if (owner.kind === 'tree') this.spread.addTree(owner)
    owner.colliders.push(collider)
    this.targets.set(collider.handle, owner)
  }

  blow(origin: THREE.Vector3, direction: THREE.Vector3, range: number, speed: number) {
    if (!this.world || direction.lengthSq() < 1e-8 || range <= 0 || speed <= 0) return
    const axis = direction.clone().normalize()
    this.fire.blow(origin, axis, range, this.spread.extinguish)
    const hits = pressureWave(
      this.world,
      origin,
      axis,
      range,
      speed,
      c => movingSurfaces.get(c) ?? this.targets.get(c.handle),
    )
    let structures = 0,
      loose = 0
    for (const hit of hits) {
      const moving = movingSurfaces.get(hit.collider)
      if (moving) {
        if (++structures <= 3) moving.hit(hit.point, 1.1 + Math.min(1, hit.speed / 80) * 2.4, hit.speed)
        continue
      }
      const target = this.targets.get(hit.collider.handle)
      if (!target) continue
      if ('owner' in target && target.body) {
        if (++loose <= 16) this.launchChunk(target, hit.point, axis, hit.speed)
        continue
      }
      if (++structures > 3) continue
      if ('kind' in target && target.kind !== 'building') {
        this.shatter(target, hit.point, axis, hit.speed, 2)
      } else {
        const strength = Math.min(1, hit.speed / 80)
        this.punch(target, hit.point, axis, hit.normal, 'pressure', hit.speed, 1.1 + strength * 2.4, 0.8 + strength * 2)
      }
    }
  }

  private launchChunk(chunk: Chunk, point: THREE.Vector3, direction: THREE.Vector3, speed: number) {
    const body = chunk.body
    if (!body || speed < 1) return
    if (chunk.settled) {
      body.setBodyType(RAPIER.RigidBodyType.Dynamic, true)
      chunk.settled = false
    }
    chunk.debrisAge = 0
    const center = new THREE.Vector3().copy(body.worldCom())
    const offset = point.clone().sub(center).clampLength(0, 0.35)
    const velocity = new THREE.Vector3().copy(body.linvel())
    const kick = Math.max(0, speed - velocity.dot(direction))
    const impulse = direction.clone().multiplyScalar(kick)
    impulse.y += kick * 0.12
    // Light facade pieces accelerate faster than a whole detached floor.
    const mass = body.mass()
    impulse.multiplyScalar(mass / (1 + mass / 3200))
    body.applyImpulseAtPoint(impulse, center.add(offset), true)
    body.setAngvel(velocity.copy(body.angvel()).clampLength(0, 12), true)
  }

  ownerOf(collider: RAPIER.Collider) {
    const target = this.targets.get(collider.handle)
    return target && ('owner' in target ? target.owner : target)
  }

  /** Keep active CSG hot; only idle grounded replacements are eligible for archiving. */
  private touch(owner: Destructible) {
    for (const chunk of this.chunks) if (chunk.owner === owner) chunk.idleAge = 0
  }

  private deferUntilHot(owner: Destructible, action: () => void, target?: Chunk) {
    const cold = (target ? [target] : this.chunks).filter(
      chunk => chunk.owner === owner && (chunk.archiveKey || chunk.hydrating),
    )
    if (!cold.length) return false
    const generation = this.generation,
      world = this.world
    void Promise.all(cold.map(chunk => this.hydrateChunk(chunk))).then(ready => {
      if (ready.every(Boolean) && generation === this.generation && world === this.world) action()
    })
    return true
  }

  private hydrateChunk(chunk: Chunk) {
    if (!chunk.archiveKey) return chunk.hydrating ?? Promise.resolve(true)
    if (chunk.hydrating) return chunk.hydrating
    const key = chunk.archiveKey,
      archive = this.archive,
      generation = this.generation
    const task = archive
      .load(key)
      .then(data => {
        if (!data || generation !== this.generation || !this.chunks.includes(chunk)) return false
        this.restoreChunk(chunk, data)
        chunk.archiveKey = undefined
        chunk.idleAge = 0
        void archive.remove(key)
        return true
      })
      .finally(() => {
        if (chunk.hydrating === task) chunk.hydrating = undefined
      })
    chunk.hydrating = task
    return task
  }

  private restoreChunk(chunk: Chunk, data: ArchivedChunk) {
    chunk.solids = data.solids.map(reviveSolid)
    chunk.connections = new Map(chunk.solids.map(cell => [cell, new Set<LaserSolid>()]))
    for (let edge = 0; edge < data.edges.length; edge += 2) {
      const a = chunk.solids[data.edges[edge]],
        b = chunk.solids[data.edges[edge + 1]]
      if (!a || !b) continue
      chunk.connections.get(a)!.add(b)
      chunk.connections.get(b)!.add(a)
    }
    chunk.cells.clear()
    for (let pair = 0; pair < data.colliderCells.length; pair += 2) {
      const cell = chunk.solids[data.colliderCells[pair]],
        collider = chunk.colliders[data.colliderCells[pair + 1]]
      if (cell && collider?.isValid()) chunk.cells.set(cell, collider)
    }
  }

  private async archiveChunk(chunk: Chunk) {
    if (chunk.archiving || chunk.archiveKey || chunk.body || !chunk.solids.length) return
    chunk.archiving = true
    const solids = chunk.solids,
      generation = this.generation,
      archive = this.archive
    const key = archive.key(this.archiveIndex++)
    const colliderIndices = new Map<LaserSolid, number>()
    for (const [cell, collider] of chunk.cells) {
      const index = chunk.colliders.indexOf(collider)
      if (index >= 0) colliderIndices.set(cell, index)
    }
    const stored = await archive.store(key, solids, chunk.connections, colliderIndices)
    chunk.archiving = false
    const stillIdle =
      (chunk.idleAge ?? 0) >= COLD_STORAGE_DELAY &&
      !this.burns.some(burn => burn.owner === chunk.owner) &&
      !this.carveJob?.sources.some(source => source.chunk === chunk)
    if (
      !stored ||
      generation !== this.generation ||
      !this.chunks.includes(chunk) ||
      chunk.solids !== solids ||
      !stillIdle
    ) {
      if (stored) void archive.remove(key)
      if (!stored) chunk.idleAge = 0
      return
    }
    chunk.archiveKey = key
    this.releaseCarveSnapshot(solids)
    chunk.solids = []
    chunk.connections.clear()
    chunk.cells.clear()
  }

  /** Call after freeing the previous world; old WASM handles must never be reused. */
  reset(world: RAPIER.World, ground?: RAPIER.Collider) {
    this.ground = ground
    this.generation++
    this.clearCollapses()
    this.archive.dispose()
    this.archive = new DestructionArchive()
    this.archiveIndex = 0
    this.endFlightPath()
    this.fire.reset()
    this.spread.reset()
    this.chips.clear()
    this.clearCarving()
    for (const chunk of this.chunks) {
      chunk.mesh.removeFromParent()
      chunk.mesh.geometry.dispose()
    }
    this.chunks.length = 0
    this.targets.clear()
    this.previous.clear()
    this.burns.length = 0
    this.burnTime = 0
    this.burnMarks.material.uniforms.burnTime.value = 0
    this.burnMarks.count = 0
    this.world = world
    const dirty = new Set<THREE.InstancedMesh>()
    for (const [part, color] of this.originalTreeColors) {
      part.color = color
      if (part.mesh && part.index !== undefined) {
        part.mesh.setColorAt(part.index, color)
        if (part.mesh.instanceColor) part.mesh.instanceColor.needsUpdate = true
      }
    }
    this.originalTreeColors.clear()
    for (const owner of this.objects) {
      if (owner.damaged)
        for (const part of owner.parts)
          if (part.mesh && part.index !== undefined) {
            part.mesh.setMatrixAt(part.index, part.matrix)
            dirty.add(part.mesh)
          }
      owner.damaged = false
      owner.colliders = []
      owner.velocity = undefined
    }
    dirty.forEach(mesh => {
      mesh.instanceMatrix.needsUpdate = true
    })
  }

  endStroke(eye?: number) {
    if (eye === undefined) this.previous.clear()
    else this.previous.delete(eye)
  }

  private activate(owner: Destructible, preparedSolids?: LaserSolid[]) {
    if (!this.world) return
    owner.damaged = true
    const solids = preparedSolids ?? this.sourceSolids(owner)
    const zero = new THREE.Matrix4().makeScale(0, 0, 0)
    for (const part of owner.parts)
      if (part.mesh && part.index !== undefined) {
        part.mesh.setMatrixAt(part.index, zero)
        part.mesh.instanceMatrix.needsUpdate = true
      }
    for (const collider of owner.colliders) {
      this.targets.delete(collider.handle)
      this.world.removeCollider(collider, true)
    }
    owner.colliders = []
    owner.stop?.()
    // The first carve performs the connectivity pass and creates the replacement colliders.
    const chunk: Chunk = {
      owner,
      solids,
      mesh: new THREE.Mesh(),
      colliders: [],
      cells: new Map(),
      connections: new Map(),
    }
    this.chunks.push(chunk)
    return chunk
  }

  cut(collider: RAPIER.Collider, point: THREE.Vector3, direction: THREE.Vector3, eye = 0) {
    return this.cutMany([{ collider, point, direction, eye }])
  }

  /** Resolve all hits before replacing colliders; rebuild each affected chunk once. */
  cutMany(hits: readonly LaserHit[], interpolate = true) {
    if (!this.world) return false
    const resolved = hits.map(hit => {
      const target = this.targets.get(hit.collider.handle)
      return { ...hit, target, owner: target ? ('owner' in target ? target.owner : target) : undefined }
    })
    const coldOwners = [
      ...new Set(
        resolved.flatMap(hit =>
          hit.owner && this.chunks.some(chunk => chunk.owner === hit.owner && (chunk.archiveKey || chunk.hydrating))
            ? [hit.owner]
            : [],
        ),
      ),
    ]
    if (coldOwners.length) {
      const generation = this.generation,
        world = this.world
      const replay = hits.map(hit => ({ ...hit, point: hit.point.clone(), direction: hit.direction.clone() }))
      coldOwners.forEach(owner => this.touch(owner))
      void Promise.all(
        coldOwners.flatMap(owner =>
          this.chunks
            .filter(chunk => chunk.owner === owner && (chunk.archiveKey || chunk.hydrating))
            .map(chunk => this.hydrateChunk(chunk)),
        ),
      ).then(ready => {
        if (ready.every(Boolean) && generation === this.generation && world === this.world)
          this.cutMany(replay, interpolate)
      })
      return false
    }
    for (const hit of resolved) if (hit.owner) this.touch(hit.owner)
    let towerChanged = false
    const pending = new Map<Chunk, { solids: LaserSolid[]; direction: THREE.Vector3; contact: THREE.Vector3 }>()
    for (const { owner, target, point, direction, eye, radius, depth, surfaceNormal } of resolved) {
      if (!owner) {
        this.previous.delete(eye)
        continue
      }
      if (owner.tower) {
        towerChanged =
          this.hitTower(owner, point, direction, radius ?? BUILDING_LASER_RADIUS, depth ?? BUILDING_LASER_DEPTH, 0) ||
          towerChanged
        continue
      }
      if (!owner.damaged) this.activate(owner)
      const previous = interpolate ? this.previous.get(eye) : undefined
      // Fill small gaps while aiming quickly; unrelated targets never share a stroke.
      const distance = previous?.owner === owner ? previous.point.distanceTo(point) : 0
      const samples = distance < 3 ? Math.max(1, Math.ceil(distance / 0.24)) : 1
      let changed = false
      for (const chunk of this.chunks) {
        if (chunk.owner !== owner || (surfaceNormal && target && 'owner' in target && target !== chunk)) continue
        const inverse = chunk.body ? new THREE.Quaternion().copy(chunk.body.rotation()).invert() : null
        const position = chunk.body?.translation()
        const axis = direction.clone()
        const normal = surfaceNormal?.clone()
        if (inverse) axis.applyQuaternion(inverse)
        if (inverse) normal?.applyQuaternion(inverse)
        let solids = pending.get(chunk)?.solids ?? chunk.solids
        for (let sample = 1; sample <= samples; sample++) {
          const contact = samples > 1 ? previous!.point.clone().lerp(point, sample / samples) : point
          const origin = contact.clone()
          if (inverse && position) origin.sub(position).applyQuaternion(inverse)
          const remaining = fractureMaterial(solids, [
            { point: origin, direction: axis, radius, depth, surfaceNormal: normal },
          ]).solids
          if (
            chunk.mesh.parent &&
            remaining.length === solids.length &&
            remaining.every((cell, i) => cell === solids[i])
          )
            continue
          solids = remaining
          pending.set(chunk, { solids, direction, contact })
          changed = true
        }
      }
      if (interpolate) this.previous.set(eye, { owner, point: point.clone() })
      if (changed) this.dust(point, direction.clone().negate(), 4)
    }
    for (const [chunk, { solids, direction, contact }] of pending) this.rebuild(chunk, solids, direction, contact)
    if (pending.size) this.burns = this.burns.filter(burn => this.resolveBurn(burn))
    return towerChanged || pending.size > 0
  }

  private rebuild(
    chunk: Chunk,
    solids: LaserSolid[],
    direction: THREE.Vector3,
    contact: THREE.Vector3,
    prepared?: PreparedCarve,
    blastSpeed?: number,
  ) {
    for (const burn of this.burns) if (burn.target === chunk) this.burnWorldPose(burn)
    const world = this.world!
    const rotation = chunk.body ? new THREE.Quaternion().copy(chunk.body.rotation()) : new THREE.Quaternion()
    const position = chunk.body ? new THREE.Vector3().copy(chunk.body.translation()) : new THREE.Vector3()
    const velocity = chunk.body
      ? new THREE.Vector3().copy(chunk.body.linvel())
      : (chunk.owner.velocity?.clone() ?? new THREE.Vector3())
    const angular = chunk.body ? new THREE.Vector3().copy(chunk.body.angvel()) : new THREE.Vector3()
    let groups = prepared?.groups
    if (!groups) {
      const point = contact.clone().sub(position).applyQuaternion(rotation.clone().invert())
      const result = groupMaterial(
        {
          solids,
          connections: chunk.connections,
          kind: chunk.owner.kind,
          supportLength: chunk.owner.supportLength,
          moving: !!chunk.body,
          visible: !!chunk.mesh.parent,
          shots: [],
          fragmentLimit: MAX_BUILDING_FRAGMENTS - this.chunks.filter(piece => piece.owner === chunk.owner).length + 1,
        },
        [point],
      )
      groups = result.groups
      chunk.connections = result.connections
    }
    // A connected fragment keeps its coordinate frame, body and unchanged shapes.
    if (groups.length === 1 && chunk.mesh.parent) {
      const cells = groups[0]
      const grounded =
        prepared?.groupInfo[0].grounded ??
        (!chunk.body && chunk.owner.kind !== 'car' && cells.some(cell => cell.structural && cell.bounds.min.y <= 0.08))
      if (grounded || chunk.body) {
        const geometry = prepared ? carveGeometry(prepared.geometry[0]) : solidGeometry(cells, new THREE.Vector3())
        chunk.mesh.geometry.dispose()
        chunk.mesh.geometry = geometry
        chunk.solids = cells
        this.updateColliders(chunk)
        this.pushChunk(chunk, direction, contact)
        return
      }
    }

    // A wall that sheds a plug still owns its unchanged static colliders.
    // Transfer them to the new grounded mesh instead of allocating them again.
    const retained = new Map<LaserSolid, RAPIER.Collider>()
    if (chunk.body) {
      for (const collider of chunk.colliders) this.targets.delete(collider.handle)
      world.removeRigidBody(chunk.body)
    } else {
      const base = groups.find(
        (cells, i) =>
          prepared?.groupInfo[i].grounded ??
          (chunk.owner.kind !== 'car' && cells.some(cell => cell.structural && cell.bounds.min.y <= 0.08)),
      )
      const keep = new Set(base && collisionCells(base, chunk.owner.kind, false))
      for (const [cell, collider] of chunk.cells) {
        this.targets.delete(collider.handle)
        if (keep.has(cell)) retained.set(cell, collider)
        else world.removeCollider(collider, true)
      }
    }
    chunk.mesh.removeFromParent()
    chunk.mesh.geometry.dispose()
    this.chunks.splice(this.chunks.indexOf(chunk), 1)

    for (const [groupIndex, cells] of groups.entries()) {
      const grounded =
        prepared?.groupInfo[groupIndex].grounded ??
        (!chunk.body && chunk.owner.kind !== 'car' && cells.some(cell => cell.structural && cell.bounds.min.y <= 0.08))
      const center = new THREE.Vector3()
      if (prepared) center.fromArray(prepared.groupInfo[groupIndex].center)
      else if (!grounded) {
        const volume = cells.reduce((sum, cell) => sum + cell.volume, 0)
        cells.forEach(cell => center.addScaledVector(cell.bounds.getCenter(new THREE.Vector3()), cell.volume / volume))
      }
      const mesh = new THREE.Mesh(
        prepared
          ? carveGeometry(prepared.geometry[groupIndex])
          : solidGeometry(cells, grounded ? new THREE.Vector3() : center),
        this.material,
      )
      mesh.name = `Laser-cut ${chunk.owner.kind}`
      mesh.castShadow = mesh.receiveShadow = true
      const next: Chunk = {
        owner: chunk.owner,
        solids: cells,
        mesh,
        settled: chunk.settled,
        debrisAge: chunk.debrisAge,
        colliders: [],
        cells: new Map(),
        connections: new Map(),
      }
      if (!grounded) {
        const worldCenter = center.clone().applyQuaternion(rotation).add(position)
        const body =
          prepared?.bodies[groupIndex] ??
          world.createRigidBody(
            (chunk.settled ? RAPIER.RigidBodyDesc.fixed() : RAPIER.RigidBodyDesc.dynamic())
              .setTranslation(worldCenter.x, worldCenter.y, worldCenter.z)
              .setRotation(rotation)
              .setLinearDamping(0.12)
              .setAngularDamping(0.18)
              .setCcdEnabled(true),
          )
        body.setTranslation(worldCenter, true)
        body.setRotation(rotation, true)
        // A worker snapshot may predate settling. Cuts in settled rubble stay static.
        if (chunk.settled) body.setBodyType(RAPIER.RigidBodyType.Fixed, false)
        else {
          if (chunk.owner.kind === 'building') body.setGravityScale(BUILDING_GRAVITY_SCALE, true)
          // Preserve the velocity field of a previously moving fragment.
          const arm = center.clone().applyQuaternion(rotation)
          body.setLinvel(velocity.clone().add(new THREE.Vector3().crossVectors(angular, arm)), true)
          body.setAngvel(angular, true)
        }
        next.body = body
        next.debrisAge ??= 0
        // Store the new cells in the body's local frame for subsequent cuts.
        next.solids =
          prepared?.localSolids[groupIndex] ?? cells.map(cell => translatedSolid(cell, center.clone().negate()))
        mesh.position.copy(worldCenter)
        mesh.quaternion.copy(rotation)
      }
      // Keep cut centers in the same local frame as the surviving wall.
      if (chunk.heatMarks) {
        const bounds = cells.reduce((box, cell) => box.union(cell.bounds), new THREE.Box3())
        next.heatMarks = chunk.heatMarks
          .filter(mark => bounds.distanceToPoint(mark.point) <= heatBridgeReach(BUILDING_LASER_RADIUS))
          .map(mark => ({ point: new THREE.Vector3().copy(mark.point).sub(center), normal: mark.normal }))
      }
      // Translation preserves contact; transfer the graph into the new local frame.
      if (prepared) next.connections = prepared.connections[groupIndex]
      else if (grounded && groups.length === 1) next.connections = chunk.connections
      else {
        const localCells = new Map(cells.map((cell, i) => [cell, next.solids[i]]))
        for (const cell of cells)
          next.connections.set(
            localCells.get(cell)!,
            new Set([...chunk.connections.get(cell)!].map(neighbor => localCells.get(neighbor)!)),
          )
      }
      if (grounded) {
        for (const cell of cells) {
          const collider = retained.get(cell)
          if (collider) {
            next.cells.set(cell, collider)
            this.targets.set(collider.handle, next)
          }
        }
      }
      this.updateColliders(next)
      next.body?.setEnabled(true)
      if (blastSpeed) this.launchChunk(next, contact, direction, blastSpeed)
      else this.pushChunk(next, direction, contact)
      this.root.add(mesh)
      this.chunks.push(next)
    }
  }

  private pushChunk(chunk: Chunk, direction: THREE.Vector3, contact: THREE.Vector3) {
    if (!chunk.body || chunk.settled) return
    // Pressure at the cut gives a severed tree or slab a physical tipping moment.
    chunk.body.applyImpulseAtPoint(
      direction.clone().multiplyScalar(chunk.body.mass() * (chunk.owner.kind === 'tree' ? 0.65 : 0.35)),
      contact,
      true,
    )
  }

  private updateColliders(chunk: Chunk) {
    const world = this.world!
    const wanted = new Set(collisionCells(chunk.solids, chunk.owner.kind, !!chunk.body))
    for (const [cell, collider] of chunk.cells)
      if (!wanted.has(cell)) {
        this.targets.delete(collider.handle)
        world.removeCollider(collider, true)
        chunk.cells.delete(cell)
      }
    for (const cell of wanted) {
      if (chunk.cells.has(cell)) continue
      let collider = this.stagedColliders?.get(cell)
      if (collider) {
        this.stagedColliders!.delete(cell)
        collider.setEnabled(true)
      } else {
        collider = this.createCellCollider(cell, chunk.owner.kind, chunk.body)
        if (!collider) continue
      }
      chunk.cells.set(cell, collider)
      this.targets.set(collider.handle, chunk)
    }
    chunk.colliders = [...chunk.cells.values()]
  }

  private createCellCollider(
    cell: LaserSolid,
    kind: Destructible['kind'],
    body?: RAPIER.RigidBody,
    enabled = true,
  ): RAPIER.Collider | undefined {
    if (isBox(cell)) {
      const half = cell.bounds.getSize(new THREE.Vector3()).multiplyScalar(0.5)
      const center = cell.bounds.getCenter(new THREE.Vector3())
      return this.world!.createCollider(
        RAPIER.ColliderDesc.cuboid(half.x, half.y, half.z)
          .setTranslation(center.x, center.y, center.z)
          .setEnabled(enabled)
          .setFriction(0.75)
          .setRestitution(0.05)
          .setDensity(kind === 'tree' ? 45 : kind === 'car' ? 110 : 180),
        body,
      )
    }
    const mesh = this.physicsMeshes.get(cell)
    let shape = mesh && new PreparedConvexShape(mesh.vertices, mesh.indices)
    if (!shape?.prepare()) {
      // Collapsed edges can invalidate the worker mesh at physics precision.
      // Rebuild its hull, or keep the sliver visual-only if it has no volume.
      this.physicsMeshes.delete(cell)
      const vertices = new Float32Array(cell.vertices.length * 3)
      cell.vertices.forEach((point, index) => {
        vertices[index * 3] = point.x
        vertices[index * 3 + 1] = point.y
        vertices[index * 3 + 2] = point.z
      })
      shape = new PreparedConvexShape(vertices, undefined)
      if (!shape.prepare()) return
    }
    const desc = new RAPIER.ColliderDesc(shape)
      .setEnabled(enabled)
      .setFriction(0.75)
      .setRestitution(0.05)
      .setDensity(kind === 'tree' ? 45 : kind === 'car' ? 110 : 180)
    try {
      return this.world!.createCollider(desc, body)
    } finally {
      // createCollider frees the raw shape after consuming it.
      shape.releaseUnused()
    }
  }

  /** Current visible replacement meshes; original city instances are handled separately. */
  buildingMeshes(target: THREE.Mesh[]) {
    target.length = 0
    for (const chunk of this.chunks) if (chunk.owner.kind === 'building' && chunk.mesh.parent) target.push(chunk.mesh)
  }

  sync() {
    for (const chunk of this.chunks)
      if (chunk.body && !chunk.settled) {
        chunk.mesh.position.copy(chunk.body.translation())
        chunk.mesh.quaternion.copy(chunk.body.rotation())
        if (!chunk.owner.towerDebris && chunk.body.isSleeping()) {
          // Keep the local frame and exact colliders for character contact and lasers,
          // while resting rubble stays outside the dynamic solver until hit by wind.
          chunk.body.setBodyType(RAPIER.RigidBodyType.Fixed, false)
          chunk.settled = true
        }
      }
  }

  /** All detached debris expires even after settling or being cut again. */
  updateDebris(dt: number, character?: THREE.Vector3) {
    if (!this.world) return
    for (const collapse of this.collapses.values()) collapse.step(dt)
    const expired = new Set<Chunk>()
    for (const chunk of this.chunks) {
      if (!chunk.body) {
        // Grounded replacement geometry must remain visible and collidable forever,
        // but its heavy CSG topology is only needed for a future cut.
        if (!chunk.archiveKey && !chunk.hydrating) {
          chunk.idleAge = (chunk.idleAge ?? 0) + Math.max(0, dt)
          if (chunk.idleAge >= COLD_STORAGE_DELAY) void this.archiveChunk(chunk)
        }
        continue
      }
      chunk.debrisAge = (chunk.debrisAge ?? 0) + Math.max(0, dt)
      let distant = false
      if (character) {
        chunk.mesh.updateWorldMatrix(true, false)
        if (!chunk.mesh.geometry.boundingBox) chunk.mesh.geometry.computeBoundingBox()
        this.debrisBounds.copy(chunk.mesh.geometry.boundingBox!).applyMatrix4(chunk.mesh.matrixWorld)
        distant = this.debrisBounds.distanceToPoint(character) > DEBRIS_DISTANCE
      }
      const lifetime = chunk.owner.kind === 'building' ? BUILDING_DEBRIS_LIFETIME : DEBRIS_LIFETIME
      if (chunk.debrisAge >= lifetime || distant) expired.add(chunk)
    }
    const debris = this.chunks.length > MAX_DEBRIS ? this.chunks.filter(chunk => chunk.body && !expired.has(chunk)) : []
    if (debris.length > MAX_DEBRIS) {
      debris.sort((a, b) => Number(!!b.settled) - Number(!!a.settled) || b.debrisAge! - a.debrisAge!)
      for (let i = 0; i < debris.length - MAX_DEBRIS; i++) expired.add(debris[i])
    }
    if (expired.size) this.removeDebris(expired)
  }

  private removeDebris(expired: Set<Chunk>) {
    if (!this.world) return
    // Cancel snapshots that still reference bodies about to be removed.
    const job = this.carveJob
    if (job?.sources.some(source => source.chunk && expired.has(source.chunk))) {
      this.discardStaged(job)
      this.clearCarving()
    }
    this.burns = this.burns.filter(burn => !('owner' in burn.target && expired.has(burn.target)))
    let mark = 0
    for (const burn of this.burns) if (burn.duration > 0) this.drawBurn(mark++, burn)
    this.burnMarks.count = mark
    for (const chunk of expired) {
      this.releaseCarveSnapshot(chunk.solids)
      if (chunk.archiveKey) void this.archive.remove(chunk.archiveKey)
      for (const collider of chunk.colliders) this.targets.delete(collider.handle)
      this.world.removeRigidBody(chunk.body!)
      chunk.mesh.removeFromParent()
      chunk.mesh.geometry.dispose()
    }
    this.chunks = this.chunks.filter(chunk => !expired.has(chunk))
  }

  groundHeightAt(position: THREE.Vector3, height: number) {
    if (!this.world || position.y <= height || (!this.chunks.length && !this.collapses.size)) return height
    this.world.intersectionsWithRay(
      new RAPIER.Ray(position, { x: 0, y: -1, z: 0 }),
      position.y - height,
      false,
      hit => {
        if (
          hit.normal.y > 0.65 &&
          (this.targets.has(hit.collider.handle) ||
            hit.collider.parent()?.userData === 'tower-rubble' ||
            hit.collider.parent()?.userData === 'rubble-pile')
        )
          height = Math.max(height, position.y - hit.timeOfImpact)
        return true
      },
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
    )
    return height
  }

  dispose() {
    this.generation++
    this.clearCollapses()
    this.archive.dispose()
    this.panel.dispose()
    this.fire.dispose()
    this.spread.dispose()
    this.chips.dispose()
    this.originalTreeColors.clear()
    this.endFlightPath()
    this.clearCarving()
    this.burns.length = 0
    this.burnMarks.dispose()
    this.chunks.forEach(chunk => {
      chunk.mesh.removeFromParent()
      chunk.mesh.geometry.dispose()
    })
    this.chunks.length = 0
    this.targets.clear()
    this.material.dispose()
    this.world = null
  }
}
