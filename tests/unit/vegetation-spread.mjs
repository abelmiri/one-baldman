import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { VegetationSpread } from '../../src/game/destruction/VegetationSpread.ts'
import { FireEffects } from '../../src/game/effects/FireEffects.ts'

const point = (x, z = 0) => new THREE.Vector3(x, 0.09, z)

function garden(t, blocked = () => false) {
  const root = new THREE.Group()
  const fire = new FireEffects(root)
  const burned = new Set()
  function light(tree) {
    if (burned.has(tree)) return
    burned.add(tree)
    spread.treeLit(tree)
  }
  const spread = new VegetationSpread(root, fire, light, blocked)
  const scorch = root.getObjectByName('scorched-grass')
  const lawn = (x1, x2) => spread.addLawn(new THREE.Box3(point(x1, -12), point(x2, 12)))
  function tree(x) {
    const owner = { parts: [{ matrix: new THREE.Matrix4().makeTranslation(x, 3, 0) }] }
    spread.addTree(owner)
    return owner
  }
  function advance(seconds) {
    for (let i = 0; i < seconds * 10; i++) {
      spread.update(0.1)
      fire.update(0.1)
    }
  }
  t.after(() => {
    spread.dispose()
    fire.dispose()
  })
  return { spread, scorch, fire, lawn, tree, light, burned, advance }
}

test('a grass fire spreads in stages, chars nearby trees and leaves spent grass', t => {
  const { spread, scorch, fire, lawn, tree, burned, advance } = garden(t)
  lawn(-12, 12)
  const near = tree(2),
    far = tree(7)
  spread.ignite(point(0))
  advance(1)
  assert.equal(scorch.count, 1)
  assert.equal(burned.size, 0)
  advance(1.2)
  assert(scorch.count > 1)
  assert(burned.has(near))
  assert(!burned.has(far))
  advance(2.2)
  assert(burned.has(far))
  advance(50)
  const marks = scorch.count
  spread.ignite(point(0))
  assert.equal(scorch.count, marks)
  assert(fire.fires.length <= 84)
  spread.reset()
  fire.reset()
  advance(5)
  assert.equal(scorch.count, 0)
  spread.ignite(point(0))
  assert.equal(scorch.count, 1)
})

test('tree fire reaches grass but cannot cross a water or paving strip', t => {
  const { scorch, spread, lawn, tree, light, burned, advance, fire } = garden(t, p => p.x >= 0.5 && p.x <= 1.5)
  lawn(-10, 10)
  const across = tree(2.5)
  light(tree(0))
  advance(1)
  assert.equal(scorch.count, 0)
  advance(8)
  assert(scorch.count > 0)
  assert(!burned.has(across))
  assert(fire.fires.every(f => f.point.x < 0.5))
  assert(!spread.ignite(point(1)))
  assert(!spread.ignite(point(15)))
})

test('isolated grass burns out without jumping gaps or reigniting', t => {
  const { spread, lawn, scorch, fire, advance } = garden(t)
  spread.addLawn(new THREE.Box3(point(-0.4, -0.4), point(0.4, 0.4)))
  lawn(1.6, 8)
  spread.ignite(point(0))
  advance(25)
  assert.equal(fire.fires.length, 0)
  assert.equal(scorch.count, 1)
  spread.ignite(point(0))
  assert.equal(fire.fires.length, 0)
})
