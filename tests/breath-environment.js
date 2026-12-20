// Run on the Vite origin with playwright-cli run-code --filename tests/breath-environment.js
async page => {
  await page.reload()
  return page.evaluate(async () => {
    const T = await import('/tests/helpers/three.js')
    const { BreathField, BLOW_RANGE } = await import('/src/game/effects/BlowEffect.ts')
    const { ImpactDust } = await import('/src/game/effects/ImpactDust.ts')
    const assert = (ok, message) => {
      if (!ok) throw Error(message)
    }
    const breath = new BreathField(),
      scene = new T.Scene()
    const dust = new ImpactDust(scene, breath)
    breath.direction.set(0, 0, -1)
    breath.update(0.15, true)
    dust.burst(new T.Vector3(0, 0, -20), T.Object3D.DEFAULT_UP, 9)
    const samples = dust.particles.slice(0, 4)
    samples.forEach((p, i) => {
      p.position.set([0, 3, 10, 0][i], 0, i === 3 ? 10 : -20)
      p.velocity.setScalar(0)
      p.lifetime = p.size = 1
    })
    dust.collapse(new T.Vector3(0, 0, -30), 5, 32)
    for (let i = 0; i < 9; i++) dust.step(1 / 60)
    const [core, edge, outside, behind] = samples
    assert(core.age > edge.age && edge.age > outside.age && behind.age === outside.age, 'dust fade gradient')
    assert(core.position.z < edge.position.z && edge.position.z < -20 && outside.position.z === -20, 'dust drift')
    const layer = dust.clouds[0].layers[0]
    assert(layer.offset.z < 0 && layer.opacity > 0 && layer.opacity < 1, 'persistent dust was not dispersed')
    const { opacity } = layer,
      z = layer.offset.z
    breath.update(1 / 60, false)
    dust.step(1 / 60)
    assert(layer.opacity < opacity && layer.offset.z < z, 'drift stopped abruptly on release')
    const camera = new T.PerspectiveCamera(60, 1, 0.1, 200)
    const renderer = new T.WebGLRenderer()
    try {
      dust.render(camera)
      renderer.render(scene, camera)
      assert(
        renderer.info.programs.every(p => p.diagnostics?.runnable !== false),
        'dust shader failed',
      )
    } finally {
      dust.dispose()
      renderer.dispose()
    }

    const m = await import('/water-shared/pond-compute.mjs')
    const layout = m.pondLayout(3, 3)
    const seed = m.seedPond(layout, (x, z) => Math.max(Math.abs(x), Math.abs(z)) < 2.8)
    const bank = new Float32Array(layout.bank[0] * layout.bank[1] * 4)
    for (let i = 0; i < bank.length; i += 4) bank[i] = 1
    async function surface(direction) {
      let ready, fail
      const solver = await m.createPond(
        seed,
        bank,
        (_, pts) => ready(pts.slice()),
        e => fail(e),
        true,
        layout,
        2,
      )
      assert(solver, 'WebGPU unavailable')
      try {
        const wind = new Float32Array([0, 5, 0, BLOW_RANGE, 0, direction, 0, layout.depth])
        let points
        for (let frame = 0; frame < 8; frame++) {
          points = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(Error('GPU timeout')), 3500)
            ready = p => {
              clearTimeout(timer)
              resolve(p)
            }
            fail = reject
            solver.advance(1 / 30, null, 0, 1 / 30, 30, 1 / 30, 30, frame >= 5 ? wind : undefined)
          })
        }
        let y = 0,
          n = 0
        for (let i = 0; i < seed.length; i += 4) {
          if (seed[i + 1] > 0.9 && Math.hypot(seed[i], seed[i + 2]) < 0.8) {
            y += points[i + 1]
            n++
          }
        }
        return y / n
      } finally {
        solver.dispose()
      }
    }
    const away = await surface(1),
      down = await surface(-1)
    assert(down < away - 0.04, JSON.stringify({ away, down }))
    return { away, down, dust: true }
  })
}
