// Fixed 640 x 360 effects-only workload. Pixel readback waits for the GPU.
// Compare medians on the same hardware, not against an absolute time limit.
async page => {
  await page.reload()
  return page.evaluate(async () => {
    const T = await import('/tests/helpers/three.js')
    const { ImpactDust } = await import('/src/game/effects/ImpactDust.ts')
    const { ImpactFlash } = await import('/src/game/effects/ImpactFlash.ts')
    const scene = new T.Scene(),
      camera = new T.PerspectiveCamera(42, 16 / 9, 0.1, 1600)
    const renderer = new T.WebGLRenderer(),
      gl = renderer.getContext()
    renderer.toneMapping = T.ACESFilmicToneMapping
    renderer.toneMappingExposure = 0.95
    renderer.setSize(640, 360)
    const dust = new ImpactDust(scene),
      flash = new ImpactFlash(scene)
    const previous = Math.random
    let seed = 164
    Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    try {
      camera.position.set(0, 15, 110)
      camera.lookAt(0, 9, 0)
      camera.updateMatrixWorld()
      const pixels = new Uint8Array(4)
      for (let i = 0; i < 24; i++) {
        dust.collapse(new T.Vector3(), 24, 40)
        dust.step(1 / 60)
      }
      const draw = i => {
        dust.step(1 / 120)
        dust.step(1 / 120)
        dust.render(camera)
        flash.update(0.45, i / 30, 16 / 9, 0.35, i / 60)
        renderer.render(scene, camera)
        gl.readPixels(320, 180, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
      }
      for (let i = 0; i < 5; i++) draw(i)
      const times = [],
        counts = []
      for (let i = 0; i < 24; i++) {
        const start = performance.now()
        draw(i)
        times.push(performance.now() - start)
        counts.push(dust.mesh.count)
      }
      if (renderer.info.programs.some(program => program.diagnostics?.runnable === false))
        throw Error('Effect shader failed')
      const draws = renderer.info.render.calls
      if (draws !== 2 || !counts.every(n => n > 12 && n <= 36)) throw Error('Unexpected burst or draw count')
      if (!pixels[0]) throw Error('Empty frame')
      dust.clear()
      flash.update(1, 1, 16 / 9)
      dust.burst(new T.Vector3(0, 15, 140), T.Object3D.DEFAULT_UP, 10)
      dust.step(0.1)
      dust.render(camera)
      if (dust.mesh.visible || flash.mesh.visible) throw Error('Hidden effects are still drawn')
      camera.lookAt(0, 15, 140)
      camera.updateMatrixWorld()
      dust.render(camera)
      if (!dust.mesh.count) throw Error('Off-screen particles stopped simulating')
      dust.step(2)
      dust.render(camera)
      if (dust.mesh.visible || dust.mesh.count) throw Error('Expired particles survived')
      const ext = gl.getExtension('WEBGL_debug_renderer_info')
      return {
        gpu: ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL),
        ms: times.sort((a, b) => a - b)[12],
        count: counts[12],
        draws,
        pixel: [...pixels],
      }
    } finally {
      Math.random = previous
      dust.dispose()
      flash.dispose()
      renderer.dispose()
    }
  })
}
