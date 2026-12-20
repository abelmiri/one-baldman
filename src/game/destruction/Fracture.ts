import * as THREE from 'three'
import { HARD_IMPACT } from '../ImpactTime.ts'
import { clipSolid, type LaserSolid } from './LaserGeometry.ts'

export type Damage = {
  point: THREE.Vector3
  direction: THREE.Vector3
  radius?: number
  depth?: number
  surfaceNormal?: THREE.Vector3
  floor?: THREE.Plane
  tool?: 'impact' | 'flight' | 'heat' | 'pressure'
  speed?: number
}

export type HeatMark = { point: THREE.Vector3; normal: THREE.Vector3 }

export const FLIGHT_RADIUS = 2.4
export function impactRadius(speed: number) {
  const radius = 0.53 + Math.min(1, (speed / 55) ** 2) * 0.93
  return speed >= HARD_IMPACT ? 2 * radius : radius
}

const fracture = new THREE.Color('#88776a')
const EPS = 1e-6

// The two radii account for one diameter. Allow another diameter of intact wall.
export function heatBridgeReach(radius: number) {
  return 4 * radius
}

/** Merge adjacent samples of a straight cut into one swept volume. */
function strokes(shots: Damage[], history: HeatMark[]) {
  const paths: { shot: Damage; end: THREE.Vector3; tangent?: THREE.Vector3 }[] = []
  const heat = new Map<Damage, (typeof paths)[number]>()
  for (const shot of shots) {
    if (shot.tool === 'heat' || shot.tool === 'impact') {
      const radius = shot.radius ?? 0.22
      const reach = shot.tool === 'heat' ? heatBridgeReach(radius) : 2 * radius
      const match = paths.find(path => {
        const first = path.shot
        if (first.tool !== shot.tool || first.radius !== shot.radius || first.depth !== shot.depth) return false
        if (first.floor?.constant !== shot.floor?.constant) return false
        const normal = first.surfaceNormal ?? first.direction
        if (normal.dot(shot.surfaceNormal ?? shot.direction) < 0.999) return false
        const step = shot.point.clone().sub(path.end)
        const travel = shot.point.clone().sub(first.point)
        if (step.lengthSq() > reach ** 2 + EPS || Math.abs(travel.dot(normal)) > 0.015) return false
        if (path.tangent && travel.cross(path.tangent).lengthSq() > 0.0025) return false
        if (path.tangent && path.tangent.dot(step.normalize()) < 0.997) return false
        if (step.lengthSq() > EPS) path.tangent ??= step.normalize()
        return true
      })
      if (match) {
        match.end = shot.point
        if (shot.tool === 'heat') heat.set(shot, match)
        continue
      }
    }
    const path = { shot, end: shot.point }
    paths.push(path)
    if (shot.tool === 'heat') heat.set(shot, path)
  }
  // Straight strokes already cover their own samples. Bridge other nearby
  // strokes and earlier melts only on the same exposed plane.
  for (const [shot, path] of heat) {
    const normal = shot.surfaceNormal ?? shot.direction
    const reach = heatBridgeReach(shot.radius ?? 0.22)
    const bridge = (point: THREE.Vector3Like, face: THREE.Vector3Like) => {
      const d2 = shot.point.distanceToSquared(point)
      if (d2 < EPS || d2 > reach ** 2 + EPS || normal.dot(face) < 0.999) return
      const tangent = new THREE.Vector3().subVectors(point, shot.point)
      if (Math.abs(tangent.dot(normal)) > 0.015) return
      paths.push({ shot, end: new THREE.Vector3().copy(point), tangent: tangent.normalize() })
    }
    for (const mark of history) bridge(mark.point, mark.normal)
    for (const [other, otherPath] of heat) {
      if (other === shot) break
      if (otherPath !== path) bridge(other.point, other.surfaceNormal ?? other.direction)
    }
  }
  return paths
}

/** A thermal kerf follows the exposed face. Physical punches eject material
 * along the load direction. Flight traverses exactly the swept segment. */
function volume({ shot, end, tangent }: ReturnType<typeof strokes>[number]) {
  const { point, direction, radius = 0.22, depth, surfaceNormal, tool } = shot
  const forward = surfaceNormal ? surfaceNormal.clone().negate() : direction.clone().normalize()
  const planes: THREE.Plane[] = []
  const bound = (normal: THREE.Vector3, distance: number) =>
    planes.push(new THREE.Plane(normal, -Math.max(normal.dot(point), normal.dot(end)) - distance))
  const up = Math.abs(forward.y) < 0.95 ? THREE.Object3D.DEFAULT_UP : new THREE.Vector3(1, 0, 0)
  const u = tangent
    ? tangent.clone().projectOnPlane(forward).normalize()
    : new THREE.Vector3().crossVectors(forward, up).normalize()
  const v = new THREE.Vector3().crossVectors(forward, u)
  // Deep material stays a single slab even when many points strike its face.
  if (depth !== undefined) bound(forward, depth)
  bound(forward.clone().negate(), tool === 'flight' ? radius : 0.08)
  if (tool === 'pressure' || (tool === 'impact' && (shot.speed ?? 0) < HARD_IMPACT)) {
    // Split parallel to the panel seams first. The resulting strips can use boxes.
    for (const axis of [v, u]) {
      bound(axis, radius)
      bound(axis.clone().negate(), radius)
    }
  } else {
    // Circumscribe the circle so the narrowest clearance is the requested radius.
    const sides = tool === 'heat' || !tool ? 8 : 12
    for (let i = 0; i < sides; i++) {
      const angle = (i * Math.PI * 2) / sides
      bound(u.clone().multiplyScalar(Math.cos(angle)).addScaledVector(v, Math.sin(angle)), radius)
    }
  }
  // Structured cloning strips the plane prototype on the way to the worker.
  if (shot.floor) planes.push(new THREE.Plane().copy(shot.floor))
  return planes
}

