import * as THREE from 'three'
import { clipSolid, connectedGroups, type LaserSolid, type SolidConnections } from './LaserGeometry.ts'

export const MAX_BUILDING_FRAGMENTS = 80
const NEAR_SIZE = 3
const DISTANCE_SCALE = 0.6
const FRACTURE_GAP = 0.025

type Fragment = { cells: LaserSolid[]; axis: 'x' | 'y' | 'z'; midpoint: number; priority: number }

function describe(cells: LaserSolid[], impacts: readonly THREE.Vector3[], nearSize: number): Fragment {
  const box = new THREE.Box3()
  for (const cell of cells) box.union(cell.bounds)
  const { x, y, z } = box.getSize(new THREE.Vector3())
  const axis = x >= y && x >= z ? 'x' : y >= z ? 'y' : 'z'
  const span = box.max[axis] - box.min[axis]
  let distance = 0
  if (impacts.length) {
    distance = Infinity
    for (const point of impacts) distance = Math.min(distance, box.distanceToPoint(point))
  }
  return {
    cells,
    axis,
    midpoint: (box.min[axis] + box.max[axis]) / 2,
    priority: span / (nearSize + distance * DISTANCE_SCALE),
  }
}

function split({ cells, axis, midpoint }: Fragment) {
  const left: LaserSolid[] = [],
    right: LaserSolid[] = []
  const normal = new THREE.Vector3()
  normal[axis] = 1
  const lower = new THREE.Plane(normal, -midpoint + FRACTURE_GAP / 2)
  const upper = new THREE.Plane(normal.clone().negate(), midpoint + FRACTURE_GAP / 2)
  for (const cell of cells) {
    if (cell.bounds.max[axis] <= midpoint) left.push(cell)
    else if (cell.bounds.min[axis] >= midpoint) right.push(cell)
    else {
      const a = clipSolid(cell, lower),
        b = clipSolid(cell, upper)
      // Thin trim should survive a split even if all of it lies inside the gap.
      if (a) left.push(a)
      if (b) right.push(b)
      if (!a && !b) (cell.bounds.min[axis] + cell.bounds.max[axis] < 2 * midpoint ? left : right).push(cell)
    }
  }
  return left.length && right.length ? [left, right] : undefined
}

/** Spend the fragment budget where the material is close to an impact. */
export function splitBuildingDebris(
  groups: LaserSolid[][],
  impacts: readonly THREE.Vector3[],
  limit: number,
  nearSize = NEAR_SIZE,
) {
  if (groups.length === 0) return groups
  const fragments = (groups.length > limit ? [groups.flat()] : groups).map(cells => describe(cells, impacts, nearSize))
  while (fragments.length < limit) {
    let next = -1,
      priority = 1
    for (const [index, fragment] of fragments.entries()) {
      if (fragment.priority <= priority) continue
      next = index
      priority = fragment.priority
    }
    if (next < 0) break
    const parts = split(fragments[next])
    if (parts) fragments.splice(next, 1, ...parts.map(cells => describe(cells, impacts, nearSize)))
    else fragments[next].priority = 0
  }
  return fragments.map(fragment => fragment.cells)
}

export function buildingFragments(
  groups: LaserSolid[][],
  impacts: readonly THREE.Vector3[],
  limit: number,
  moving: boolean,
) {
  if (groups.length < 2 && (moving || !groups.length || groups[0].some(cell => cell.bounds.min.y <= 0.08)))
    return groups
  if (moving) {
    // Recutting a moving piece keeps its actual connected components.
    if (groups.length <= limit) return groups
    // Keep an already moving body intact once its remaining budget is spent.
    return [groups.flat()]
  }
  const grounded: LaserSolid[] = []
  const falling: LaserSolid[][] = []
  for (const cells of groups) {
    if (cells.some(cell => cell.bounds.min.y <= 0.08)) grounded.push(...cells)
    else falling.push(cells)
  }
  if (!grounded.length) return splitBuildingDebris(falling, impacts, limit)
  // At the cap a later cut may change the mesh without spawning another body.
  if (limit === 1) return [[...grounded, ...falling.flat()]]
  return [grounded, ...splitBuildingDebris(falling, impacts, limit - 1)]
}

/** Each replacement body owns only its internal connections. */
export function fragmentConnections(groups: LaserSolid[][], previous: SolidConnections) {
  const connections: SolidConnections = new Map()
  for (const group of groups) {
    const cells = new Set(group)
    const graph: SolidConnections = new Map()
    for (const cell of cells) {
      const neighbors = previous.get(cell)
      if (neighbors) graph.set(cell, new Set([...neighbors].filter(other => cells.has(other))))
    }
    connectedGroups(group, graph)
    for (const [cell, neighbors] of graph) connections.set(cell, neighbors)
  }
  return connections
}
