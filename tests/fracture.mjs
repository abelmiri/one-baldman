// Run with node --experimental-strip-types tests/fracture.mjs
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { FLIGHT_RADIUS, impactRadius, fractureMaterial, propPieces } from '../src/game/destruction/Fracture.ts'
import { collisionCells, groupMaterial } from '../src/game/destruction/LaserCarving.ts'
import { laserSolid } from '../src/game/destruction/LaserGeometry.ts'
import { ImpactTime } from '../src/game/ImpactTime.ts'

const clock = new ImpactTime()
for (const rate of [30, 60, 120]) {
  clock.reset()
  assert(!clock.hit(19))
  assert(clock.hit(80))
  let elapsed = 0, last = 0
  for (let i = 0; i < rate; i++) {
    const scale = clock.advance(1 / rate)
    assert(scale >= last && scale <= 1)
    elapsed += scale / rate
    last = scale
    assert(!clock.hit(80), 'sustained contact restarted slow motion')
  }
  assert.equal(last, 1)
  assert(elapsed > .55 && elapsed < .61)
  clock.advance(.3)
  assert(clock.hit(22))
}

const box = (w, h, z, structural = true) => {
  const shape = new THREE.BoxGeometry(w, h, .4)
  const cell = laserSolid(shape, new THREE.Matrix4().makeTranslation(0, 4, z), new THREE.Color('gray'), structural)
  shape.dispose()
  return cell
}
const face = box(18, 8, .2), rear = box(18, 8, .8), glass = box(2, 2, -.2, false)
const point = new THREE.Vector3(0, 4, 0), direction = new THREE.Vector3(0, 0, 1)
assert.equal(impactRadius(0), .53)
assert.equal(impactRadius(19), .53 + (19 / 55) ** 2 * .93)
for (const speed of [20, 35, 55, 90]) {
  const radius = impactRadius(speed)
  assert.equal(radius, 2 * (.53 + Math.min(1, (speed / 55) ** 2) * .93))
  const { ejected } = fractureMaterial([face], [{ point, direction, radius, depth: 1, tool: 'impact', speed }])
  const area = ejected[0].volume / .4
  assert(area >= Math.PI * radius ** 2 && area < 1.03 * Math.PI * radius ** 2)
  assert(Math.abs(ejected[0].bounds.max.x - radius) < 1e-5)
}
assert.equal(FLIGHT_RADIUS, 2.4)
const heat = { tool: 'heat', point, direction, radius: .4, depth: .62, surfaceNormal: direction.clone().negate() }
const samples = Array.from({ length: 32 }, (_, i) => ({ ...heat, point: point.clone().setX(i * .3 - 4.65) }))
const heated = fractureMaterial([face, rear], samples)
assert(heated.solids.includes(rear), 'sweep reached a second surface')
assert(heated.solids.length <= 9, 'straight sweep split each sample separately')
const building = { kind: 'building', visible: true, moving: false, solids: [face, glass] }
const pressure = { tool: 'pressure', point, direction, radius: 2, depth: 1.4, speed: 80 }
const { groups, supportedCount } = groupMaterial({ ...building, shots: [pressure] })
assert.equal(supportedCount, 1, 'pressure detached the foundation')
assert(groups.length > 2 && groups.length <= 13, 'pressure did not liberate bounded debris')
assert.equal(collisionCells([face, glass], 'building', false).length, 1)
const volume = cells => cells.reduce((sum, cell) => sum + cell.volume, 0)
assert(volume(groups[0]) > face.volume * .75)
const parts = propPieces([face], point)
assert.equal(parts.length, 10)
assert(Math.abs(volume(parts.flat()) - face.volume) < .001)
console.log({ passed: true, sweepCells: heated.solids.length, fragments: groups.length - 1 })
