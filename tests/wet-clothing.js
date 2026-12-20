// Run on the Vite game page. Use a fixed waterline across the posed garment.
async page => {
  await page.reload()
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click()
  await page.locator('.game-loading').waitFor({ state: 'detached' })
  return page.evaluate(async () => {
    const lab = (await import('/tests/helpers/game.js')).currentGame()
    cancelAnimationFrame(lab.raf)
    const { ragdoll, renderer, camera, scene, city } = lab
    const clothing = ragdoll.appearance.clothing
    const body = ragdoll.parts.get('chest').mesh.getObjectByName('hero-body')
    const line = ragdoll.parts.get('pelvis').mesh.position.y
    const target = ragdoll.parts.get('pelvis').mesh.position.clone()
    camera.position.copy(target).addScalar(2.2)
    camera.lookAt(target)
    const render = time => {
      clothing.update(time, false, () => undefined)
      renderer.render(scene, camera)
      return renderer.domElement.toDataURL()
    }
    const dry = render(20)
    const t = performance.now()
    clothing.update(21, true, () => line)
    const ms = performance.now() - t
    const contact = body.geometry.getAttribute('wetAt').array
    const wet = contact.filter(t => t === 21).length
    if (!wet || wet === contact.length) throw Error('Expected partial immersion')
    const soaked = render(21)
    if (soaked === dry || render(27) !== soaked || render(30) === dry || render(31) !== dry)
      throw Error('Unexpected drying curve')
    const { ISLAND_HALF, CITY_SCALE } = await import('/src/game/world/cityLayout.ts')
    const edge = ISLAND_HALF * CITY_SCALE
    const guards = city.obstacles.filter(o => o.half.y === 40 * CITY_SCALE)
    for (const axis of ['x', 'z'])
      for (const sign of [-1, 1]) {
        const wall = Math.max(...guards.map(o => sign * o.center[axis])) - 0.35 * CITY_SCALE
        if (Math.abs(wall - edge - 6) > 0.05) throw Error('Incorrect coast guard distance')
      }
    const pond = city.parkPond
    const sample = pond.center.clone()
    sample.y += 1
    if (pond.state !== 'volumetric' && pond.contactHeight(sample) !== pond.fallback.position.y)
      throw Error('Fallback waterline does not match the visible plane')
    const gait = ragdoll.animation.gait
    const advance = depth => {
      lab.waterSurface = () => (depth ? ragdoll.groundHeight + depth : undefined)
      for (let i = 0; i < 60; i++) lab.step()
      return gait.wading
    }
    const shallow = advance(0.35),
      deep = advance(0.9),
      dryAgain = advance(0)
    if (!(shallow > 0.15 && deep > 0.85 && dryAgain < 0.05)) throw Error('Wading did not follow depth')
    return { wet, total: contact.length, ms, guards: guards.length, shallow, deep, dryAgain }
  })
}
