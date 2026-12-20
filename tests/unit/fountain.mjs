import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FountainSpray, fountain } from '../../src/game/fluid/Fountain.ts'
import { CITY_SCALE } from '../../src/game/world/cityLayout.ts'

test('every overflow stream reaches the sampled water and stops on destruction', () => {
  const jets = new FountainSpray()
  const position = jets.geometry.getAttribute('position')
  const height = p => 1.12 + 0.1 * Math.sin(p.x)
  for (const time of [0, 0.013, 0.57, 123.6]) {
    jets.update(time, height)
    for (const hit of jets.hits) {
      assert.equal(hit.y, height(hit))
      const r = Math.hypot(hit.x / CITY_SCALE - fountain.x, hit.z / CITY_SCALE - fountain.z)
      assert.ok(r > fountain.lip && r < 1.5)
      let closest = Infinity
      for (let i = 0; i < position.count; i++) {
        const y = position.getY(i) - hit.y
        if (y < 0.001) continue
        closest = Math.min(closest, Math.hypot(position.getX(i) - hit.x, y, position.getZ(i) - hit.z))
      }
      assert.ok(closest < 0.1)
    }
  }
  jets.visible = false
  jets.update(124, height)
  assert.ok(jets.hits.every(hit => hit.w < 0))
})
