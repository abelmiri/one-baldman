// Run on the Vite app with playwright-cli run-code --filename tests/cape-tearing.js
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
    const result = []
    const settings = { ...lab.settings }
    try {
      lab.settings.wind = 19
      lab.reset()
      const skin = lab.ragdoll.parts.get('chest').mesh.getObjectByName('hero-body')
      assert(skin.isSkinnedMesh && skin.skeleton.bones.length === 13, 'incomplete pose binding')
      const weights = skin.geometry.getAttribute('skinWeight')
      for (let i = 0; i < weights.count; i++) {
        assert(Math.abs(weights.getX(i) + weights.getY(i) + weights.getZ(i) - 1) < 1e-5, 'unweighted vertex')
      }
      const dt = lab.world.timestep
      const step = frames => {
        for (let i = 0; i < frames; i++) lab.step()
        lab.ragdoll.sync()
        lab.updateMesh()
        const points = lab.capeSurface.geometry.attributes.position.array
        assert(points.every(Number.isFinite) && lab.clothPositions.every(Number.isFinite), 'unstable cut surface')
      }
      step(90)
      const normal = new T.Vector3(0,0,-1)
      for (let stage = 1; stage <= 100; stage++) {
        const old = lab.cloth, pattern = lab.capePattern
        const hit = lab.ragdoll.parts.get('chest').mesh.position.clone()
        hit.x += stage % 2 ? .27 : -.27
        lab.elapsed += .5
        lab.onImpact(hit, normal, 50)
        step(1)
        const next = lab.capePattern
        assert(!old.isValid() && next.stage === stage, 'old solver still active after tear')
        assert(next.ids.length <= pattern.ids.length && next.panels.every(id => pattern.panels.includes(id)), 'material regrew')
        assert(next.panels.length < pattern.panels.length && !!next.panels.length === (stage < 100), 'incorrect tear progression')
        assert(lab.scraps.pieces.length, 'missing detached pieces')
        if (stage < 100) {
          assert(lab.cloth.numAttachments() === next.ids.filter(id => id % next.count === 0).length, 'incorrect collar anchors')
          assert(!skin.parent.children.some(c => c.name === 'CapeScraps_D100' && c.visible), 'premature clasp remnants')
        }
        const scrap = lab.scraps.pieces.at(-1).cloth
        const initial = scrap.particlePositions().slice()
        const freeEdges = lab.cloth?.edges() ?? []
        for (let i = 0; i < freeEdges.length; i += 2) {
          if (lab.cloth.isEdgeBend(i / 2)) continue
          const a = freeEdges[i], b = freeEdges[i+1]
          const delta = Math.abs(next.ids[a] - next.ids[b])
          if (delta !== 1 && delta !== next.count) continue
          assert(next.neighbors.subarray(a*4, a*4+4).includes(b), 'constraint still crosses a cut')
        }
        step(3)
        const moved = scrap.particlePositions().some((v,i) => Math.abs(v - initial[i]) > .0001)
        assert(moved && !scrap.numAttachments(), 'torn patch stuck to collar')
        if (stage % 10 === 0) result.push({ stage, particles: lab.cloth?.numParticles() ?? 0, edges: freeEdges.length / 2 })
        if (stage === 3) {
          const aim = new T.Vector3(0, 0, -8)
          lab.touchFlight = true
          step(1200)
          lab.touchFlight = false
          lab.ragdoll.controlFocus(lab.focus)
          lab.controls.target.copy(lab.focus)
          lab.camera.position.copy(lab.focus).add(aim)
          lab.controls.update()
          lab.keys.add('KeyW')
          lab.keys.add('ShiftLeft')
          step(450)
          assert(lab.fastCape && lab.capePattern === next, 'boost restored the ripped panels')
          lab.clearMovement()
          step(160)
          assert(!lab.fastCape && lab.capePattern === next, 'braking restored the ripped panels')
        }
      }
      const last = lab.scraps.pieces.at(-1)
      assert(lab.scraps.pieces.length > 3, 'new tears evicted older scraps')
      step(Math.floor(30 / dt) - 4)
      assert(last.cloth.isValid() && last.mesh.material.opacity === 1, 'faded before 30 seconds')
      step(15)
      assert(last.mesh.material.opacity > 0 && last.mesh.material.opacity < 1, 'missing fade')
      step(40)
      assert(!lab.scraps.pieces.length, 'detached patches leaked')
      lab.toggleRelease()
      step(60)
      assert(!lab.cloth && !lab.capeMotion && !lab.clothMesh.visible, 'missing cape still simulated')
      const chest = lab.ragdoll.parts.get('chest').mesh
      assert(chest.children.filter(c => c.name === 'CapeScraps_D100' && c.visible).length === 2, 'missing clasp remnants')
      const suit = chest.getObjectByName('Suit_D100'), flesh = chest.getObjectByName('Body')
      assert(!skin.visible && suit.visible && flesh.visible, 'wrong costume active')
      assert(suit.skeleton === flesh.skeleton && suit.skeleton === skin.skeleton, 'different rig for damage')
      assert(suit.geometry.index.count < flesh.geometry.index.count, 'torn triangles survived')
      assert(suit.geometry.attributes.skinWeight === flesh.geometry.attributes.skinWeight, 'skin weights drifted')
      assert(chest.children.filter(c => c.name === 'emblem-wing' && c.visible).length === 2, 'missing single wing')
      const head = lab.ragdoll.parts.get('head').mesh
      assert(head.morphTargetDictionary.browDownRight === 1 && head.morphTargetDictionary.mouthPressLeft === 4, 'missing expression keys')
      assert(head.getObjectByName('left-eye-lids').morphTargetDictionary.eyeBlinkLeft === 0, 'missing eyelid motion')
      lab.renderer.render(lab.scene,lab.camera)
      assert(lab.renderer.info.programs.every(p => p.diagnostics?.runnable !== false), 'broken worn material')
      return result
    } finally {
      lab.settings = settings
      lab.reset()
      lab.raf = requestAnimationFrame(lab.frame)
    }
  })
}
