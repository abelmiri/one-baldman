// Vite + Playwright: same seed and breeze, compare real GPU particle motion.
async page => {
  await page.reload()
  return page.evaluate(async () => {
    const m = await import('/water-shared/pond-compute.mjs')
    const { WATER_WIND_GAIN } = await import('/src/game/fluid/OceanSurface.ts')
    if (WATER_WIND_GAIN !== 3) throw Error('Expected a 3x water wind multiplier')
    const base = m.pondLayout(3, 3)
    const bank = new Float32Array(base.bank[0] * base.bank[1] * 4)
    for (let i = 0; i < bank.length; i += 4) bank[i] = 1
    const seed = m.seedPond(base, (x, z) => Math.max(Math.abs(x), Math.abs(z)) < 2.8)
    const wind = new Float32Array([-2, base.depth + 0.22, 0, 12, 1, 0, 0, base.depth])
    async function move(gain, blowing) {
      const layout = m.pondLayout(3, 3, undefined, undefined, undefined, gain)
      let done, fail, last
      const sim = await m.createPond(
        seed,
        bank,
        (_, p) => done(p.slice()),
        error => fail(error),
        true,
        layout,
        1,
      )
      if (!sim) throw Error('No WebGPU')
      try {
        for (let i = 0; i < 34; i++) {
          last = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(Error('GPU timeout')), 3500)
            done = p => {
              clearTimeout(timer)
              resolve(p)
            }
            fail = e => {
              clearTimeout(timer)
              reject(e)
            }
            sim.advance(1 / 90, null, 0, 1 / 90, 90, 1 / 90, 90, blowing && i >= 28 ? wind : undefined)
          })
        }
        return last
      } finally {
        sim.dispose()
      }
    }
    const calm = await move(1, false),
      calmBoosted = await move(3, false)
    const before = await move(1, true),
      after = await move(WATER_WIND_GAIN, true)
    let sumA = 0,
      sumB = 0,
      still = 0,
      points = 0
    for (let i = 0; i < seed.length; i += 4) {
      still = Math.max(still, Math.abs(calm[i] - calmBoosted[i]), Math.abs(calm[i + 1] - calmBoosted[i + 1]))
      if (calm[i + 1] < 0.8 || Math.abs(calm[i + 2]) > 0.85 || calm[i] < -0.8 || calm[i] > 0.8) continue
      sumA += before[i] - calm[i]
      sumB += after[i] - calm[i]
      points++
    }
    const measurements = { points, before: sumA / points, after: sumB / points, ratio: sumB / sumA, still }
    if (points < 5 || measurements.before < 0.005 || measurements.ratio < 1.35 || still > 0.005)
      throw Error(JSON.stringify(measurements))
    return measurements
  })
}
