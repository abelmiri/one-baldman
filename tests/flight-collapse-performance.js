// Run on the Vite origin. Use real animation frames and keep native rendering quality fixed.
async page => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.reload()
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click()
  await page.locator('.game-loading').waitFor({ state: 'detached' })
  return page.evaluate(async () => {
    const T = await import('/tests/helpers/three.js')
    const lab = (await import('/tests/helpers/game.js')).currentGame()
    cancelAnimationFrame(lab.raf)
    const { ragdoll: hero, world, camera, city, renderer, cloth } = lab
    const d = city.destruction
    const towers = d.objects.filter(o => o.tower && !o.tower.depth)
    const center = towers.find(o => o.tower.floors === 80).tower.center
    const sites = towers
      .sort((a, b) => a.tower.center.distanceToSquared(center) - b.tower.center.distanceToSquared(center))
      .slice(0, 3)
    const aim = sites.reduce((p, o) => p.add(o.tower.center), new T.Vector3()).divideScalar(sites.length)
    const origin = aim.clone().multiplyScalar(0.64).setY(90)
    const offset = origin.clone().sub(hero.parts.get('pelvis').body.translation())
    for (const { body } of hero.parts.values())
      body.setTranslation(new T.Vector3().copy(body.translation()).add(offset), true)
    for (const body of hero.capeBodies.values()) {
      const p = new T.Vector3().copy(body.translation()).add(offset)
      body.setTranslation(p, true)
      body.setNextKinematicTranslation(p)
    }
    const vertices = cloth.particlePositions()
    for (let i = 0; i < vertices.length; i += 3)
      cloth.setParticlePosition(i / 3, new T.Vector3().fromArray(vertices, i).add(offset))
    hero.supportTarget.copy(origin)
    hero.airborne = true
    hero.flightAge = 2
    hero.falling = false
    camera.position.copy(origin).addScaledVector(aim.setY(78).sub(origin).normalize(), -8)
    lab.controls.target.copy(origin)
    lab.controls.update()
    lab.keys.add('KeyW')
    const previous = Math.random
    let seed = 637
    Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const restore = []
    let times = {}
    function profile(obj, method, label) {
      const original = obj[method]
      restore.push(() => {
        obj[method] = original
      })
      obj[method] = function (...args) {
        const t = performance.now()
        const result = original.apply(this, args)
        times[label] = (times[label] ?? 0) + performance.now() - t
        if (obj === world) {
          for (const key of counters) times[key] = (times[key] ?? 0) + world[key]()
        }
        return result
      }
    }
    const counters = ['timingBroadPhase', 'timingNarrowPhase', 'timingSolver', 'timingCcd', 'timingUserChanges']
    const previousProfiler = world.profilerEnabled
    world.profilerEnabled = true
    const previousScale = lab.renderScale
    const adapt = lab.adaptResolution
    lab.adaptResolution = () => {}
    lab.renderScale = 1
    lab.resize()
    profile(world, 'step', 'physics')
    profile(d, 'afterPhysicsStep', 'contacts')
    profile(d, 'updateDebris', 'debris')
    profile(lab, 'step', 'simulation')
    profile(lab, 'updateCamera', 'camera')
    profile(lab, 'updateEffects', 'effects')
    profile(renderer, 'render', 'renderCPU')
    const next = () => new Promise(resolve => requestAnimationFrame(resolve))
    const frame = t => {
      lab.frame(t)
      cancelAnimationFrame(lab.raf)
    }
    const round = n => +n.toFixed(2)
    const summarize = rows => {
      const avg = k => round(rows.reduce((sum, r) => sum + (r[k] ?? 0), 0) / rows.length)
      const ms = rows.map(r => r.interval).sort((a, b) => a - b)
      return {
        frames: rows.length,
        fps: round(1000 / avg('interval')),
        p95: round(ms[Math.floor(ms.length * 0.95)]),
        worst: round(ms.at(-1)),
        ...Object.fromEntries(
          [
            'cpu',
            'simulation',
            'physics',
            ...counters,
            'contacts',
            'debris',
            'camera',
            'effects',
            'renderCPU',
            'calls',
            'triangles',
            'dust',
          ].map(k => [k, avg(k)]),
        ),
      }
    }
    try {
      lab.previousTime = 0
      for (let i = 0; i < 22; i++) frame(await next())
      const rows = []
      let last = await next(),
        start = lab.elapsed
      const begin = performance.now()
      for (const o of sites) {
        const { center, width } = o.tower
        const nx = new T.Vector3(Math.sign(center.x), 0, 0),
          nz = new T.Vector3(0, 0, Math.sign(center.z))
        for (const offset of [0, 4, 8, 11])
          for (const [axis, tangent] of [
            [nx, nz],
            [nz, nx],
          ]) {
            d.queueContact(
              o.colliders[0],
              center
                .clone()
                .setY(52)
                .addScaledVector(axis, width / 2)
                .addScaledVector(tangent, offset),
              axis,
              60,
            )
          }
      }
      const setup = round(performance.now() - begin)
      if (!sites.every(o => d.collapses.get(o)?.detached.length)) throw Error('Missing tilted collapse')
      while (lab.elapsed - start < 5.5) {
        const t = await next()
        times = {}
        const before = performance.now()
        frame(t)
        rows.push({
          ...times,
          cpu: performance.now() - before,
          interval: t - last,
          game: lab.elapsed - start,
          calls: renderer.info.render.calls,
          triangles: renderer.info.render.triangles,
          dust: lab.impactDust.mesh.count,
        })
        last = t
        if (!lab.settings.playing || hero.flightState !== 'flying' || rows.length > 1500)
          throw Error('Flight interrupted: ' + hero.flightState)
      }
      const dimensions = renderer.getDrawingBufferSize(new T.Vector2())
      return {
        dimensions,
        sites: sites.map(o => o.tower.floors),
        setup,
        distance: round(hero.supportTarget.distanceTo(origin)),
        total: summarize(rows),
        initial: summarize(rows.filter(r => r.game < 1)),
        impact: summarize(rows.filter(r => r.game >= 1)),
        standing: sites.map(o => d.collapses.get(o).standing),
      }
    } finally {
      world.profilerEnabled = previousProfiler
      Math.random = previous
      for (const undo of restore) undo()
      lab.adaptResolution = adapt
      lab.renderScale = previousScale
      lab.resize()
      lab.keys.clear()
      lab.previousTime = 0
      lab.raf = requestAnimationFrame(lab.frame)
    }
  })
}
