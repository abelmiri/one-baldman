// Test the live ocean render in Chrome with WebGPU, not just the swim state.
async page => {
  await page.reload()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click()
  await page.locator('.game-loading').waitFor({ state: 'detached' })
  const data = await page.evaluate(async () => {
    const T = await import('/tests/helpers/three.js')
    const lab = (await import('/tests/helpers/game.js')).currentGame()
    cancelAnimationFrame(lab.raf)
    lab.raf = 0
    lab.invalidate = () => {}
    // Do not teleport a soft body by its anchors; the cape is not under test.
    if (lab.cloth) lab.world.removeSoftBody(lab.cloth)
    lab.cloth = lab.capeMotion = null
    if (lab.clothMesh) lab.clothMesh.visible = false
    lab.city.stepTraffic = () => {}
    const { ragdoll: h, city, camera, renderer } = lab
    const ocean = city.cityWater
    const at = k => new T.Vector3().copy(h.parts.get(k).body.translation())
    const assert = (ok, m) => {
      if (!ok) throw Error(m)
    }
    const point = new T.Vector3(510, 0, 0)
    point.y = city.oceanWaterHeight(point) + 0.16
    const delta = point.clone().sub(at('pelvis'))
    for (const { body } of h.parts.values())
      body.setTranslation(new T.Vector3().copy(body.translation()).add(delta), true)
    h.supportTarget.copy(point)
    const raft = () => new Promise(r => requestAnimationFrame(r))
    const frame = async () => {
      await raft()
      lab.step()
      lab.step()
      h.sync(1)
      const p = at('pelvis')
      camera.position.copy(p).add(new T.Vector3(0, 3.4, -5.6))
      camera.lookAt(p.clone().add(new T.Vector3(0, 0.65, 1.2)))
      camera.updateMatrixWorld()
      city.update(lab.elapsed)
      city.updatePond(1 / 60, camera.position, h.parts, false, h.isSwimming)
    }
    for (let i = 0; i < 110; i++) await frame()
    const pond = ocean.volume
    assert(pond?.kind === 'ocean' && pond.state === 'volumetric', 'Ocean GPU not awake: ' + pond?.state)
    assert(
      pond.surface.visible && ocean.ocean.material.uniforms.replaceSeaPatch.value,
      'Opaque sea was not replaced locally',
    )
    assert(h.flightState === 'swimming', 'Swimming did not start')
    const initialCenter = pond.center.clone()
    const before = pond.texture.version
    const crests = { min: 0, max: 0 }
    lab.keys.add('KeyW')
    let splash = 0
    for (let i = 0; i < 155; i++) {
      await frame()
      splash = Math.max(splash, pond.pointCount)
      if (i % 6 !== 0 || !pond.surface.visible) continue
      const p = at('pelvis')
      for (let z = -3; z <= 3; z += 0.35)
        for (let x = -3; x <= 3; x += 0.35) {
          const d = pond.surfaceY(p.x - pond.center.x + x, p.z - pond.center.z + z) - pond.depth
          crests.min = Math.min(crests.min, d)
          crests.max = Math.max(crests.max, d)
        }
    }
    lab.keys.delete('KeyW')
    assert(pond.texture.version > before + 25, 'Water snapshots stalled')
    assert(pond.center.distanceTo(initialCenter) > 3, 'Swimming did not scroll the simulation window')
    assert(crests.max > 0.035 && crests.min < -0.035, 'Missing signed wave heights: ' + JSON.stringify(crests))
    const pixels = () => {
      renderer.render(lab.scene, camera)
      const gl = renderer.getContext()
      const bytes = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4)
      gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, bytes)
      return bytes
    }
    // Freeze everything but the density input. Comparing the exact game render
    // against a level sea isolates visible surface waves from moving body, time or camera.
    const actual = pixels()
    const heightTexture = pond.oceanHeights
    const heights = heightTexture.image.data,
      saved = heights.slice()
    heights.fill(127)
    heightTexture.needsUpdate = true
    const flat = pixels()
    heights.set(saved)
    heightTexture.needsUpdate = true
    pixels()
    let changed = 0,
      maxDelta = 0
    for (let p = 0; p < flat.length; p += 4) {
      const d = Math.max(
        Math.abs(actual[p] - flat[p]),
        Math.abs(actual[p + 1] - flat[p + 1]),
        Math.abs(actual[p + 2] - flat[p + 2]),
      )
      if (d > 9) changed++
      maxDelta = Math.max(maxDelta, d)
    }
    assert(
      changed > 120 && maxDelta > 20,
      'Surface waves did not change rendered sea pixels ' + JSON.stringify({ changed, maxDelta, crests, splash }),
    )
    return { crests, changed, maxDelta, splash, textureUpdates: pond.texture.version - before }
  })
  if (errors.length) throw Error(errors.join('\n'))
  return data
}
