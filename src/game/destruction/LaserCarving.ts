import * as THREE from 'three'
import { connectedGroups, laserPlanes, solidGeometry, subtractLaser, translatedSolid, type LaserSolid, type SolidConnections } from './LaserGeometry.ts'
import { breakWeakBuildingConnections } from './BuildingSupport.ts'
import { buildingFragments, fragmentConnections, MAX_BUILDING_FRAGMENTS, splitBuildingDebris } from './BuildingFragments.ts'

export type CarveShot = {
  point: THREE.Vector3; direction: THREE.Vector3; radius?: number; depth?: number; surfaceNormal?: THREE.Vector3
}
export type CarveInput = {
  solids: LaserSolid[]; shots: CarveShot[]
  kind: 'building' | 'tree' | 'car'; moving: boolean; visible: boolean
  parts?: { positions: Float32Array; matrix: number[]; color: number[] }[]
  connections?: SolidConnections
  fragmentLimit?: number
  shatterAt?: THREE.Vector3
}
export type CarveSnapshot = { job: number; source: number; group: number }
export type CarveRequest = { id: number; sources: (CarveInput | (Omit<CarveInput, 'solids' | 'connections'> & { snapshot: CarveSnapshot }))[] }
  | { release: number }
export type CarveReply = { id: number; results: CarveOutput[] } | { id: number; error: string }
export type ConvexMeshData = { vertices: Float32Array; indices: Uint32Array }
const MAX_RUBBLE_COLLIDERS = 8
export type CarveOutput = {
  solids: (number | LaserSolid)[]; groups: number[][]; edges: Uint32Array
  geometry: { position: Float32Array; color: Float32Array; normal: Float32Array; index: Uint16Array | Uint32Array
    sphere: { center: number[]; radius: number }; bounds: { min: number[]; max: number[] } }[]
  localSolids: (LaserSolid[] | null)[]
  physics: (ConvexMeshData | null)[][]
  groupInfo: { center: number[]; grounded: boolean; preserve: boolean; edges: Uint32Array }[]
}

export function collisionCells(solids: LaserSolid[], kind: CarveInput['kind'], moving: boolean) {
  const largest = solids.reduce((a, b) => a.volume > b.volume ? a : b)
  const cells = solids.filter(cell => cell.volume >= .003 || cell === largest)
  if (kind === 'building' && moving && cells.length > MAX_RUBBLE_COLLIDERS) {
    cells.sort((a, b) => b.volume - a.volume)
    cells.length = MAX_RUBBLE_COLLIDERS
  }
  return cells
}

/** Structured cloning preserves shared vertices but not Three.js prototypes. */
export function reviveSolid(cell: LaserSolid) {
  const vectors = new Set(cell.vertices)
  for (const face of cell.faces) {
    Object.setPrototypeOf(face.color, THREE.Color.prototype)
    for (const point of face.points) vectors.add(point)
  }
  for (const plane of cell.planes) {
    Object.setPrototypeOf(plane, THREE.Plane.prototype)
    vectors.add(plane.normal)
  }
  vectors.add(cell.bounds.min); vectors.add(cell.bounds.max)
  for (const vector of vectors) Object.setPrototypeOf(vector, THREE.Vector3.prototype)
  Object.setPrototypeOf(cell.bounds, THREE.Box3.prototype)
  return cell
}

export function shotCutter({ point, direction, radius, depth, surfaceNormal }: CarveShot) {
  const planes = laserPlanes(point, direction, radius ?? .22)
  if (depth !== undefined) {
    const axis = direction.clone().normalize()
    // Bound the travel distance as well as the surface layer so a glancing
    // hit cannot sweep an extended trench along the facade.
    planes.push(new THREE.Plane(axis, -axis.dot(point) - depth))
    if (surfaceNormal && axis.dot(surfaceNormal) > -.9999) {
      const inward = surfaceNormal.clone().negate()
      planes.push(new THREE.Plane(inward, -inward.dot(point) - depth))
    }
  }
  return (cell: LaserSolid) => {
    // A laser burns only the struck face and coplanar pieces of the same
    // surface. A nearby wall behind it must keep its own intact collision.
    if (surfaceNormal && !cell.planes.some(plane =>
      plane.normal.dot(surfaceNormal) > .9 && Math.abs(plane.distanceToPoint(point)) <= .07)) return [cell]
    return subtractLaser(cell, planes)
  }
}

