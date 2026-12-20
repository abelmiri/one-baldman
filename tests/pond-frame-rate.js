// Run after tests/park-pond.js, on the same Vite game page.
// Counts real texture uploads and renderer calls from the game's own RAF.
async page =>
  page.evaluate(async () => {
    const { lab, pond } = window.inspectParkWater
    const renderer = lab.renderer
    const originalRender = renderer.render
    let displayFrames = 0
    renderer.render = (...args) => {
      displayFrames++
      return originalRender.apply(renderer, args)
    }
    delete lab.step
    delete lab.city.destruction.updateDebris
    cancelAnimationFrame(lab.raf)
    lab.raf = 0
    lab.settings.playing = true
    lab.previousTime = 0
    lab.invalidate()
    const raf = () => new Promise(resolve => requestAnimationFrame(resolve))
    const sample = async (target, seconds) => {
      pond.surfaceHz = target
      await new Promise(resolve => setTimeout(resolve, 550))
      const from = performance.now(),
        ticks = pond.solver.ticks,
        starts = displayFrames,
        first = pond.texture.version
      let pulse = 0,
        last = from
      while (last - from < seconds * 1000) {
        last = await raf()
        pulse++
      }
      const elapsed = (last - from) / 1000
      if (pond.state !== 'volumetric') throw Error('left the active pond during the test')
      return {
        displayHz: (displayFrames - starts) / elapsed,
        uploadHz: (pond.texture.version - first) / elapsed,
        rafHz: pulse / elapsed,
        tickHz: (pond.solver.ticks - ticks) / elapsed,
        elapsed,
      }
    }
    const nominal = pond.surfaceHz
    try {
      const old = await sample(20, 3)
      const current = await sample(nominal, 5)
      const expected = Math.min(nominal, current.displayHz)
      if (nominal !== 120 || current.uploadHz < expected * 0.95 || current.uploadHz < old.uploadHz * 2.6)
        throw Error(JSON.stringify({ old, current, nominal }))
      return { old, current, nominal, canvas: [renderer.domElement.width, renderer.domElement.height] }
    } finally {
      renderer.render = originalRender
      pond.surfaceHz = nominal
      lab.settings.playing = false
      cancelAnimationFrame(lab.raf)
      lab.raf = 0
    }
  })
