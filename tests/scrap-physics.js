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
    const { CapePattern } = await import('/src/game/hero/CapePattern.ts')
    const { CapeScraps } = await import('/src/game/hero/CapeScraps.ts')
    const before = new CapePattern(13), after = new CapePattern(13, 1, before)
    const simulate = heading => {
      const world = new R.World({ x:0, y:-9.8, z:0 })
      world.timestep = 1/120
      const scraps = new CapeScraps(new T.Scene())
      const source = world.createSoftBody(R.SoftBodyDesc.trimesh(before.rest, before.indices))
      scraps.release(world, source, before, after, 32)
      world.removeSoftBody(source)
      world.createCollider(R.ColliderDesc.cuboid(20,.1,20).setTranslation(0,-.1,0))
      const cloth = scraps.pieces[0].cloth
      const initial = cloth.particlePositions().slice()
      assert(initial.length >= 27, 'Missing internal folds')
      for (let i=0; i<cloth.numParticles(); i++) {
        const p = new T.Vector3().fromArray(initial, i*3)
        p.y += 1.5
        cloth.setParticlePosition(i, p)
      }
      let drift
      for (let i=0; i<240; i++) {
        scraps.step(world, world.timestep, i<45 ? 20 : 0, heading, i/120)
        world.step()
        if (i === 44) drift = cloth.particlePositions()[2]-initial[2]
      }
      const heights = cloth.particlePositions().filter((_,i) => i%3 === 1)
      assert(heights.every(y => y > -.025 && y < .3), 'Cloth penetrated or missed platform ' + heights)
      scraps.clear(world)
      world.free()
      return drift
    }
    const north = simulate(90), south = simulate(270)
    assert(north > .1 && south < -.1, 'Wind did not reverse the torn cloth')
    lab.reset()
    return { north, south, platform: true }
  })
}