export function carve(input: CarveInput): CarveOutput {
  const originals = new Map(input.parts ? [] : input.solids.map((cell, i) => [cell, i]))
  let solids = input.solids
  for (const shot of input.shots) solids = solids.flatMap(shotCutter(shot))
  let connections = input.connections ?? new Map<LaserSolid, Set<LaserSolid>>()
  if (input.kind === 'building' && !input.moving && !input.shatterAt) solids = breakWeakBuildingConnections(solids, connections)
  const components = input.shatterAt ? [solids] : connectedGroups(solids, connections)
  const limit = input.fragmentLimit ?? MAX_BUILDING_FRAGMENTS
  const groups = input.shatterAt ? splitBuildingDebris(components, [input.shatterAt], limit)
    : input.kind === 'building' ? buildingFragments(components, input.shots.map(shot => shot.point), limit, input.moving)
      : components
  if (groups !== components) {
    solids = groups.flat()
    connections = fragmentConnections(groups, connections)
  }
  const indices = new Map(solids.map((cell, i) => [cell, i]))
  const edges: number[] = []
  for (const [cell, neighbors] of connections) for (const other of neighbors) {
    const a = indices.get(cell)!, b = indices.get(other)!
    if (a < b) edges.push(a, b)
  }
  const localSolids: (LaserSolid[] | null)[] = []
  const groupInfo: CarveOutput['groupInfo'] = []
  const geometry = groups.map(cells => {
    const grounded = !input.shatterAt && !input.moving && input.kind !== 'car' && cells.some(cell => cell.bounds.min.y <= .08)
    const preserve = groups.length === 1 && input.visible && (grounded || input.moving)
    const center = new THREE.Vector3()
    if (!grounded && !preserve) {
      const volume = cells.reduce((sum, cell) => sum + cell.volume, 0)
      for (const cell of cells) center.addScaledVector(cell.bounds.getCenter(new THREE.Vector3()), cell.volume / volume)
    }
    const localIndices = new Map(cells.map((cell, i) => [cell, i]))
    const localEdges: number[] = []
    for (const cell of cells) for (const other of connections.get(cell)!) {
      const a = localIndices.get(cell)!, b = localIndices.get(other)!
      if (a < b) localEdges.push(a, b)
    }
    groupInfo.push({ center: center.toArray(), grounded, preserve, edges: new Uint32Array(localEdges) })
    localSolids.push(!grounded && !preserve ? cells.map(cell => translatedSolid(cell, center.clone().negate())) : null)
    const mesh = solidGeometry(cells, center)
    mesh.computeBoundingBox()
    const buffers = {
      position: mesh.getAttribute('position').array as Float32Array,
      color: mesh.getAttribute('color').array as Float32Array,
      normal: mesh.getAttribute('normal').array as Float32Array,
      index: mesh.index!.array as Uint16Array | Uint32Array,
      bounds: { min: mesh.boundingBox!.min.toArray(), max: mesh.boundingBox!.max.toArray() },
      sphere: { center: mesh.boundingSphere!.center.toArray(), radius: mesh.boundingSphere!.radius },
    }
    mesh.dispose()
    return buffers
  })
  const physics = groups.map((cells, i) => {
    const local = localSolids[i] ?? cells
    const collidable = new Set(collisionCells(local, input.kind, !groupInfo[i].grounded))
    return local.map(cell => collidable.has(cell) ? convexMeshData(cell) : null)
  })
  return {
    solids: solids.map(cell => originals.get(cell) ?? cell),
    groups: groups.map(cells => cells.map(cell => indices.get(cell)!)),
    edges: new Uint32Array(edges), geometry, localSolids, physics, groupInfo,
  }
}

function convexMeshData(cell: LaserSolid): ConvexMeshData {
  const key = (p: THREE.Vector3) => `${Math.round(p.x / 1e-6)},${Math.round(p.y / 1e-6)},${Math.round(p.z / 1e-6)}`
  const indicesByPoint = new Map(cell.vertices.map((p, i) => [key(p), i]))
  const vertices = new Float32Array(cell.vertices.length * 3), indices: number[] = []
  cell.vertices.forEach((p, i) => { vertices[i * 3] = p.x; vertices[i * 3 + 1] = p.y; vertices[i * 3 + 2] = p.z })
  for (const face of cell.faces) for (let i = 1; i < face.points.length - 1; i++) {
    indices.push(indicesByPoint.get(key(face.points[0]))!, indicesByPoint.get(key(face.points[i]))!, indicesByPoint.get(key(face.points[i + 1]))!)
  }
  return { vertices, indices: new Uint32Array(indices) }
}

export function carveGeometry(buffers: CarveOutput['geometry'][number]) {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(buffers.position, 3))
  geometry.setAttribute('color', new THREE.BufferAttribute(buffers.color, 3))
  geometry.setAttribute('normal', new THREE.BufferAttribute(buffers.normal, 3))
  geometry.setIndex(new THREE.BufferAttribute(buffers.index, 1))
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3().fromArray(buffers.sphere.center), buffers.sphere.radius)
  geometry.boundingBox = new THREE.Box3(new THREE.Vector3().fromArray(buffers.bounds.min), new THREE.Vector3().fromArray(buffers.bounds.max))
  return geometry
}
