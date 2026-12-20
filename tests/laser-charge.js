// Run with the app open: playwright-cli run-code --filename tests/laser-charge.js
async page => {
  await page.reload()
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click()
  await page.locator('.game-loading').waitFor({ state: 'detached' })
  await page.evaluate(async () => {
    const lab = (await import('/tests/helpers/game.js')).currentGame()
    const beam = lab.heatVision
    const update = beam.update
    const transitions = []
    let previousFrame = 0
    beam.update = function (...args) {
      const wasVisible = beam.group.visible
      update.apply(this, args)
      const frame = lab.previousTime
      if (beam.group.visible !== wasVisible) transitions.push({ frame, previousFrame })
      previousFrame = frame
    }
    window.laserFixture = {
      lab,
      transitions,
      restore: () => {
        beam.update = update
      },
    }
  })
  const control = page.getByRole('button', { name: 'لیزر چشم؛ نگه دارید' })
  try {
    await page.keyboard.down('f')
    await page.waitForFunction(() => laserFixture.transitions.length === 2)
    await page.waitForFunction(() => document.querySelector('.laser-button.is-recharging'))
    await page.waitForFunction(() => laserFixture.transitions.length === 3)
    const result = await page.evaluate(() => {
      const [started, stopped, resumed] = laserFixture.transitions
      // The beam must change on the first frame that crosses each deadline.
      const checkDeadline = (began, ended, duration) => {
        const deadline = began.frame + duration
        if (ended.previousFrame > deadline + 0.01 || ended.frame < deadline - 0.01) {
          throw Error('Missed laser deadline: ' + JSON.stringify({ duration, deadline, ended }))
        }
        return ended.frame - began.frame
      }
      return { shotMs: checkDeadline(started, stopped, 2000), rechargeMs: checkDeadline(stopped, resumed, 3000) }
    })
    await page.keyboard.up('f')
    await page.waitForFunction(() => !laserFixture.lab.heatVision.group.visible)
    if (!(await control.isEnabled())) throw Error('Laser control stayed disabled after recharge')
    return { passed: true, ...result }
  } finally {
    await page.keyboard.up('f')
    await page.evaluate(() => {
      laserFixture.restore()
      delete window.laserFixture
    })
  }
}
