// Run using Playwright on the Vite game origin.
async page =>
  page.evaluate(async () => {
    const T = await import('/tests/helpers/three.js')
    const { ParkPond } = await import('/src/game/fluid/ParkPond.ts')
    const outline = [
      [-5, -5],
      [5, -5],
      [5, 5],
      [-5, 5],
    ].map(([x, z]) => new T.Vector2(x, z))
    const fallback = new T.Mesh()
    fallback.position.y = 1
    const pond = new ParkPond(new T.Group(), outline, 0, fallback, () => {}, 'pool')
    // Isolate the immediate hit from asynchronous GPU spray.
    pond.failed = true
    const make = position => ({
      body: { translation: () => position, rotation: () => new T.Quaternion() },
      waterAxis: new T.Vector3(0, 0.2, 0),
      waterRadius: 0.1,
    })
    const hand = new T.Vector3(-2, 1.8, 1)
    const parts = new Map([
      ['pelvis', make(new T.Vector3(0, 2, 0))],
      ['leftHand', make(hand)],
    ])
    const frame = () => pond.update(1 / 60, new T.Vector3(0, 4, 5), parts, false)
    frame()
    if (pond.entryCursor) throw Error('Splash on spawn')
    hand.set(-1, 0.8, 1)
    frame()
    const count = pond.entryCursor
    if (!pond.points?.visible || count < 10) throw Error('No immediate hand spray')
    for (let i = 0; i < count; i++) {
      const p = (640 + i) * 10
      if (
        Math.abs(pond.spray[p] + 1.5) > 0.05 ||
        Math.abs(pond.spray[p + 2] - 1) > 0.05 ||
        pond.spray[p + 1] <= 1 ||
        pond.spray[p + 4] <= 0
      )
        throw Error('Spray missed swept contact')
    }
    for (let i = 0; i < 60; i++) frame()
    if (pond.pointCount || pond.entryCursor !== count) throw Error('Stationary limb repeated spray')
    hand.set(6, 1.8, 1)
    frame()
    hand.y = 0.8
    frame()
    if (pond.entryCursor !== count) throw Error('Dry land emitted spray')
    pond.dispose()
    return { count, contact: [-1.5, 1, 1], stationary: true, dryLand: true }
  })
