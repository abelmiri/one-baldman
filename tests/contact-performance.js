// Run with the app open: playwright-cli run-code --filename tests/contact-performance.js
// Stress the contact-destruction worker used during get-up and the six-second window.
async page => {
  await page.reload()
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click()
  await page.locator('.game-loading').waitFor({ state: 'detached' })
  return page.evaluate(async () => {
    const T = await import('/tests/helpers/three.js')
    const lab = (await import('/tests/helpers/game.js')).currentGame()
    cancelAnimationFrame(lab.raf)
    const originals = {}
    try {
      lab.reset()
      const d = lab.city.destruction,
        world = lab.world
      const owner = d.objects
        .filter(o => o.kind === 'building')
        .reduce((a, b) => (a.parts.length > b.parts.length ? a : b))
      const bounds = owner.parts.reduce(
        (bounds, part) =>
          bounds.union(
            new T.Box3().setFromBufferAttribute(part.geometry.attributes.position).applyMatrix4(part.matrix),
          ),
        new T.Box3(),
      )
      const collider = owner.colliders[0],
        normal = new T.Vector3(0, 0, -1)
      for (let y = 1; y < 14; y += 1.05)
        for (let x = bounds.min.x + 1; x < bounds.max.x - 1 && d.burns.length < 128; x += 1.05)
          d.queueContact(collider, new T.Vector3(x, y, bounds.min.z), normal)
      const samples = [],
        physics = []
      const count = d.burns.length
      const cutMany = d.cutMany
      d.cutMany = function (hits, ...rest) {
        if (hits.length) throw Error('contact destruction ran synchronously')
        return cutMany.call(this, hits, ...rest)
      }
      originals.cutMany = cutMany
      const stages = {}
      for (const name of [
        'sourceSolids',
        'startCarve',
        'finishCarve',
        'rebuild',
        'updateColliders',
        'createCellCollider',
      ]) {
        const original = d[name]
        originals[name] = original
        stages[name] = { total: 0, max: 0 }
        d[name] = function (...args) {
          const t = performance.now()
          const value = original.apply(this, args)
          const ms = performance.now() - t
          stages[name].total += ms
          stages[name].max = Math.max(stages[name].max, ms)
          return value
        }
      }
      for (let i = 0; i < 240; i++) {
        const t = performance.now()
        d.updateBurns(1 / 60)
        samples.push(performance.now() - t)
        const step = performance.now()
        world.step()
        physics.push(performance.now() - step)
        if (!d.burns.length && !d.carveJob) break
        if (d.carveJob?.error) throw Error(d.carveJob.error)
        if (d.burnMarks.count !== 0) throw Error('immediate contact damage created laser heat marks')
        await new Promise(resolve => setTimeout(resolve, 16))
      }
      if (d.burns.length || d.carveJob) throw Error('worker did not drain burns')
      const chunks = d.chunks.filter(c => c.owner === owner)
      if (chunks.length > 80 || chunks.some(chunk => chunk.body && chunk.colliders.length > 8))
        throw Error('building debris exceeded its budget')
      const sorted = [...samples].sort((a, b) => a - b)
      return {
        stages,
        count,
        frames: samples.length,
        mainTotalMs: samples.reduce((a, b) => a + b, 0),
        mainMaxMs: Math.max(...samples),
        mainP95Ms: sorted[Math.floor(sorted.length * 0.95)],
        physicsMaxMs: Math.max(...physics),
        cells: chunks.reduce((s, c) => s + c.solids.length, 0),
        colliders: chunks.reduce((s, c) => s + c.colliders.length, 0),
        chunks: chunks.length,
      }
    } finally {
      for (const [name, original] of Object.entries(originals)) lab.city.destruction[name] = original
      lab.reset()
      lab.previousTime = 0
      lab.raf = requestAnimationFrame(lab.frame)
    }
  })
}
