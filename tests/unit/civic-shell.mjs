import assert from 'node:assert/strict'
import * as THREE from 'three'
import { CIVIC_SUPPORT_LENGTH, civicShell } from '../../src/game/world/CivicShell.ts'
import { laserSolid } from '../../src/game/destruction/LaserGeometry.ts'
import { groupMaterial } from '../../src/game/destruction/LaserCarving.ts'
import { MAX_BUILDING_FRAGMENTS } from '../../src/game/destruction/BuildingFragments.ts'
import { CITY_SCALE } from '../../src/game/world/cityLayout.ts'

const shell = civicShell()
const color = new THREE.Color('#387c7d')
const point = (x, y, z) => new THREE.Vector3(x + 6, y, z - 63).multiplyScalar(CITY_SCALE)
function layer(parts, y, r, h) {
  const pose = new THREE.Matrix4().makeScale(r * CITY_SCALE, h * CITY_SCALE, r * CITY_SCALE).setPosition(point(0, y, 0))
  return parts.map(part => laserSolid(part.geometry, pose.clone().multiply(part.matrix), color))
}
const dome = layer(shell.dome, 15.05, 5.55, 6.8)
const rim = layer(shell.rim, 14.9, 5.65, 0.45)
const drum = layer(shell.drum, 12.2, 5.1, 5.3)
const base = laserSolid(
  new THREE.BoxGeometry(32 * CITY_SCALE, 9.6 * CITY_SCALE, 19 * CITY_SCALE),
  new THREE.Matrix4().setPosition(point(0, 4.8, 0)),
  color,
)
const input = {
  kind: 'building',
  supportLength: CIVIC_SUPPORT_LENGTH,
  visible: true,
  moving: false,
  solids: [base, ...drum, ...rim, ...dome],
  shots: [],
}
const intact = groupMaterial(input)
assert.equal(intact.groups.length, 1)
const hit = { point: point(0, 16, 5.55), direction: new THREE.Vector3(0, 0, -1), tool: 'flight', radius: 2.4, depth: 6 }
const damaged = groupMaterial({ ...input, shots: [hit] })
assert.equal(damaged.groups.length, 1, 'a local hole released the entire shell')
const volume = cells => cells.reduce((sum, cell) => sum + cell.volume, 0)
assert(volume(damaged.solids) < volume(input.solids), 'impact missed the surface')
assert(
  dome.every(cell => cell.planes.some(plane => plane.distanceToPoint(point(0, 17, 0)) > 0)),
  'solid material fills the dome interior',
)
const released = groupMaterial({ ...input, solids: [...rim, ...dome] }, [point(0, 10, 0)])
assert(released.groups.length >= 8 && released.groups.length <= MAX_BUILDING_FRAGMENTS)
assert(volume(released.solids) > 0.95 * volume([...rim, ...dome]), 'fracture discarded too much material')
