// Playwright on the game origin. Measure the same density crossing as the renderer.
async page =>
  page.evaluate(async () => {
    const m = await import('/water-shared/pond-compute.mjs')
    const layout = m.pondLayout(4, 4),
      seed = m.seedPond(layout, (x, z) => Math.max(Math.abs(x), Math.abs(z)) < 3.85)
    const bank = new Float32Array(layout.bank[0] * layout.bank[1] * 4)
    for (let i = 0; i < bank.length; i += 4) bank[i] = 1
    let ready, fail
    const engine = await m.createPond(
      seed,
      bank,
      d => ready(d.slice()),
      e => fail(e),
      false,
      layout,
      2,
      true,
    )
    if (!engine) throw Error('WebGPU unavailable')
    const {
      size: [nx, ny, nz],
      origin,
      spacing,
    } = layout.field
    const iso = (1.7 * 255) / m.densityRange,
      dt = 1 / 30,
      cap = new Float32Array(16)
    const wind = new Float32Array([-2, 1.4, 0, 20, 1, 0, 0, layout.depth])
    const frames = []
    try {
      for (let f = 0; f < 176; f++) {
        if (f === 175) engine.shift(0.47, 0.23)
        const x = Math.min(1, Math.max(-1, (f - 28) / 8))
        cap.copyWithin(8, 0, 8)
        cap.set([x, 0.21, 0, 0.21, x, 1.32, 0, 0])
        const data = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(Error('GPU timeout')), 3500)
          ready = d => {
            clearTimeout(timer)
            resolve(d)
          }
          fail = e => {
            clearTimeout(timer)
            reject(e)
          }
          if (!engine.advance(dt, cap, 1, dt, 30, dt, 30, f >= 106 && f < 118 ? wind : undefined))
            fail(Error('No step'))
        })
        const peaks = [0, 0]
        for (let z = 0; z < nz; z++)
          for (let i = 0; i < nx; i++) {
            const a = origin[0] + i * spacing,
              b = Math.abs(origin[2] + z * spacing)
            if (Math.abs(a) > 2.5 || b > 2.8) continue
            for (let j = ny - 2; j >= 0; j--) {
              const k = i + nx * (j + ny * z)
              if (data[k] < iso || data[k + nx] >= iso) continue
              const h = origin[1] + spacing * (j + (data[k] - iso) / (data[k] - data[k + nx]))
              const index = Number(b > 1.65)
              peaks[index] = Math.max(peaks[index], Math.abs(h - layout.depth))
              break
            }
          }
        frames.push(peaks)
      }
    } finally {
      engine.dispose()
    }
    const peak = (a, b, k = 0) => Math.max(...frames.slice(a, b).map(v => v[k]))
    const metrics = {
      walking: peak(20, 40),
      distant: peak(24, 52, 1),
      still: peak(93, 105),
      blow: peak(106, 123),
      recovered: peak(165, 175),
      scroll: peak(175, 176),
    }
    if (
      !(
        metrics.walking > 0.06 &&
        metrics.distant > 0.025 &&
        metrics.still < 0.03 &&
        metrics.blow > 0.1 &&
        metrics.recovered < 0.06 &&
        metrics.scroll < 0.06
      )
    )
      throw Error(JSON.stringify(metrics))
    return metrics
  })
