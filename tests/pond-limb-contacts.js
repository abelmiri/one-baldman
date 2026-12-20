// Run after tests/park-pond.js in the same dev page.
// Compares live GPU particle positions, not rendered pixels or animations.
async page =>
  page.evaluate(async () => {
    const module = await import('/water-shared/pond-compute.mjs')
    const { lab } = window.inspectParkWater
    const layout = module.pondLayout(2.5, 2.5, module.SHALLOW_DEPTH)
    const [w, h] = layout.bank
    const banks = new Float32Array(w * h * 4)
    for (let i = 0; i < w * h; i++) banks[i * 4] = 1
    const seed = []
    for (let y = 0; y < 3; y++)
      for (let z = -1.02; z <= 1.02; z += 0.135)
        for (let x = -1.02; x <= 1.02; x += 0.135) seed.push(x, 0.1 + y * 0.132, z, 1)
    let resolveSample, rejectSample
    const solver = await module.createPond(
      new Float32Array(seed),
      banks,
      (_density, positions) => {
        resolveSample?.(positions.slice())
      },
      error => rejectSample?.(error),
      true,
      layout,
      1,
    )
    if (!solver) throw Error('WebGPU unavailable for contact test')
    const caps = new Float32Array(module.MAX_WATER_BODIES * module.WATER_CONTACT_STRIDE)
    const dt = 1 / 30
    async function run(limb, alongZ = false) {
      solver.reset()
      const pose = lab.ragdoll.parts.get(limb)
      const axis = pose?.waterAxis
      let previous
      const samples = []
      for (let i = 0; i < 28; i++) {
        const contact = !!pose && i >= 9 && i <= 19
        const f = (i - 9) / 10
        const x = -0.72 + f * 1.38
        const y = 0.58 - 0.41 * Math.sin(Math.PI * Math.min(1, Math.max(0, f)))
        const center = alongZ ? [0, y, x] : [x, y, 0]
        const endpoints = [
          center[0] - (axis?.x || 0),
          center[1] - (axis?.y || 0),
          center[2] - (axis?.z || 0),
          pose?.waterRadius || 0,
          center[0] + (axis?.x || 0),
          center[1] + (axis?.y || 0),
          center[2] + (axis?.z || 0),
          0,
        ]
        caps.set(endpoints, 0)
        caps.set(previous ?? endpoints, 8)
        caps[19] = caps[23] = 1
        const core = pose?.waterBox
        if (core) core.toArray(caps, 24)
        caps[27] = core ? core.length() + pose.waterRadius : 0
        caps[28] = caps[29] = (core?.y ?? 0) + (pose?.waterRadius ?? 0)
        previous = endpoints
        const sample = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(Error('water GPU readback timed out')), 4000)
          resolveSample = p => {
            clearTimeout(timer)
            resolve(p)
          }
          rejectSample = e => {
            clearTimeout(timer)
            reject(e)
          }
          if (!solver.advance(dt, caps, contact ? 1 : 0, dt, 30, dt, 30, undefined, module.WATER_CONTACT_STRIDE))
            reject(Error('no solver progress'))
        })
        if (!sample.every(Number.isFinite)) throw Error('nonfinite MLS-MPM positions')
        samples.push(sample)
      }
      return samples
    }
    function differing(a, b) {
      let count = 0,
        peak = 0
      for (let i = 0; i < a.length; i += 4) {
        const d = Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2])
        if (d > 0.1) count++
        peak = Math.max(peak, a[i + 1] - b[i + 1])
      }
      return { count, peak }
    }
    try {
      const baseline = await run('')
      const contact = {}
      for (const name of ['leftHand', 'rightHand', 'leftFoot', 'rightFoot', 'head', 'chest']) {
        const samples = await run(name)
        const before = differing(samples[7], baseline[7])
        const during = differing(samples[17], baseline[17])
        const after = differing(samples[26], baseline[26])
        if (before.count !== 0 || during.count < 8 || after.count < 8)
          throw Error(JSON.stringify({ name, before, during, after }))
        contact[name] = { movedDuring: during.count, movedAfter: after.count, peakRise: Number(during.peak.toFixed(3)) }
      }
      const rotated = await run('head', true)
      const z = differing(rotated[17], baseline[17])
      const x = contact.head.movedDuring
      if (Math.abs(z.count - x) / Math.max(x, z.count) > 0.2)
        throw Error(JSON.stringify({ message: 'x/z contact response differs', x, z }))
      return { particles: seed.length / 4, contact, axisCheck: { x, z: z.count } }
    } finally {
      solver.dispose()
    }
  })
