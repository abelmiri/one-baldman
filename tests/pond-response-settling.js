// Run on the Vite game origin after opening it in Playwright.
// Compares GPU particle trajectories under the old and new settings.
async page =>
  page.evaluate(async () => {
    const m = await import('/water-shared/pond-compute.mjs')
    const dt = 1 / 30,
      old = { gain: 1, damping: 0 }
    const layoutFor = tuning => m.pondLayout(2.8, 2.8, m.POND_DEPTH, tuning)
    const base = layoutFor(old),
      seed = m.seedPond(base, (x, z) => Math.abs(x) < 2.6 && Math.abs(z) < 2.6)
    const bank = new Float32Array(base.bank[0] * base.bank[1] * 4)
    for (let i = 0; i < bank.length; i += 4) bank[i] = 1
    async function run(tuning, withContact) {
      let ready, failed
      const engine = await m.createPond(
        seed,
        bank,
        (_density, xyz) => ready(xyz.slice()),
        error => failed(error),
        true,
        layoutFor(tuning),
        2,
      )
      if (!engine) throw Error('WebGPU is unavailable')
      try {
        const result = [],
          cap = new Float32Array(16)
        let endpoints
        for (let i = 0; i < 86; i++) {
          const hit = withContact && i >= 10 && i <= 22
          if (hit) {
            const t = (i - 10) / 12
            const x = -1.1 + t * 2.2,
              y = 0.29 + 1.25 * Math.max(0, 1 - t * 3.1) ** 2
            const next = [x, y, 0, 0.42, x, y + 0.58, 0, 0]
            cap.set(next, 0)
            cap.set(endpoints ?? next, 8)
            endpoints = next
          }
          result.push(
            await new Promise((resolve, reject) => {
              const timer = setTimeout(() => reject(Error('GPU readback timed out')), 3500)
              ready = value => {
                clearTimeout(timer)
                resolve(value)
              }
              failed = error => {
                clearTimeout(timer)
                reject(error)
              }
              if (!engine.advance(dt, cap, hit ? 1 : 0, dt, 30)) failed(Error('No simulation step'))
            }),
          )
        }
        return result
      } finally {
        engine.dispose()
      }
    }
    function velocities(active, clean, far = false) {
      return active.slice(1).map((cur, k) => {
        const prior = active[k],
          calm = clean[k + 1],
          calmPrior = clean[k]
        let sum = 0,
          n = 0
        for (let j = 0; j < cur.length; j += 4) {
          // Track vertical motion in the top layer away from the sweep along X.
          if (far && (Math.abs(seed[j + 2]) < 1.85 || seed[j + 1] < 0.9)) continue
          const x = cur[j] - prior[j] - (calm[j] - calmPrior[j])
          const y = cur[j + 1] - prior[j + 1] - (calm[j + 1] - calmPrior[j + 1])
          const z = cur[j + 2] - prior[j + 2] - (calm[j + 2] - calmPrior[j + 2])
          sum += far ? y * y : x * x + y * y + z * z
          n++
        }
        return Math.sqrt(sum / n) / dt
      })
    }
    const legacy = velocities(await run(old, true), await run(old, false))
    const prior = { gain: 2.05, damping: 1.1 }
    async function compare(tuning) {
      const hit = await run(tuning, true),
        calm = await run(tuning, false)
      return { all: velocities(hit, calm), far: velocities(hit, calm, true) }
    }
    const { all: earlier, far: oldFar } = await compare(prior)
    const { all: current, far: newFar } = await compare(m.CONTACT_TUNING)
    const avg = (a, b, e) => a.slice(b, e).reduce((x, y) => x + y, 0) / (e - b)
    // The first five samples after contact cover the initial hit, not the
    // peak later in the sustained sweep. The late window is after release.
    const metrics = array => {
      const still = array.findIndex(
        (_, i) => i >= 22 && array.length - i >= 6 && array.slice(i, i + 6).every(v => v < 0.4),
      )
      return {
        initial: avg(array, 10, 15),
        late: avg(array, 42, 56),
        settleSeconds: still < 0 ? null : (still - 22) * dt,
      }
    }
    const before = metrics(legacy),
      after = metrics(current)
    if (
      !(
        after.initial > before.initial * 1.12 &&
        after.late < before.late * 0.88 &&
        after.settleSeconds !== null &&
        before.settleSeconds !== null &&
        after.settleSeconds < before.settleSeconds
      )
    ) {
      throw Error(JSON.stringify({ before, after }))
    }
    const previous = metrics(earlier)
    const distant = { previous: avg(oldFar, 10, 18), after: avg(newFar, 10, 18) }
    if (
      !(
        after.initial > previous.initial &&
        distant.after > distant.previous * 1.15 &&
        after.late < previous.late &&
        previous.settleSeconds !== null &&
        after.settleSeconds < previous.settleSeconds
      )
    ) {
      throw Error(JSON.stringify({ previous, after, distant }))
    }
    return {
      previous,
      before,
      after,
      distant,
      initialIncrease: after.initial / before.initial - 1,
      lateDecrease: 1 - after.late / before.late,
    }
  })
