async page => {
  await page.reload()
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click()
  await page.locator('.game-loading').waitFor({ state: 'detached' })
  return page.evaluate(async () => {
    const T = await import('/node_modules/.vite/deps/three.js')
    const assert = (ok, message) => { if (!ok) throw Error(message) }
    const root = document.getElementById('root')
    const fiber = root[Object.keys(root).find(k => k.startsWith('__reactContainer'))].stateNode.current
    const find = f => !f ? null : f.type?.name === 'App' ? f : find(f.child) || find(f.sibling)
    let hook = find(fiber).memoizedState
    while (hook && !hook.memoizedState?.current?.ragdoll) hook = hook.next
    const lab = hook.memoizedState.current
    cancelAnimationFrame(lab.raf)
    const d = lab.city.destruction
    const buildings = d.objects.filter(o => o.tower)
    const byColor = (owner, color) => owner.parts.filter(p => p.color.getHexString() === color)
    const local = (owner, x, y, z) => new T.Vector3(x,y,z).applyQuaternion(owner.tower.rotation ?? new T.Quaternion()).add(owner.tower.center)
    const cutCorner = owner => {
      const { width, depth = width } = owner.tower
      const q = owner.tower.rotation ?? new T.Quaternion()
      for (const fraction of [0, .33, .66, .95]) {
        for (const side of [false, true]) {
          const p = local(owner, width / 2 * (side ? 1 : fraction), 2, depth / 2 * (side ? fraction : 1))
          const normal = new T.Vector3(+side, 0, +!side).applyQuaternion(q)
          if (owner.colliders.length) d.queueContact(owner.colliders[0], p, normal, 65)
        }
      }
      return d.collapses.get(owner)
    }
    const matrix = new T.Matrix4()
    for (const [color, count] of [['ffca42',48], ['51d8dc',17]]) {
      const owner = buildings.find(o => o.tower.floors >= 40 && byColor(o, color).length === count)
      assert(owner, 'Roof markings missing from destruction owner ' + color)
      const state = cutCorner(owner)
      assert(state.detached.length, 'Tower did not shear')
      state.step(1/60)
      for (const part of byColor(owner, color)) {
        part.mesh.getMatrixAt(part.index, matrix)
        assert(matrix.determinant() === 0, 'Static roof marking remained after detachment')
      }
    }
    const edge = buildings.find(o => o.tower.floors === 68 && !o.damaged)
      ?? buildings.find(o => o.tower.floors >= 40 && !o.damaged)
    const half = edge.tower.width / 2
    const sample = local(edge, half - .1, 32, half - .1)
    const contains = point => edge.colliders.some(c => c.containsPoint(point))
    assert(contains(sample), 'Missing corner')
    const start = local(edge, half + 1.35, 32, half + 1)
    const hero = lab.ragdoll, pelvis = hero.parts.get('pelvis')
    hero.airborne = true
    pelvis.body.setTranslation(start, true)
    pelvis.targetPosition.copy(start).add(new T.Vector3(0,0,-1.5))
    lab.flightContacts.length = 0
    hero.sweepForFlightDestruction(lab.world.timestep)
    assert(lab.flightContacts.some(hit => d.ownerOf(hit.collider) === edge), 'Flight missed the outer trim')
    for (const hit of lab.flightContacts) d.queueFlightPath(hit.collider, hit.from, hit.to, hit.normal)
    assert(!contains(sample) && contains(sample.clone().setY(40)), 'Grazing flight damaged wrong area')
    const small = buildings.filter(o => o.tower.depth)
    const rotated = small.find(o => Math.abs(o.tower.rotation.y) > .1 && Math.abs(o.tower.rotation.y) < .5)
    const front = local(rotated, 2, 2, rotated.tower.depth / 2 - .1)
    const normal = new T.Vector3(0,0,1).applyQuaternion(rotated.tower.rotation)
    d.queueContact(rotated.colliders[0], front, normal, 45)
    assert(!rotated.colliders.some(c => c.containsPoint(front)), 'Rotated wall remained solid')
    assert(rotated.colliders.some(c => c.containsPoint(local(rotated, -5, 2, rotated.tower.depth / 2 - .1))),
      'Rotated wall lost its far end')
    for (const owner of [small.find(o => o.tower.floors === 4), small.find(o => o.parts.some(p => p.geometry.type === 'ExtrudeGeometry'))]) {
      const state = cutCorner(owner)
      assert(state?.falling || state?.detached.length, 'Unsupported low rise stayed upright')
    }
    lab.reset()
    return { roofs: 2, corner: true, lowRiseCount: small.length }
  })
}
