async page => {
  await page.reload()
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click()
  await page.locator('.game-loading').waitFor({ state: 'detached' })
  return page.evaluate(async () => {
    const T = await import('/node_modules/.vite/deps/three.js')
    const { default: R } = await import('/node_modules/@dimforge/rapier3d/rapier.js')
    const assert = (ok, message) => { if (!ok) throw Error(message) }
    const root = document.getElementById('root')
    const fiber = root[Object.keys(root).find(k => k.startsWith('__reactContainer'))].stateNode.current
    const find = f => !f ? null : f.type?.name === 'App' ? f : find(f.child) || find(f.sibling)
    let hook = find(fiber).memoizedState
    while (hook && !hook.memoizedState?.current?.ragdoll) hook = hook.next
    const lab = hook.memoizedState.current
    cancelAnimationFrame(lab.raf)
    // Use the running app's module instance, including Vite's hot-reload timestamp.
    const module = performance.getEntriesByType('resource').find(r => r.name.includes('/destruction/FallingStoreys.ts'))
    const { FallingStoreys } = await import(module.name)
    const makeStack = (world, center, speed, halfWidth = 5) => {
      const slab = world.createCollider(R.ColliderDesc.cuboid(halfWidth, .15, 5).setTranslation(center.x, center.y, center.z))
      const stack = new FallingStoreys(world, 10, new T.Vector3(), () => {}, () => false,
        () => {}, () => { throw Error('Unexpected rubble') }, () => false, () => {})
      stack.release(center, .3, 1, 0, [], [slab], c => world.removeCollider(c, true))
      const body = stack.sections[0].body
      stack.fallSpeed = speed
      body.setLinvel({ x: 0, y: -speed, z: 0 }, true)
      return { stack, body }
    }
    const contains = (body, x, z = 0) => {
      const pos = body.translation()
      return Array.from({ length: body.numColliders() }, (_, i) => body.collider(i))
        .some(c => c.containsPoint({ x: pos.x+x, y: pos.y, z: pos.z + z }))
    }
    const results = []
    for (const mode of ['breath', 'protected', 'fast', 'idle']) {
      lab.reset()
      const { world, ragdoll: hero } = lab
      const head = new T.Vector3().copy(hero.parts.get('head').body.translation())
      const center = head.clone().add(new T.Vector3(0, 1, 0))
      const { stack, body } = makeStack(world, center, 32)
      if (mode === 'protected') hero.setCollisionProtection(true)
      if (mode === 'fast') hero.moveVelocity.set(0, 0, 65)
      for (let i = 0; i < 4; i++) {
        world.step()
        if (mode === 'breath' && !i) {
          lab.city.destruction.blow(center.clone().setY(center.y + 5), new T.Vector3(0,-1,0), 10, 80)
        }
        hero.checkForImpact()
        stack.contacts()
        if (hero.isReleased || body.numColliders() > 1) break
      }
      const pos = body.translation()
      assert(body.linvel().y < -32 && Math.abs(pos.x-center.x) < .001 && Math.abs(pos.z-center.z) < .001,
        mode + ' redirected a falling floor')
      assert(hero.isReleased === (mode === 'idle'), mode + ' wrong release')
      assert(contains(body, 4) && contains(body, 0) === (mode === 'idle'), mode + ' incorrect local damage')
      results.push(mode)
    }
    lab.reset()
    // Overlap only one edge. An identical unimpeded stack is the trajectory reference.
    const { world } = lab
    const upper = makeStack(world, new T.Vector3(0, 300, 0), 32, 10)
    const lower = makeStack(world, new T.Vector3(19, 299, 0), 8, 10)
    const reference = makeStack(world, new T.Vector3(-40, 300, 0), 32, 10)
    for (let i = 0; i < 20; i++) {
      world.step()
      for (const { stack } of [upper, lower, reference]) stack.contacts()
    }
    for (const [section, edge] of [[upper, 9.5], [lower, -9.5]]) {
      assert(contains(section.body, 0) && !contains(section.body, edge, 4.5) && !contains(section.body, edge, -4.5), 'Expected two local openings')
      assert(section.body.rotation().w === 1, 'Collision twisted a falling slab')
    }
    const pos = upper.body.translation()
    assert(pos.x === 0 && pos.z === 0 && pos.y === reference.body.translation().y, 'Collision changed trajectory')
    lab.reset()
    return [...results, 'two falling stacks']
  })
}
