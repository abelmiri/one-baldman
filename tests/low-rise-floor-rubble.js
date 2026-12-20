// Live city: count masonry pieces for every failed low-rise course, including detached ones.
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
    const d = lab.city.destruction
    const assert = (ok, m) => {
      if (!ok) throw Error(m)
    }
    const prepare = d.prepareTower
    const courseBursts = new Map()
    d.prepareTower = function (owner, world) {
      const tower = prepare.call(this, owner, world)
      const emit = tower.emitCourse
      tower.emitCourse = function (index, point, rotation, outward) {
        const from = d.chips.cursor
        emit.call(this, index, point, rotation, outward)
        const n = d.chips.cursor - from
        if (!n) return
        const events = courseBursts.get(this) ?? []
        assert(n === 11, 'Expected 11 pieces, got ' + n)
        assert(!events.some(v => v.index === index), 'Course emitted more than once')
        events.push({ index, pieces: n, against: !!outward })
        courseBursts.set(this, events)
        const pieces = Array.from({ length: n }, (_, i) => d.chips.chips[(from + i) % d.chips.chips.length])
        assert(
          pieces.every(p => p.radius >= 0.16 && p.radius <= 0.31 && (!outward || p.velocity.dot(outward) > 4)),
          'Invalid masonry or direction',
        )
      }
      return tower
    }
    const { blowThroughStorey } = await import('/tests/helpers/blowThroughStorey.js')
    const { selected, stats } = await blowThroughStorey(lab)
    for (let i = 0; i < 650; i++) {
      lab.world.step()
      d.afterPhysicsStep()
      d.updateDebris(lab.world.timestep)
    }
    const floors = courseBursts.get(selected) ?? []
    assert(
      floors.length === selected.tower.floors && floors[0].against && floors.slice(1).every(v => !v.against),
      'Not all failed floors emitted distinct debris: ' + JSON.stringify(floors) + ' / ' + selected.tower.floors,
    )
    d.prepareTower = prepare
    return { ...stats, floors }
  })
  if (errors.length) throw Error(errors.join('\n'))
  return stats
}
