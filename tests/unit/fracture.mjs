// Run with node --experimental-strip-types tests/unit/fracture.mjs
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { FLIGHT_RADIUS, impactRadius, fractureMaterial, propPieces } from '../../src/game/destruction/Fracture.ts'
import { collisionCells, groupMaterial } from '../../src/game/destruction/LaserCarving.ts'
import { laserSolid } from '../../src/game/destruction/LaserGeometry.ts'
import { ImpactTime } from '../../src/game/ImpactTime.ts'

const clock = new ImpactTime()
for (const rate of [30, 60, 120]) {
  clock.reset()
  assert(!clock.hit(19))
  assert(clock.hit(80))
  let elapsed = 0,
    last = 0
  for (let i = 0; i < rate; i++) {
    const scale = clock.advance(1 / rate)
    assert(scale >= last && scale <= 1)
    elapsed += scale / rate
    last = scale
    assert(!clock.hit(80), 'sustained contact restarted slow motion')
  }
  assert.equal(last, 1)
  assert(elapsed > 0.55 && elapsed < 0.61)
  clock.advance(0.3)
  assert(clock.hit(22))
}

const box = (w, h, z, structural = true) => {
  const shape = new THREE.BoxGeometry(w, h, 0.4)
  const cell = laserSolid(shape, new THREE.Matrix4().makeTranslation(0, 4, z), new THREE.Color('gray'), structural)
  shape.dispose()
  return cell
}
const face = box(18, 8, 0.2),
  rear = box(18, 8, 0.8),
  glass = box(2, 2, -0.2, false)
const point = new THREE.Vector3(0, 4, 0),
  direction = new THREE.Vector3(0, 0, 1)
assert.equal(impactRadius(0), 0.53)
assert.equal(impactRadius(19), 0.53 + (19 / 55) ** 2 * 0.93)
for (const speed of [20, 35, 55, 90]) {
  const radius = impactRadius(speed)
  assert.equal(radius, 2 * (0.53 + Math.min(1, (speed / 55) ** 2) * 0.93))
  const { ejected } = fractureMaterial([face], [{ point, direction, radius, depth: 1, tool: 'impact', speed }])
  const area = ejected[0].volume / 0.4
  assert(area >= Math.PI * radius ** 2 && area < 1.03 * Math.PI * radius ** 2)
  assert(Math.abs(ejected[0].bounds.max.x - radius) < 1e-5)
}
// A wall and the floor beneath it can belong to the same solid.
for (const speed of [0, 55]) {
  const floor = structuredClone(new THREE.Plane(new THREE.Vector3(0, -1, 0), 3.9))
  const cut = fractureMaterial(
    [face],
    [{ point, direction, radius: impactRadius(speed), depth: 1, tool: 'impact', speed, floor }],
  )
  const intact = y =>
    cut.solids.some(cell => cell.planes.every(plane => plane.distanceToPoint(new THREE.Vector3(0, y, 0.2)) <= 1e-6))
  assert(intact(3.89) && !intact(3.91), 'recovery cut crossed the floor or spared the wall')
}
assert.equal(FLIGHT_RADIUS, 2.4)
const heat = { tool: 'heat', point, direction, radius: 0.4, depth: 0.62, surfaceNormal: direction.clone().negate() }
const samples = Array.from({ length: 32 }, (_, i) => ({ ...heat, point: point.clone().setX(i * 0.3 - 4.65) }))
const heated = fractureMaterial([face, rear], samples)
assert(heated.solids.includes(rear), 'sweep reached a second surface')
assert(heated.solids.length <= 9, 'straight sweep split each sample separately')
// Probe near the outer edge, where two circular holes alone leave material.
for (const distance of [0.55, 0.8, 1.1, 1.6, 1.61]) {
  const prior = { point, normal: heat.surfaceNormal }
  const first = fractureMaterial([face], [heat])
  const next = { ...heat, point: point.clone().setX(distance) }
  const cut = fractureMaterial(first.solids, [next], [prior])
  const probe = new THREE.Vector3(distance / 2, 4.39, 0.2)
  const solid = cut.solids.some(cell => cell.planes.every(plane => plane.distanceToPoint(probe) <= 1e-6))
  assert.equal(solid, distance > 4 * heat.radius, `bridge at distance ${distance}`)
}
// A diagonal sweep interrupted twice across a facade and its window trim.
const along = new THREE.Vector3(1, -0.25, 0).normalize()
const sweep = [-2, -1.5, -0.2, 0.3, 1.8, 2.3].map(offset => ({
  ...heat,
  point: point.clone().addScaledVector(along, offset),
}))
const facade = [face, box(12, 4, -0.2, false)]
const continuous = fractureMaterial(facade, sweep)
for (const offset of [-0.85, 1.05]) {
  for (const z of [-0.2, 0.2]) {
    const probe = point.clone().addScaledVector(along, offset).setZ(z)
    assert(
      !continuous.solids.some(cell => cell.planes.every(plane => plane.distanceToPoint(probe) <= 1e-6)),
      `uncut facade at ${offset}, z=${z}`,
    )
  }
}
const building = { kind: 'building', visible: true, moving: false, solids: [face, glass] }
const pressure = { tool: 'pressure', point, direction, radius: 2, depth: 1.4, speed: 80 }
const { groups, supportedCount } = groupMaterial({ ...building, shots: [pressure] })
assert.equal(supportedCount, 1, 'pressure detached the foundation')
assert(groups.length > 2 && groups.length <= 13, 'pressure did not liberate bounded debris')
assert.equal(collisionCells([face, glass], 'building', false).length, 1)
const volume = cells => cells.reduce((sum, cell) => sum + cell.volume, 0)
assert(volume(groups[0]) > face.volume * 0.75)
const parts = propPieces([face], point)
assert.equal(parts.length, 10)
assert(Math.abs(volume(parts.flat()) - face.volume) < 0.001)
console.log({ passed: true, sweepCells: heated.solids.length, fragments: groups.length - 1 })
