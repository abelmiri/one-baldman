// Vite + Playwright: compare rendered isosurface displacement with the
// same body sweep, particles and clock; change only the surface response.
async page =>
  page.evaluate(async () => {
    const water = await import('/water-shared/pond-compute.mjs')
    const defaults = { speed: 3, damping: 2.8, spring: 5, gain: 6 }
    const dt = 1 / 60,
      iso = (1.7 * 255) / water.densityRange
    async function measure(tuning) {
      const layout = water.pondLayout(5.2, 5.2, water.POND_DEPTH, water.CONTACT_TUNING, tuning)
      const bank = new Float32Array(layout.bank[0] * layout.bank[1] * 4)
      for (let i = 0; i < bank.length; i += 4) bank[i] = 1
      const seed = water.seedPond(layout, (x, z) => Math.abs(x) < 5 && Math.abs(z) < 5)
      let receive, fail
      const gpu = await water.createPond(
        seed,
        bank,
        data => receive(data),
        error => fail(error),
        false,
        layout,
        water.POND_SPEED,
      )
      if (!gpu) throw Error('WebGPU unavailable')
      const {
        size: [nx, ny, nz],
        spacing,
        origin,
      } = layout.field
      const probes = []
      for (let z = 0; z < nz; z++)
        for (let x = 0; x < nx; x++) {
          const r = Math.hypot(origin[0] + x * spacing, origin[2] + z * spacing)
          if (r < 4.8) probes.push([x + nx * ny * z, r])
        }
      const heights = data =>
        probes.map(([base]) => {
          for (let y = ny - 2; y >= 0; y--) {
            const j = base + nx * y
            if (data[j] >= iso && data[j + nx] < iso)
              return origin[1] + spacing * (y + (data[j] - iso) / (data[j] - data[j + nx]))
          }
          return layout.depth
        })
      const cap = new Float32Array(16)
      let before,
        old,
        far = 0,
        near = 0,
        reach = 0,
        late = 0,
        farArrival = null
      try {
        for (let f = 0; f < 190; f++) {
          const t = f - 70
          const hit = t >= 0 && t <= 28
          const phase = Math.max(0, Math.min(1, t / 28))
          const x = -0.65 + 1.3 * phase
          const y = 1.65 - 1.4 * Math.sin(Math.PI * phase)
          const current = [x, y, 0, 0.19, x, y + 0.26, 0, 0]
          cap.set(current, 0)
          cap.set(old ?? current, 8)
          old = current
          const h = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(Error('GPU timeout')), 4500)
            receive = data => {
              clearTimeout(timer)
              resolve(heights(data))
            }
            fail = e => {
              clearTimeout(timer)
              reject(e)
            }
            gpu.advance(dt, cap, hit ? 1 : 0, dt, 60)
          })
          if (f === 69) before = h
          if (t < 0) continue
          for (let i = 0; i < h.length; i++) {
            const r = probes[i][1],
              d = Math.abs(h[i] - before[i])
            if (t >= 94) late = Math.max(late, d)
            if (t > 72) continue
            if (r < 1.5) near = Math.max(near, d)
            if (r >= 3) {
              far = Math.max(far, d)
              if (d >= 0.045 && farArrival === null) farArrival = t * dt
            }
            if (d >= 0.065) reach = Math.max(reach, r)
          }
        }
        return { near, far, reach, late, farArrival }
      } finally {
        gpu.dispose()
      }
    }
    const old = await measure(defaults),
      current = await measure(water.SURFACE_TUNING)
    if (
      current.near < 0.06 ||
      current.far < 0.04 ||
      current.late > 0.075 ||
      current.farArrival === null ||
      current.reach < old.reach + 0.25 ||
      current.far < old.far ||
      !(old.farArrival === null || current.farArrival < old.farArrival)
    )
      throw Error(JSON.stringify({ old, current }))
    return { old, current }
  })