function outside(cell: LaserSolid, plane: THREE.Plane) {
  const { min, max } = cell.bounds,
    n = plane.normal
  return (
    n.x * (n.x < 0 ? max.x : min.x) +
      n.y * (n.y < 0 ? max.y : min.y) +
      n.z * (n.z < 0 ? max.z : min.z) +
      plane.constant >=
    -EPS
  )
}

function matchesSurface(cell: LaserSolid, point: THREE.Vector3, normal: THREE.Vector3, heat: boolean) {
  // At a roof ridge Rapier can return a normal between the two slopes.
  let nearbySlopes = 0
  for (const plane of cell.planes) {
    if (Math.abs(plane.distanceToPoint(point)) > 0.07) continue
    const alignment = plane.normal.dot(normal)
    if (alignment > 0.9) return true
    if (heat && alignment > 0.8 && ++nearbySlopes === 2) return true
  }
  return false
}

export function fractureMaterial(solids: LaserSolid[], shots: Damage[], history: HeatMark[] = []) {
  const ejected: LaserSolid[] = []
  for (const path of strokes(shots, history)) {
    const { surfaceNormal, point, tool, speed = 0 } = path.shot
    const planes = volume(path)
    const trimPlanes = planes.slice()
    if (path.shot.depth !== undefined) {
      // Sills protrude up to .85 m beyond the structural collider.
      trimPlanes[1] = trimPlanes[1].clone()
      trimPlanes[1].constant -= 0.85
    }
    const cap = tool === 'heat' ? undefined : fracture
    const remaining: LaserSolid[] = []
    for (const cell of solids) {
      const cutter = cell.structural ? planes : trimPlanes
      if (
        cutter.some(plane => outside(cell, plane)) ||
        (cell.structural && surfaceNormal && !matchesSurface(cell, point, surfaceNormal, tool === 'heat'))
      ) {
        remaining.push(cell)
        continue
      }
      const start = remaining.length
      let core: LaserSolid | null = cell
      for (const plane of cutter) {
        if (core.vertices.every(vertex => plane.distanceToPoint(vertex) <= EPS)) continue
        const piece = clipSolid(core, plane.clone().negate(), cap)
        if (piece) remaining.push(piece)
        core = clipSolid(core, plane, cap)
        if (!core) break
      }
      if (!core) {
        // A grazing cut can intersect the AABB but miss the actual polygon.
        remaining.length = start
        remaining.push(cell)
      } else if (
        (tool === 'pressure' || (tool === 'impact' && speed >= HARD_IMPACT)) &&
        core.structural &&
        core.volume > 0.01
      ) {
        ejected.push(core)
      }
    }
    solids = remaining
  }
  return { solids, ejected }
}

/** A cuboid can use Rapier's primitive path, with no triangulation or hull allocation. */
export function isBox(cell: LaserSolid) {
  if (cell.vertices.length !== 8 || cell.faces.length !== 6) return false
  const { min, max } = cell.bounds
  const volume = (max.x - min.x) * (max.y - min.y) * (max.z - min.z)
  return Math.abs(volume - cell.volume) < volume * 1e-6
}

/** Separate wheels, glass and branches along existing seams. Only split a
 * solid through its interior when there are fewer parts than available bodies. */
export function propPieces(source: LaserSolid[], point: THREE.Vector3, limit = 10) {
  const groups = source.map(cell => [cell])
  const center = new THREE.Vector3()
  const offset = new THREE.Vector3()
  groups.sort((a, b) => b[0].volume - a[0].volume)
  for (const extra of groups.splice(limit)) {
    extra[0].bounds.getCenter(center)
    let nearest = groups[0],
      distance = Infinity
    for (const group of groups) {
      const d = group[0].bounds.distanceToPoint(center)
      if (d < distance) {
        nearest = group
        distance = d
      }
    }
    nearest.push(...extra)
  }
  while (groups.length && groups.length < limit) {
    let best = -1,
      score = 0
    for (let i = 0; i < groups.length; i++) {
      const cell = groups[i][0]
      const priority = cell.volume / (1 + cell.bounds.distanceToPoint(point))
      if (priority > score) {
        score = priority
        best = i
      }
    }
    if (best < 0) break
    const cell = groups[best][0]
    const { x, y, z } = cell.bounds.getSize(offset)
    const normal =
      y > Math.max(x, z)
        ? new THREE.Vector3(0.13, 1, -0.08)
        : x > z
          ? new THREE.Vector3(1, -0.09, 0.11)
          : new THREE.Vector3(0.09, 0.12, 1)
    cell.bounds.getCenter(center).lerp(cell.bounds.clampPoint(point, offset), 0.15)
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal.normalize(), center)
    const a = clipSolid(cell, plane, fracture)
    const b = clipSolid(cell, plane.negate(), fracture)
    if (!a || !b) break
    groups.splice(best, 1, [a], [b])
  }
  return groups
}
