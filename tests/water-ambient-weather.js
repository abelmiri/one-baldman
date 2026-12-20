// Run after tests/park-pond.js in the same Chrome page.
async page =>
  page.evaluate(async () => {
    const { lab, pond } = window.inspectParkWater
    const { city, camera, renderer } = lab
    const assert = (ok, message) => {
      if (!ok) throw Error(message)
    }
    const weather = city.waterWeather
    const { waterWindA: A } = weather.uniforms
    const vector = A.value
    const center = pond.center.clone()
    let time = 0
    const run = (wind, angle, frames = 80) => {
      for (let i = 0; i < frames; i++) {
        city.setWaterWeather(time, wind, angle, center)
        time += 1 / 60
      }
    }
    for (const mesh of [pond.surface, city.cityWater.ocean, ...city.cityWater.basins.map(b => b.fallback)])
      assert(mesh.material.uniforms.waterWindA === A, 'Water materials do not share the same wind state')
    const savedRibbons = lab.windEffect.mesh.visible
    lab.windEffect.mesh.visible = false
    try {
      const render = () => {
        renderer.render(lab.scene, camera)
        const gl = renderer.getContext()
        const bytes = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4)
        gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, bytes)
        return bytes
      }
      run(0, 0)
      const calm = render()
      assert(vector.w < 0.0001, 'Calm air still ripples')
      run(6, 0)
      const low = vector.w
      const first = vector.z
      run(6, 0, 1)
      assert(Math.sin(vector.z - first) < 0, 'Waves do not travel in the configured wind direction')
      run(27, 0)
      const strong = vector.w
      const east = render()
      assert(
        strong > low * 1.85 && vector.x > 2.5 && Math.abs(vector.y) < 0.02,
        'Wind strength or east direction wrong',
      )
      run(27, 90, 120)
      const north = render()
      assert(vector.y > 2.5 && Math.abs(vector.x) < 0.02, 'Turning the wind did not turn the waves')
      let windPixels = 0,
        turnPixels = 0
      for (let i = 0; i < calm.length; i += 4) {
        if (Math.abs(calm[i] - east[i]) + Math.abs(calm[i + 1] - east[i + 1]) + Math.abs(calm[i + 2] - east[i + 2]) > 9)
          windPixels++
        if (
          Math.abs(north[i] - east[i]) + Math.abs(north[i + 1] - east[i + 1]) + Math.abs(north[i + 2] - east[i + 2]) >
          9
        )
          turnPixels++
      }
      assert(windPixels > 70 && turnPixels > 70, 'Changing weather did not visibly change the water')
      const prior = city.setWaterWeather,
        direction = lab.settings.windDirection,
        speed = lab.settings.wind
      let activeInput
      city.setWaterWeather = (t, w, a, p) => {
        activeInput = [t, w, a]
        prior.call(city, t, w, a, p)
      }
      try {
        lab.settings.wind = 19
        lab.settings.windDirection = 233
        lab.renderDirty = true
        lab.frame(performance.now())
        assert(activeInput?.[1] > 0 && activeInput[2] === 233, 'Live game settings did not reach the water')
      } finally {
        city.setWaterWeather = prior
        lab.settings.windDirection = direction
        lab.settings.wind = speed
        cancelAnimationFrame(lab.raf)
        lab.raf = 0
      }
      return { noWindRipples: true, low, strong, windPixels, turnPixels, usesLiveSettings: true }
    } finally {
      lab.windEffect.mesh.visible = savedRibbons
    }
  })
