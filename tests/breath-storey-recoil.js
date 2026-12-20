// Live city: drive the same super-breath pressure path with a rotated low-rise.
async page => {
  await page.reload()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await page.getByRole('button', { name: 'شروع بازی', exact: true }).click()
  await page.locator('.game-loading').waitFor({ state: 'detached' })
  const stats = await page.evaluate(async () => {
    const lab = (await import('/tests/helpers/game.js')).currentGame()
    cancelAnimationFrame(lab.raf)
    lab.raf = 0
    lab.invalidate = () => {}
    const { blowThroughStorey } = await import('/tests/helpers/blowThroughStorey.js')
    const { stats } = await blowThroughStorey(lab)
    return stats
  })
  if (errors.length) throw Error(errors.join('\n'))
  return stats
}
