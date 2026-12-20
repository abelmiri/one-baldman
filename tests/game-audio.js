// Run with: playwright-cli run-code --filename tests/game-audio.js
async page => {
  await page.reload()
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click()
  await page.locator('.game-loading').waitFor({ state: 'detached' })
  const initial = await page.evaluate(async () => {
    window.__audioLab = (await import('/tests/helpers/game.js')).currentGame()
    return !window.__audioLab.audio.context
  })
  if (!initial) throw Error('Audio context created before user interaction')
  await page.keyboard.down('f')
  await page.waitForFunction(() => window.__audioLab.heatVision.group.visible)
  await page.keyboard.up('f')
  const result = await page.evaluate(async () => {
    const lab = window.__audioLab,
      audio = lab.audio,
      context = audio.context
    const assert = (condition, message) => {
      if (!condition) throw Error(message)
    }
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
    const analyser = context.createAnalyser()
    analyser.fftSize = 2048
    const samples = new Float32Array(analyser.fftSize)
    const rms = () => {
      analyser.getFloatTimeDomainData(samples)
      return Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length)
    }
    assert(context.state === 'running', 'Gesture did not unlock playback')
    cancelAnimationFrame(lab.raf)
    audio.compressor.disconnect()
    audio.compressor.connect(analyser).connect(context.destination)
    try {
      audio.update(true, true, false, false, 0)
      await wait(200)
      const laser = rms()
      assert(laser > 0.001, 'Laser has no audible output')
      audio.update(true, true, true, false, 0)
      await wait(200)
      assert(audio.laser.filter.frequency.value > 2000, 'Surface hit does not change laser timbre')
      audio.stop()
      audio.update(true, false, false, true, 0)
      await wait(400)
      const hover = rms()
      audio.update(true, false, false, true, 110)
      await wait(500)
      const flight = rms()
      assert(hover > 0.0001 && flight > hover * 2, 'Flight wind does not respond to speed')
      audio.stop()
      audio.update(true, false, false, false, 0)
      audio.update(true, false, false, false, 0, 0.15)
      await wait(400)
      const far = rms()
      audio.update(true, false, false, false, 0, 0.95)
      await wait(400)
      const near = rms()
      assert(far > 0.0001 && near > far * 3, 'Collapse rumble did not increase on approach')
      audio.stop()
      audio.update(true, false, false, false, 0)
      const basin = lab.city.cityWater.basins.find(b => b.kind === 'fountain')
      const listen = async distance => {
        const listener = basin.center.clone()
        listener.x += distance
        audio.update(true, false, false, false, 0, 0, lab.city.fountainDistance(listener))
        await wait(450)
        return rms()
      }
      const fountainFar = await listen(23)
      const fountainNear = await listen(4)
      assert(fountainFar > 0.0001 && fountainNear > fountainFar * 3, 'Fountain did not grow louder on approach')
      assert(!audio.voices.size, 'Fountain used up impact voices')
      lab.city.jets.visible = false
      const destroyed = await listen(4)
      lab.city.jets.visible = true
      assert(destroyed < fountainNear * 0.03, 'Destroyed fountain still audible')
      audio.stop()
      audio.update(true, false, false, false, 0)
      const point = { x: 0, y: 0, z: 0 },
        right = { x: 1, y: 0, z: 0 }
      const hero = lab.ragdoll,
        foot = hero.feet[0]
      const contact = lab.city.parkPond.center.clone()
      contact.y += 0.23
      hero.parts.get('leftFoot').mesh.position.copy(contact)
      lab.waterSounds(hero)
      await wait(60)
      const entry = rms()
      assert(entry > 0.001 && audio.voices.size === 1, 'Water entry sound missing')
      await wait(1030)
      lab.waterSounds(hero)
      assert(!audio.voices.size, 'Standing in water repeated the splash')
      foot.position.copy(contact)
      foot.state = 'swing'
      lab.waterSounds(hero)
      foot.state = 'stance'
      lab.waterSounds(hero)
      await wait(55)
      const wade = rms()
      assert(wade > 0.001 && audio.voices.size === 1, 'Wet step missing')
      await wait(500)
      foot.position.set(0, 0, 0)
      foot.state = 'swing'
      lab.waterSounds(hero)
      foot.state = 'stance'
      lab.waterSounds(hero)
      assert(!audio.voices.size, 'Dry foot played water sound')
      lab.camera.position.copy(contact).y += 4
      lab.playImpact(contact, 21, true)
      lab.playImpact(contact, 21)
      await wait(55)
      const splash = rms()
      assert(splash > 0.001 && audio.voices.size === 1, 'Wet impacts missing or duplicated')
      assert(Number.isFinite(audio.lastSplash), 'Expected water')
      assert(audio.lastDebris === -Infinity && audio.lastImpact === -Infinity, 'Wet impact played a dry crash')
      audio.stop()
      audio.update(true, false, false, false, 0)
      audio.impact(point, 30, point, right)
      audio.impact(point, 4, point, right, true)
      await wait(40)
      const crash = rms()
      assert(crash > 0.005 && audio.voices.size === 2, 'Crash/debris sound missing')
      for (let i = 0; i < 100; i++) audio.impact(point, 30, point, right)
      assert(audio.voices.size === 2, 'Duplicate contacts flooded audio')
      await wait(700)
      assert(audio.voices.size === 0, 'Finished impact voices leaked')
      assert(Math.abs(audio.destructionBuffer?.duration - 16) < 0.001, 'Destruction samples missing')
      const drop = width => audio.impact(point, 32, point, right, false, width)
      drop(22)
      drop(22)
      assert(audio.voices.size === 1, 'Duplicate collapse impacts')
      const large = [...audio.voices][0].sources[0]
      const first = audio.lastCrashIndex
      assert(large.buffer === audio.destructionBuffer, 'Collapse used a generic impact')
      await wait(300)
      assert(rms() > 0.001, 'Missing rubble tail')
      drop(3)
      const small = [...audio.voices][1].sources[0]
      assert(first !== audio.lastCrashIndex, 'Repeated the same crash')
      assert(large.playbackRate.value < small.playbackRate.value, 'Large slab should sound deeper')
      audio.stop()
      audio.update(true, false, false, false, 0)
      audio.impact({ x: 1000, y: 0, z: 0 }, 30, point, right)
      assert(audio.voices.size === 0, 'Distant impact should be culled')
      audio.update(true, true, false, true, 110, 1, 4)
      audio.setMuted(true)
      await wait(100)
      assert(rms() < 0.00001, 'Mute left audible output')
      audio.setMuted(false)
      audio.update(true, true, false, true, 110, 1, 4)
      audio.update(false, false, false, false, 0)
      await wait(100)
      assert(rms() < 0.00001 && !audio.voices.size, 'Pause left audible output')
      audio.update(true, true, false, true, 110, 1, 4)
      lab.reset()
      assert(
        audio.laser.gain.gain.value === 0 && audio.flight.gain.gain.value === 0 && audio.collapse.gain.gain.value === 0,
        'Reset left loop sounds',
      )
      return {
        fountainFar,
        fountainNear,
        entry,
        wade,
        splash,
        near,
        far,
        laser,
        hover,
        flight,
        crash,
        gestureUnlock: true,
        boundedVoices: true,
        mute: true,
        pause: true,
        reset: true,
      }
    } finally {
      audio.stop()
      audio.compressor.disconnect()
      analyser.disconnect()
      audio.compressor.connect(context.destination)
      lab.previousTime = 0
      lab.raf = requestAnimationFrame(lab.frame)
    }
  })
  await page.getByRole('button', { name: 'باز کردن منوی بازی' }).click()
  await page.getByText('تنظیمات', { exact: true }).click()
  const sound = page.getByRole('switch', { name: 'صدای بازی' })
  await sound.click()
  if ((await sound.getAttribute('aria-checked')) !== 'false') throw Error('Mute switch did not turn off')
  await sound.click()
  if ((await sound.getAttribute('aria-checked')) !== 'true') throw Error('Mute switch did not turn on')
  await page.evaluate(async () => {
    const { GameAudio } = await import('/src/game/GameAudio.ts')
    window.__audioFixture = new GameAudio()
  })
  await page.keyboard.press('Shift')
  await page.evaluate(async () => {
    const fixture = window.__audioFixture,
      context = fixture.context
    if (!context) throw Error('Fixture failed to unlock')
    fixture.dispose()
    await new Promise(resolve => setTimeout(resolve, 30))
    if (context.state !== 'closed') throw Error('Disposed context leaked')
    delete window.__audioFixture
    delete window.__audioLab
  })
  return { passed: true, ...result, menuSwitch: true, disposal: true }
}
