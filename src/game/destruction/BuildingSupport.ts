import * as THREE from 'three'
import { clipSolid, connectedGroups, type LaserSolid, type SolidConnections } from './LaserGeometry.ts'

// Metres of material a square metre of intact attachment can carry. This is a
// gameplay strength, shared by tension and compression, rather than a FEM model.
const SUPPORT_LENGTH = 18
const FRACTURE_GAP = 0.04
const EPS = 1e-6
type Contact = { area: number; plane: THREE.Plane }
const contacts = new WeakMap<LaserSolid, WeakMap<LaserSolid, Contact>>()

/** Clip actual face polygons; bounding boxes overestimate diagonal laser slivers. */
function contactBetween(a: LaserSolid, b: LaserSolid): Contact {
  let cache = contacts.get(a)
  const cached = cache?.get(b)
  if (cached) return cached
  let area = 0,
    plane = a.planes[0],
    separation = -Infinity
  for (let faceIndex = 0; faceIndex < a.faces.length; faceIndex++) {
    const boundary = a.planes[faceIndex]
    const distances = b.vertices.map(p => boundary.distanceToPoint(p))
    const nearest = Math.min(...distances)
    // Point/edge contacts have zero area. Still fracture at their interface,
    // rather than using an unrelated face that could consume the whole slab.
    if (area === 0 && nearest > separation) {
      separation = nearest
      plane = boundary
    }
    // Only an interface facing the other cell can transmit load between cells.
    if (Math.max(...distances) < -0.025) continue
    let polygon = a.faces[faceIndex].points
    for (const limit of b.planes) {
      const clipped: THREE.Vector3[] = []
      for (let i = 0; i < polygon.length; i++) {
        const p = polygon[i],
          q = polygon[(i + 1) % polygon.length]
        const dp = limit.distanceToPoint(p) - 1e-5,
          dq = limit.distanceToPoint(q) - 1e-5
        if (dp <= 0) clipped.push(p)
        if ((dp < 0 && dq > 0) || (dp > 0 && dq < 0)) clipped.push(p.clone().lerp(q, dp / (dp - dq)))
      }
      polygon = clipped
      if (polygon.length < 3) break
    }
    const cross = new THREE.Vector3(),
      sum = new THREE.Vector3()
    for (let i = 1; i + 1 < polygon.length; i++) {
      sum.add(cross.crossVectors(polygon[i].clone().sub(polygon[0]), polygon[i + 1].clone().sub(polygon[0])))
    }
    const faceArea = sum.length() / 2
    if (faceArea > area) {
      area = faceArea
      plane = boundary
    }
  }
  const contact = { area, plane }
  if (!cache) {
    cache = new WeakMap()
    contacts.set(a, cache)
  }
  cache.set(b, contact)
  return contact
}

type Edge = { to: number; reverse: number; capacity: number }

/** Route weight through all alternative attachments before declaring a neck weak. */
export function breakWeakBuildingConnections(
  solids: LaserSolid[],
  connections: SolidConnections,
  supportLength = SUPPORT_LENGTH,
): LaserSolid[] {
  if (!solids.some(cell => cell.bounds.min.y <= 0.08)) return solids
  connectedGroups(solids, connections)
  const count = solids.length,
    source = count,
    sink = count + 1
  const graph: Edge[][] = Array.from({ length: count + 2 }, () => [])
  const indices = new Map(solids.map((cell, i) => [cell, i]))
  const total = solids.reduce((sum, cell) => sum + cell.volume, 0)
  const add = (from: number, to: number, capacity: number) => {
    graph[from].push({ to, reverse: graph[to].length, capacity })
    graph[to].push({ to: from, reverse: graph[from].length - 1, capacity: 0 })
  }
  const joints: { a: number; b: number; contact: Contact }[] = []
  solids.forEach((cell, a) => {
    if (cell.bounds.min.y <= 0.08) add(source, a, total + 1)
    else add(a, sink, cell.volume)
    for (const other of connections.get(cell)!) {
      const b = indices.get(other)!
      if (a >= b) continue
      const contact = contactBetween(cell, other)
      joints.push({ a, b, contact })
      add(a, b, contact.area * supportLength)
      add(b, a, contact.area * supportLength)
    }
  })
  const levels = new Int32Array(graph.length),
    cursors = new Int32Array(graph.length)
  const visit = () => {
    levels.fill(-1)
    levels[source] = 0
    const queue = [source]
    for (let i = 0; i < queue.length; i++)
      for (const edge of graph[queue[i]]) {
        if (edge.capacity <= EPS || levels[edge.to] !== -1) continue
        levels[edge.to] = levels[queue[i]] + 1
        queue.push(edge.to)
      }
    return levels[sink] !== -1
  }
  const send = (from: number, amount: number): number => {
    if (from === sink) return amount
    for (; cursors[from] < graph[from].length; cursors[from]++) {
      const edge = graph[from][cursors[from]]
      if (edge.capacity <= EPS || levels[edge.to] !== levels[from] + 1) continue
      const sent = send(edge.to, Math.min(amount, edge.capacity))
      if (sent <= EPS) continue
      edge.capacity -= sent
      graph[edge.to][edge.reverse].capacity += sent
      return sent
    }
    return 0
  }
  while (visit()) {
    cursors.fill(0)
    while (send(source, total + 1) > EPS) {
      /* exhaust this level graph */
    }
  }
  // The final residual search marks the side still supported by the ground.
  const replacements = new Map<LaserSolid, LaserSolid | null>()
  for (const { a, b, contact } of joints) {
    if (levels[a] >= 0 === levels[b] >= 0) continue
    const left = replacements.has(solids[a]) ? replacements.get(solids[a])! : solids[a]
    const right = replacements.has(solids[b]) ? replacements.get(solids[b])! : solids[b]
    // Remove the attachment itself so the released slab cannot hang on an old
    // collider. Both new faces are charred, just like the original laser cut.
    const plane = contact.plane.clone()
    plane.constant += FRACTURE_GAP
    if (left) replacements.set(solids[a], clipSolid(left, plane))
    plane.copy(contact.plane).negate()
    plane.constant += FRACTURE_GAP
    if (right) replacements.set(solids[b], clipSolid(right, plane))
  }
  return solids.flatMap(cell => {
    const next = replacements.has(cell) ? replacements.get(cell)! : cell
    return next ? [next] : []
  })
}
