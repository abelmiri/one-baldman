// Real swim poses, from rest and without any impact. Replay the same body
// poses twice to isolate the effect of continuous swimming pressure.
async page => {
  await page.reload()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click()
  await page.locator('.game-loading').waitFor({ state: 'detached' })
  const result = await page.evaluate(async () => {
    const T = await import('/tests/helpers/three.js')
    const lab = (await import('/tests/helpers/game.js')).currentGame(),
      { ragdoll, city, camera, renderer } = lab
    const assert = (ok, msg) => {
      if (!ok) throw Error(msg)
    }
    cancelAnimationFrame(lab.raf)
    lab.raf = 0
    lab.invalidate = () => {}
    if (lab.cloth) lab.world.removeSoftBody(lab.cloth)
    lab.cloth = lab.capeMotion = null
    if (lab.clothMesh) lab.clothMesh.visible = false
    lab.city.stepTraffic = () => {}
    lab.settings.wind = 0
    const pelvis = ragdoll.parts.get('pelvis').body
    const origin = new T.Vector3(515, 0, 0)
    const sea = city.oceanWaterHeight(origin)
    origin.y = sea - 0.77
    const offset = origin.clone().sub(pelvis.translation())
    for (const { body } of ragdoll.parts.values())
      body.setTranslation(new T.Vector3().copy(body.translation()).add(offset), true)
    ragdoll.supportTarget.copy(origin)
    ragdoll.enterSwim()
    const point = new T.Vector3()
    const aim = p => {
      camera.position.copy(p).add(new T.Vector3(2.7, 3.3, -6.1))
      camera.lookAt(new T.Vector3(p.x + 2.7, sea + 0.34, p.z + 2.5))
      camera.updateMatrixWorld()
    }
    aim(origin)
    const step = () => {
      lab.step()
      lab.step()
    }
    for (let i = 0; i < 105; i++) step()
    assert(
      ragdoll.flightState === 'swimming' && Math.abs(pelvis.translation().y - sea + 0.8) < 0.2,
      'Did not start already afloat',
    )
    const pausePos = new T.Vector3().copy(pelvis.translation())
    const poses = Array.from(ragdoll.parts, ([id, part]) => {
      const p = new T.Vector3(),
        q = new T.Quaternion()
      return [id, { ...part, body: { translation: () => p, rotation: () => q }, p, q }]
    })
    const records = []
    const capture = () =>
      records.push(
        Array.from(ragdoll.parts.values(), ({ body }) => {
          const p = body.translation(),
            q = body.rotation()
          return [p.x, p.y, p.z, q.x, q.y, q.z, q.w]
        }),
      )
    for (let i = 0; i < 79; i++) {
      step()
      capture()
    }
    lab.keys.add('KeyW')
    for (let i = 0; i < 155; i++) {
      step()
      capture()
    }
    lab.keys.delete('KeyW')
    const travel = pelvis.translation().z - pausePos.z
    assert(travel > 4, 'Hero did not move by swimming')
    const parts = new Map(poses)
    const nextDraw = () => new Promise(resolve => requestAnimationFrame(resolve))
    const replay = async coupling => {
      city.cityWater.reset()
      let pond,
        strokeCount = 0,
        peak = 0,
        trough = 0,
        energy = 0,
        seen = 0,
        idle = 0
      for (let f = 0; f < records.length; f++) {
        await nextDraw()
        const data = records[f]
        poses.forEach(([, part], i) => {
          const [x, y, z, qx, qy, qz, qw] = data[i]
          part.p.set(x, y, z)
          part.q.set(qx, qy, qz, qw)
        })
        const p = parts.get('pelvis').p
        aim(p)
        city.updatePond(1 / 60, camera.position, parts, false, coupling)
        pond = city.cityWater.volume
        if (pond?.state !== 'volumetric') continue
        for (let i = 0; i < pond.bodyCount; i++) if (pond.capsuleData[i * pond.contactStride + 30] > 0) strokeCount++
        if (f < 55 || f % 4 !== 0) continue
        const actorX = p.x - pond.center.x,
          actorZ = p.z - pond.center.z
        for (let z = -4; z <= -1; z += 0.4)
          for (let x = -2; x <= 2; x += 0.4) {
            const shift = pond.surfaceY(actorX + x, actorZ + z) - pond.depth
            if (f < 78) idle = Math.max(idle, Math.abs(shift))
            if (f < 108) continue
            peak = Math.max(peak, shift)
            trough = Math.min(trough, shift)
            energy += shift * shift
            seen++
          }
      }
      assert(pond?.state === 'volumetric' && seen > 400, 'Ocean solver was not active during swimming')
      return { peak, trough, rms: Math.sqrt(energy / seen), idle, strokeCount }
    }
    const baseline = await replay(false),
      active = await replay(true)
    assert(baseline.strokeCount === 0 && active.strokeCount > 300, 'Separate swim pressure was not passed to the GPU')
    assert(
      active.peak - active.trough > 0.1 && active.rms > baseline.rms * 1.22,
      'No useful visible wake from strokes ' + JSON.stringify({ baseline, active }),
    )
    ragdoll.sync(1)
    const pond = city.cityWater.volume
    const image = () => {
      renderer.render(lab.scene, camera)
      const gl = renderer.getContext(),
        b = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4)
      gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, b)
      return b
    }
    const original = image()
    const tex = pond.oceanHeights
    tex.image.data.fill(127)
    tex.needsUpdate = true
    const flat = image()
    let pixels = 0
    for (let i = 0; i < flat.length; i += 4)
      if (
        Math.abs(flat[i] - original[i]) +
          Math.abs(flat[i + 1] - original[i + 1]) +
          Math.abs(flat[i + 2] - original[i + 2]) >
        21
      )
        pixels++
    assert(pixels > 300, 'Wake did not make a visible difference in the game')
    return { travel, baseline, active, pixels, neverFell: true }
  })
  if (errors.length) throw Error(errors.join('\n'))
  return result
}
