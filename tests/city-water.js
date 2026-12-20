async page => {
  await page.reload()
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click()
  await page.locator('.game-loading').waitFor({ state: 'detached' })
  return page.evaluate(async () => {
    const T = await import('/tests/helpers/three.js')
    const { SEA_DEPTH, SEA_LEVEL, SEA_FLOOR } = await import('/src/game/fluid/CityWater.ts')
    const assert = (ok, message) => {
      if (!ok) throw Error(message)
    }
    const lab = (await import('/tests/helpers/game.js')).currentGame()
    cancelAnimationFrame(lab.raf)
    const city = lab.city,
      water = city.cityWater,
      camera = lab.camera
    const parts = lab.ragdoll.parts,
      pelvis = parts.get('pelvis').body
    const results = {}
    const place = target => {
      const delta = target.clone().sub(pelvis.translation())
      for (const { body } of parts.values())
        body.setTranslation(new T.Vector3().copy(body.translation()).add(delta), true)
      lab.ragdoll.sync(1)
      camera.position.copy(target).add(new T.Vector3(3, 7, 6))
      camera.lookAt(target)
      camera.updateMatrixWorld()
    }
    lab.invalidate = () => {}
    lab.settings.playing = false
    const frame = async () => {
      await new Promise(r => requestAnimationFrame(r))
      city.updatePond(1 / 60, camera.position, parts, false)
    }
    assert(!water.volume, 'Distant water initialized')
    const pool = water.basins.find(b => b.kind === 'pool')
    const fountain = water.basins.find(b => b.kind === 'fountain')
    assert(water.basins.length === 8, 'Missing pool or fountain')
    assert(
      city.oceanWaterHeight({ x: 500, y: 1, z: 0 }) === SEA_LEVEL &&
        city.oceanWaterHeight({ x: 0, y: 1, z: 0 }) === undefined,
      'Ocean waterline leaked inland',
    )
    assert(SEA_DEPTH === 3.36 && Math.abs(SEA_LEVEL - SEA_FLOOR - SEA_DEPTH) < 1e-8, 'Sea floor not lowered')
    for (const [kind, target] of [
      ['fountain', fountain.center.clone().add(new T.Vector3(3, 1, 0))],
      ['pool', pool.center.clone().add(new T.Vector3(0, 1, 0))],
      ['ocean', new T.Vector3(500, -4.6, 0)],
    ]) {
      place(target)
      await frame()
      const pond = water.volume
      assert(pond?.kind === kind, 'Failed to select ' + kind)
      for (let i = 0; i < 180 && pond.state !== 'volumetric'; i++) await frame()
      assert(pond.surface?.visible && pond.bodyCount >= 15, 'Missing ' + kind + ' volume or limbs ' + pond.state)
      const before = pond.texture.image.data.slice()
      for (let i = 0; i < 18; i++) {
        place(target.clone().add(new T.Vector3(i * 0.06, 0.55 * Math.cos(i * 0.28), 0)))
        await frame()
      }
      const delta = before.reduce((n, v, i) => n + Number(Math.abs(v - pond.texture.image.data[i]) > 12), 0)
      assert(delta > 20, kind + ' field stayed static')
      const render = () => {
        lab.renderer.render(lab.scene, camera)
        return lab.renderer.domElement.toDataURL()
      }
      const image = render()
      pond.surface.visible = false
      assert(render() !== image, kind + ' volume made no visible difference')
      pond.surface.visible = true
      results[kind] = { delta, particles: pond.seedCount, contacts: pond.bodyCount }
      if (kind === 'pool') {
        assert(pond.depth === 1.12 && pond.seedCount > 4400, 'Insufficient pool fill')
        const { mesh, index, matrix } = pool.anchor
        const rim = new T.Vector3(5.25, 0, 0).applyMatrix4(new T.Matrix4().extractRotation(matrix)).add(pool.center)
        rim.y += 4
        assert(Math.abs(city.groundHeightAt(rim) - pool.center.y - 1.26) < 0.01, 'Pool rim height mismatch')
        mesh.setMatrixAt(index, new T.Matrix4().makeScale(0, 0, 0))
        await frame()
        assert(!water.volume && !pool.fallback.visible, 'Floating water after destruction')
        mesh.setMatrixAt(index, matrix)
      }
      if (kind === 'ocean') {
        assert(pond.depth === SEA_DEPTH && pond.contains({ x: 500, y: SEA_LEVEL - 2.5, z: 0 }), 'Shallow ocean fluid')
        assert(pond.seedCount > 12000 && pond.seedCount < 26000, 'Deep ocean window missing or oversized')
        const solver = pond.solver
        const ticks = solver.ticks
        place(target.clone().setX(507))
        for (let i = 0; i < 12; i++) await frame()
        assert(pond.center.x === 507 && solver.ticks > ticks && pond.surface.visible, 'Ocean scroll lost simulation')
        place(target.clone().setX(550))
        await frame()
        assert(water.volume.solver === solver && pond.center.x === 550, 'Ocean grid was rebuilt')
      }
    }
    place(new T.Vector3(0, 2, 0))
    await frame()
    assert(!water.volume && water.ocean.visible, 'Ocean remained active inland')
    return results
  })
}
