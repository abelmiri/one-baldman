// Run with playwright-cli on the Vite dev app: run-code --filename tests/park-pond.js
async page => {
  const url = page.url(),
    errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  const start = async p => {
    await p.goto(url)
    await p.getByRole('button', { name: 'شروع بازی', exact: true }).click()
    await p.locator('.game-loading').waitFor({ state: 'detached' })
  }
  await start(page)
  const result = await page.evaluate(async () => {
    const T = await import('/tests/helpers/three.js')
    const lab = (await import('/tests/helpers/game.js')).currentGame(),
      pond = lab.city.parkPond
    const assert = (ok, message) => {
      if (!ok) throw Error(message)
    }
    cancelAnimationFrame(lab.raf)
    lab.raf = -1
    assert(pond.state === 'idle' && !pond.solver, 'pond allocated before the hero approached')
    // Keep invalidate() from scheduling extra frames against the synthetic clock.
    const center = pond.center.clone()
    const body = lab.ragdoll.parts.get('pelvis').body
    const place = target => {
      const offset = target.clone().sub(body.translation())
      for (const { body: b, previousPosition } of lab.ragdoll.parts.values()) {
        const position = new T.Vector3().copy(b.translation()).add(offset)
        b.setTranslation(position, true)
        previousPosition.copy(position)
      }
      lab.ragdoll.supportTarget.add(offset)
      lab.ragdoll.sync(1)
    }
    const stand = center.clone().add(new T.Vector3(-pond.half.x * 0.24, 1.25, 0.4))
    place(stand)
    lab.camera.position.copy(center).add(new T.Vector3(13, 20, 22))
    lab.controls.target.copy(center)
    lab.camera.lookAt(center)
    lab.camera.updateMatrixWorld()
    lab.cameraView = 'city'
    // Pin the test actor to a repeatable path, but use real Ragdoll body poses
    // and the real render frame, including the game's pond call.
    lab.step = () => {}
    lab.city.destruction.updateDebris = () => {}
    const frame = async () => {
      await new Promise(r => requestAnimationFrame(r))
      const t = lab.previousTime ? lab.previousTime + 1000 / 60 : performance.now()
      lab.frame(t)
      cancelAnimationFrame(lab.raf)
      lab.raf = -1
    }
    for (let i = 0; i < 250 && pond.state !== 'volumetric' && pond.state !== 'fallback'; i++) await frame()
    assert(pond.state === 'volumetric', 'no volumetric water: ' + pond.state)
    const debug = new URLSearchParams(location.search).get('pondParticles') === '1'
    assert(!pond.fallback.visible && pond.surface.visible !== debug, 'wrong visible render mode')
    const snapshot = pond.texture.image.data.slice(),
      version = pond.texture.version
    const originalTicks = pond.solver.ticks
    const localScale = new T.Vector3().setFromMatrixScale(pond.transform)
    assert(localScale.equals(new T.Vector3(1, 1, 1)), 'water transform distorts the metre scale')
    assert(snapshot.length === pond.voxelCount && snapshot.some(x => x > 35), 'expected packed metric density data')
    let differences = 0
    const sampleDisplacement = () => {
      let changed = 0
      pond.texture.image.data.forEach((x, i) => {
        if (Math.abs(snapshot[i] - x) > 24) changed++
      })
      differences = Math.max(differences, changed)
    }
    for (let i = 0; i < 44; i++) {
      const f = i / 43
      place(stand.clone().add(new T.Vector3(pond.half.x * f * 0.47, 0, 0)))
      await frame()
      if (i % 4 === 0) sampleDisplacement()
    }
    let splashPeak = 0
    const beforeFall = pond.entryCursor
    const landing = stand.clone().add(new T.Vector3(pond.half.x * 0.24, 0, 0))
    for (let i = 0; i < 38; i++) {
      const height = i < 7 ? 2.6 : i < 16 ? 2.6 * (1 - (i - 7) / 9) : 0
      place(landing.clone().add(new T.Vector3(0, height, 0)))
      await frame()
      if (!debug) splashPeak = Math.max(splashPeak, pond.pointCount)
      if (i % 3 === 0) sampleDisplacement()
    }
    assert(pond.depth === 1.12 && pond.seedCount > 18000, 'deep preset has the wrong depth or particle count')
    if (!debug) assert(splashPeak > 0 && pond.spawnVersion > 0, 'fall did not generate contact-driven splash')
    if (!debug) assert(pond.entryCursor > beforeFall, 'fall missed immediate body entry spray')
    assert(
      pond.texture.version > version && differences > 30,
      'moving real character did not disturb the field: ' + differences,
    )
    assert(pond.bodyCount >= 15, 'game did not send the individual body capsules')
    const captures = pond.texture.version - version
    lab.settings.playing = false
    lab.renderer.render(lab.scene, lab.camera)
    const withWater = lab.renderer.domElement.toDataURL()
    const rendered = debug ? pond.points : pond.surface
    if (debug) assert(pond.pointCount > 0, 'no actual water particles reached the renderer')
    assert(
      Math.abs(pond.points.material.uniforms.dotSize.value - (debug ? 0.07 : 0.105)) < 1e-8,
      'wrong visual particle diameter',
    )
    rendered.visible = false
    lab.renderer.render(lab.scene, lab.camera)
    assert(lab.renderer.domElement.toDataURL() !== withWater, 'water did not change actual rendered pixels')
    rendered.visible = true
    lab.renderer.render(lab.scene, lab.camera)
    window.inspectParkWater = { lab, pond }
    return {
      dynamic: true,
      differences,
      captures,
      bodyCount: pond.bodyCount,
      splashPeak,
      depth: pond.depth,
      particleCount: pond.seedCount,
      pointDiameter: pond.points.material.uniforms.dotSize.value,
      waterSpeed: pond.waterSpeed,
      ticks: pond.solver.ticks - originalTicks,
      state: pond.state,
      debug,
      nearOnly: true,
    }
  })
  const fallbackPage = await page.context().newPage()
  await fallbackPage.addInitScript(() =>
    Object.defineProperty(navigator, 'gpu', { get: () => undefined, configurable: true }),
  )
  await start(fallbackPage)
  const fallback = await fallbackPage.evaluate(async () => {
    const T = await import('/tests/helpers/three.js')
    const lab = (await import('/tests/helpers/game.js')).currentGame(),
      pond = lab.city.parkPond
    const center = pond.center.clone().add(new T.Vector3(0, 1, 0))
    lab.city.updatePond(1 / 60, center, new Map([['pelvis', { body: { translation: () => center } }]]), false)
    if (pond.state !== 'fallback' || !pond.fallback.visible || pond.solver)
      throw Error('WebGL-only fallback unavailable')
    return true
  })
  await fallbackPage.close()
  if (errors.length) throw Error(JSON.stringify(errors))
  return { ...result, fallback, errors }
}
