// Run on the Vite app with playwright-cli run-code --filename tests/high-speed-impact.js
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
    const geometry = new T.BoxGeometry(12, 10, .45)
    const d = lab.city.destruction
    let owner
    try {
      lab.reset()
      const hero = lab.ragdoll
      const clock = lab.impactTime
      const dt = lab.world.timestep
      assert(!clock.hit(19) && clock.advance(.01) === 1, 'light contact slowed gameplay')
      owner = d.create('building')
      owner.parts.push({ geometry, matrix: new T.Matrix4().makeTranslation(0, 5, 3), color: new T.Color('gray') })
      d.register(owner, lab.world.createCollider(R.ColliderDesc.cuboid(6, 5, .225).setTranslation(0, 5, 3)))
      for (let i = 0; i < 10; i++) lab.step()
      assert(!hero.isReleased && clock.advance(0) === 1, 'idle pose triggered impact')
      const joints = lab.world.impulseJoints.len()
      lab.toggleRelease()
      assert(lab.world.impulseJoints.len() === joints + hero.parts.size - 1, 'fall rig is incomplete')
      for (const { body } of hero.parts.values()) body.setLinvel({ x: 0, y: 0, z: 42 }, true)
      for (let i = 0; i < 18 && !d.burns.length; i++) lab.step()
      const strike = d.burns.find(b => b.owner === owner && b.tool === 'impact' && b.speed >= 20)
      assert(strike, 'released body failed to fracture wall')
      const oldRadius = .53 + .93 * Math.min(1, (strike.speed/55)**2)
      assert(strike.radius >= 2*oldRadius, 'high-speed strike kept the previous contact radius')
      const scale = clock.advance(0)
      assert(scale < .33 && !clock.hit(85), 'missing slow motion or duplicate retrigger')
      lab.previousTime = 1000
      const before = lab.elapsed
      for (let i = 1; i <= 6; i++) {
        lab.frame(1000 + i * 1000 / 60)
        cancelAnimationFrame(lab.raf)
      }
      assert(lab.impactFlash.mesh.visible && lab.impactFlash.mesh.material.uniforms.intensity.value > .5, 'missing impact flash')
      assert(lab.suitWear > 0 && lab.suitWear <= 20, 'crash failed to count as a single wear event')
      const simulated = lab.elapsed - before
      assert(simulated > 0 && simulated < .04 && lab.world.timestep === dt, 'wrong simulation speed or timestep')
      assert(clock.advance(.85) === 1, 'slow motion stuck')
      lab.frame(1120)
      cancelAnimationFrame(lab.raf)
      assert(!lab.impactFlash.mesh.visible, 'impact flash stuck after slow motion')
      for (let i = 0; i < 300 && (d.burns.length || d.carveJob); i++) {
        d.updateBurns(1 / 60)
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      const chunks = d.chunks.filter(c => c.owner === owner)
      assert(chunks.some(c => !c.body) && chunks.some(c => c.body?.linvel().z > 2), 'impact failed to eject local fragments')
      lab.toggleRelease()
      assert(lab.world.impulseJoints.len() === joints, 'recovery left dynamic joints attached')
      lab.reset()
      assert(lab.impactTime.advance(0) === 1, 'reset retained slow motion')
      return { scale, simulated, radius: strike.radius, pieces: chunks.length, fixedStep: dt }
    } finally {
      if (owner) d.objects.splice(d.objects.indexOf(owner), 1)
      geometry.dispose()
      lab.reset()
      lab.raf = requestAnimationFrame(lab.frame)
    }
  })
}
