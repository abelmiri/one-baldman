import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { CrushPlane } from '../../src/game/destruction/CrushPlane.ts'
import { acquireStackGroup, releaseStackGroup } from '../../src/game/destruction/StackCollisionGroups.ts'

test('stack groups preserve external contacts, recycle bits and fall back safely', () => {
  const world = {}
  const contacts = (a, b) => !!((a >>> 16) & b) && !!((b >>> 16) & a)
  const stacks = Array.from({ length: 11 }, () => acquireStackGroup(world))
  for (const [i, group] of stacks.entries()) {
    if (i < 9) assert(!contacts(group, group))
    for (const other of stacks.slice(i + 1)) assert(contacts(group, other))
    for (const external of [0xffffffff, 0x0004000d, 0x0002000b]) assert(contacts(group, external))
  }
  releaseStackGroup(world, stacks[4])
  assert.equal(acquireStackGroup(world), stacks[4])
  assert.equal(acquireStackGroup({}), stacks[0])
})

test('the impact plane responds to speed, contact location and both axes of rotation', () => {
  const center = new THREE.Vector3()
  const tower = { center, width: 12, depth: 8, pitch: 4 }
  const up = new THREE.Vector3(0.08, 1, -0.1).normalize()
  const edge = new THREE.Vector3(6, 4, -4)
  const plane = new CrushPlane(tower, edge, up, 7)
  const slow = new CrushPlane(tower, edge, up, 3)
  const central = new CrushPlane(tower, center, up, 7)
  assert(plane.drop > slow.drop && central.drop > plane.drop)
  const box = new THREE.Box3(new THREE.Vector3(-6, 0, -4), new THREE.Vector3(6, 4, 4))
  const removed = []
  const parts = plane.clip(box, 4, removed)
  const volume = b => {
    const { x, y, z } = b.getSize(new THREE.Vector3())
    return x * y * z
  }
  assert(removed.length > 0)
  assert(Math.abs([...parts, ...removed].reduce((sum, b) => sum + volume(b), 0) - volume(box)) < 1e-6)
  assert(parts.length > 1 && parts.length <= 64)
  for (const part of parts) {
    const p = part.getCenter(new THREE.Vector3())
    p.y = part.max.y - 4 + plane.drop
    assert(Math.abs(up.dot(p)) < 1e-6)
    assert(box.containsBox(part))
  }
  assert.equal(plane.clip(box.clone().translate(new THREE.Vector3(0, -4, 0)), 4), undefined)
  assert.deepEqual(plane.clip(box.clone().translate(new THREE.Vector3(0, 4, 0)), 4), [])
})
