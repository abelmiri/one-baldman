async page => {
  const baseURL = new URL(page.url()).origin
  const browser = page.context().browser()
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  })
  try {
    const mobile = await context.newPage()
    const errors = []
    mobile.on('pageerror', error => errors.push(error.message))
    const assert = (condition, message) => {
      if (!condition) throw Error(message)
    }
    let releaseEngine
    await mobile.route('**/src/game/ClothLab.ts*', async route => {
      await new Promise(resolve => (releaseEngine = resolve))
      await route.continue()
    })
    await mobile.goto(baseURL, { waitUntil: 'domcontentloaded' })
    await mobile.getByRole('heading', { name: 'کچل‌من', exact: true }).waitFor()
    const cover = mobile.locator('.start-art img')
    await cover.evaluate(image => image.decode())
    assert(await cover.isVisible(), 'start artwork missing')
    assert(
      !releaseEngine && (await mobile.locator('.scene-canvas').count()) === 0,
      'engine initialized on the title screen',
    )
    await mobile.getByRole('button', { name: 'شروع بازی', exact: true }).tap()
    await mobile.getByRole('button', { name: 'در حال آماده‌سازی شهر…', exact: true }).waitFor()
    const deadline = Date.now() + 10000
    while (!releaseEngine) {
      if (Date.now() > deadline) throw Error('engine module request was not intercepted')
      await mobile.waitForTimeout(20)
    }
    releaseEngine()
    await mobile.locator('.game-loading').waitFor({ state: 'detached' })
    await mobile.evaluate(async () => {
      window.uiLab = (await import('/tests/helpers/game.js')).currentGame()
    })
    assert(await mobile.evaluate(() => matchMedia('(pointer:coarse)').matches), 'touch media not enabled')
    await mobile.screenshot({ path: 'output/playwright/optimization-mobile.png' })
    const center = async locator => {
      const b = await locator.boundingBox()
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    }
    const flight = await center(mobile.getByRole('button', { name: 'برخاستن و صعود؛ نگه دارید' }))
    const forward = await center(mobile.getByRole('button', { name: 'حرکت به جلو', exact: true }))
    const sprint = await center(mobile.getByRole('button', { name: 'سرعت بیشتر؛ نگه دارید' }))
    const client = await context.newCDPSession(mobile)
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [
        { id: 1, ...flight },
        { id: 2, ...forward },
        { id: 3, ...sprint },
      ],
    })
    await mobile.waitForTimeout(150)
    const held = await mobile.evaluate(() => ({
      flight: uiLab.touchFlight,
      run: uiLab.touchRunning,
      forward: uiLab.touchDirections.has('forward'),
    }))
    assert(held.flight && held.run && held.forward, 'simultaneous touch controls failed: ' + JSON.stringify(held))
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    const released = await mobile.evaluate(
      () => !uiLab.touchFlight && !uiLab.touchRunning && uiLab.touchDirections.size === 0,
    )
    assert(released, 'touch controls remained held')
    const pad = await center(mobile.locator('.touch-movement'))
    const drag = (type, x, y) =>
      client.send('Input.dispatchTouchEvent', { type, touchPoints: [{ id: 6, x: pad.x + x, y: pad.y + y }] })
    await drag('touchStart', 0, 0)
    await drag('touchMove', 45, -45)
    await mobile.waitForFunction(() => uiLab.touchDirections.has('forward') && uiLab.touchDirections.has('right'))
    await drag('touchMove', -90, 0)
    await mobile.waitForFunction(() => uiLab.touchDirections.size === 1 && uiLab.touchDirections.has('left'))
    await client.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
    await mobile.waitForFunction(() => !uiLab.touchDirections.size)
    const laser = await center(mobile.getByRole('button', { name: 'لیزر چشم؛ نگه دارید' }))
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 4, ...laser }] })
    await mobile.waitForFunction(() => uiLab.touchLaser && uiLab.heatVision.group.visible)
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await mobile.waitForFunction(() => !uiLab.touchLaser && !uiLab.heatVision.group.visible)
    const descent = mobile.getByRole('button', { name: 'فرود؛ نگه دارید' })
    assert(await descent.isEnabled(), 'hover did not enable touch descent')
    const down = await center(descent)
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 5, ...down }] })
    await mobile.waitForFunction(() => uiLab.ragdoll.flightState === 'grounded')
    await mobile.waitForFunction(() => !uiLab.touchDescending)
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await mobile.getByRole('button', { name: 'رهاکردن بدن' }).click()
    await mobile.getByRole('button', { name: 'بازگشت کنترل' }).waitFor()
    assert(await mobile.evaluate(() => uiLab.ragdoll.isReleased), 'touch release failed')
    await mobile.getByRole('button', { name: 'بازگشت کنترل' }).click()
    await mobile.waitForFunction(() => !uiLab.ragdoll.isReleased)
    await mobile.getByRole('button', { name: 'باز کردن منوی بازی' }).click()
    assert(
      await mobile.evaluate(() => !uiLab.settings.playing && document.querySelector('.game-interface').inert),
      'menu did not pause/inert',
    )
    await mobile.screenshot({ path: 'output/playwright/optimization-menu.png' })
    await mobile.keyboard.press('Tab')
    assert(await mobile.evaluate(() => !!document.activeElement.closest('[role="dialog"]')), 'focus escaped menu')
    await mobile.getByText('تنظیمات', { exact: true }).click()
    await mobile.getByRole('switch', { name: 'حالت شب' }).click()
    await mobile.getByRole('button', { name: 'ادامهٔ بازی' }).click()
    await mobile.setViewportSize({ width: 844, height: 390 })
    await mobile.screenshot({ path: 'output/playwright/optimization-landscape.png' })
    const sizes = await mobile.locator('.touch-movement button').evaluateAll(buttons =>
      buttons.map(b => {
        const r = b.getBoundingClientRect()
        return { width: r.width, height: r.height, x: r.x, y: r.y }
      }),
    )
    assert(
      sizes.every(
        b => b.width >= 44 && b.height >= 44 && b.x >= 0 && b.y >= 0 && b.x + b.width <= 844 && b.y + b.height <= 390,
      ),
      'touch targets clipped',
    )
    await mobile.getByRole('button', { name: 'باز کردن نقشهٔ شهر' }).tap()
    const back = mobile.getByRole('button', { name: 'بازگشت به شخصیت' })
    await back.waitFor()
    assert(
      await mobile.evaluate(() => uiLab.cameraView === 'city' && !uiLab.touchFlight && !uiLab.touchDirections.size),
      'city view retained character input',
    )
    await back.tap()
    await mobile.getByRole('button', { name: 'باز کردن نقشهٔ شهر' }).waitFor()
    for (const [width, height] of [
      [320, 568],
      [568, 320],
      [768, 1024],
      [1180, 820],
    ]) {
      await mobile.setViewportSize({ width, height })
      const targets = await mobile
        .locator('.flight-controls button,.radar,.touch-movement,.game-brand,.menu-trigger,.flight-instruments')
        .evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()))
      targets.forEach((a, i) => {
        assert(a.left >= 0 && a.top >= 0 && a.right <= width && a.bottom <= height, 'clipped control at ' + width)
        for (const b of targets.slice(i + 1)) {
          assert(
            a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top,
            'overlap at ' + width + ': ' + JSON.stringify([a, b]),
          )
        }
      })
    }
    assert(errors.length === 0, 'browser errors: ' + errors.join('; '))
    return {
      passed: true,
      loadingBeforeEngine: true,
      startArtwork: true,
      multitouch: held,
      touchReleased: released,
      touchLaser: true,
      touchLandingReleasesInput: true,
      touchReleaseRecovery: true,
      pause: true,
      focusTrap: true,
      landscapeTargets: sizes,
      map: true,
      errors,
    }
  } finally {
    await context.close()
    await page.bringToFront()
  }
}
