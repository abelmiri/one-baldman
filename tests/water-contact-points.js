// Playwright / Vite: check the splash position separately from async GPU spray.
async page =>
  page.evaluate(async () => {
    const T = await import('/tests/helpers/three.js')
    const { ParkPond } = await import('/src/game/fluid/ParkPond.ts')
    const axis = (x, y, z) => new T.Vector3(x, y, z)
    const build = (kind, wet) => {
      const outline = [
        [-5, -5],
        [5, -5],
        [5, 5],
        [-5, 5],
      ].map(([x, z]) => new T.Vector2(x, z))
      const fallback = new T.Mesh()
      fallback.position.y = 1
      const pond = new ParkPond(new T.Group(), outline, 0, fallback, () => {}, kind, wet, 1)
      pond.failed = true
      const body = (position, waterBox, rotation = new T.Quaternion(), waterRadius = 0.025) => ({
        body: { translation: () => position, rotation: () => rotation },
        waterBox,
        waterAxis: axis(0, 0, 0),
        waterRadius,
      })
      const parts = new Map([['pelvis', body(axis(0, 2, 0))]])
      const frame = () => pond.update(1 / 60, axis(0, 4, 5), parts, false)
      const sample = start => {
        const end = pond.entryCursor
        if (end <= start) throw Error(kind + ' had no contact')
        let x = 0,
          z = 0
        for (let i = start; i < end; i++) {
          const j = (640 + (i % 256)) * 10
          x += pond.spray[j]
          z += pond.spray[j + 2]
        }
        return [x / (end - start), z / (end - start)]
      }
      return { pond, parts, frame, body, sample }
    }
    const kinds = {}
    for (const kind of ['park', 'pool', 'fountain', 'ocean']) {
      const { pond, parts, frame, body, sample } = build(kind, kind === 'ocean' ? x => x > 0 : undefined)
      const bootRotation = new T.Quaternion().setFromAxisAngle(axis(1, 0, 0), 0.72)
      const near = axis(0.9, 1.48, -1.4),
        far = axis(2.3, 1.48, 1.1),
        hand = axis(1.7, 1.45, -2.5)
      parts.set('leftFoot', body(near, axis(0.08, 0.065, 0.18), bootRotation))
      parts.set('rightFoot', body(far, axis(0.08, 0.065, 0.18), bootRotation))
      parts.set('leftHand', body(hand, axis(0.045, 0.075, 0.03)))
      frame()
      near.y = 1.06
      frame()
      const left = sample(0),
        first = pond.entryCursor
      if (Math.abs(left[0] - near.x) > 0.1 || left[1] - near.z < 0.08)
        throw Error(kind + ' splash not at tilted toe: ' + left)
      far.y = 1.06
      frame()
      const right = sample(first),
        second = pond.entryCursor
      if (Math.abs(right[0] - far.x) > 0.1 || right[1] - far.z < 0.08)
        throw Error(kind + ' feet not isolated: ' + right)
      hand.y = 1.13
      frame()
      if (pond.splash.speed) throw Error(kind + ' repeated a stale audio contact')
      if (pond.entryCursor !== second) throw Error(kind + ' splashed with hand still above water')
      hand.y = 0.94
      frame()
      const palm = sample(second),
        third = pond.entryCursor
      if (Math.hypot(palm[0] - hand.x, palm[1] - hand.z) > 0.04) throw Error(kind + ' splash missed palm: ' + palm)
      if (pond.splash.part !== 'leftHand' || pond.splash.speed < 10 || pond.splash.point.distanceTo(hand) > 0.12)
        throw Error(kind + ' missed hand audio contact with submerged feet')
      if (kind === 'ocean') {
        const dry = axis(-1.3, 1.6, 0)
        parts.set('rightHand', body(dry, axis(0.045, 0.075, 0.03)))
        frame()
        dry.y = 0.94
        frame()
        if (pond.entryCursor !== third) throw Error('Ocean sprayed on dry shore')
      }
      pond.dispose()
      kinds[kind] = { left, right, palm }
    }
    return kinds
  })
