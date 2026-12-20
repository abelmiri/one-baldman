// Exercise the real rotated facade, pressure wave, airborne masonry and counter-burst.
export async function blowThroughStorey(lab) {
  const T = await import('/tests/helpers/three.js')
  const d = lab.city.destruction,
    dust = lab.impactDust
  const assert = (ok, m) => {
    if (!ok) throw Error(m)
  }
  const low = d.objects
    .filter(o => o.tower?.depth && !o.damaged)
    .sort((a, b) => a.tower.width * a.tower.depth - b.tower.width * b.tower.depth)
  let shots = 0,
    partial = 0,
    effect,
    selected
  for (const owner of low.slice(0, 24)) {
    const t = owner.tower,
      q = t.rotation ?? new T.Quaternion()
    for (const [fx, fz] of [
      [0, 1],
      [1, 0],
      [0, -1],
      [-1, 0],
    ]) {
      if (effect) break
      const outward = new T.Vector3(fx, 0, fz).applyQuaternion(q)
      const axis = outward.clone().negate()
      for (const side of [0, 0.48, -0.48, 0.86, -0.86]) {
        lab.world.step()
        const center = new T.Vector3(
          fx ? (t.width / 2 + 4) * fx : (side * t.width) / 2,
          t.pitch * 0.43,
          fz ? (t.depth / 2 + 4) * fz : (side * t.depth) / 2,
        )
          .applyQuaternion(q)
          .add(t.center)
        // Keep the visible stream active for the dust test.
        lab.breath.origin.copy(center)
        lab.breath.direction.copy(axis)
        lab.breath.update(0.25, true)
        const prior = d.chips.cursor,
          dustPrior = dust.cursor
        d.blow(center, axis, 25, 80)
        shots++
        const collapse = d.collapses.get(owner)
        const kick = dust.particles.filter(p => p.recoil && p.age === 0)
        if (collapse?.falling && kick.length) {
          const chips = Array.from(
            { length: d.chips.cursor - prior },
            (_, i) => d.chips.chips[(prior + i) % d.chips.chips.length],
          )
          const reversed = chips.filter(p => p.velocity.dot(axis) < -2)
          assert(reversed.length >= 40, 'Missing reversed stone chips')
          const lo = collapse.failedStorey * t.pitch + t.center.y
          assert(
            reversed.every(p => p.center.y >= lo - 0.06 && p.center.y <= lo + t.pitch + 0.06),
            'Rubble came from a different floor',
          )
          const tangent = new T.Vector3(-outward.z, 0, outward.x)
          const spread = reversed.map(p => p.center.dot(tangent))
          assert(Math.max(...spread) - Math.min(...spread) > 3, 'Rubble did not cover the removed wall')
          assert(kick.length === 39 && dust.cursor >= dustPrior + 39, 'Wrong number of recoil puffs')
          dust.step(1 / 60)
          assert(
            kick.every(p => p.velocity.dot(axis) < -2),
            'Active breath immediately swallowed the reverse burst',
          )
          lab.camera.position.copy(center).add(new T.Vector3(0, 2.5, 0))
          lab.camera.lookAt(t.center.clone().setY(lo + t.pitch * 0.5))
          lab.camera.updateMatrixWorld()
          dust.render(lab.camera)
          d.chips.update(1 / 60)
          lab.renderer.render(lab.scene, lab.camera)
          assert(dust.mesh.count > 0 && d.chips.mesh.count > 0, 'Collapse effects did not render')
          selected = collapse
          effect = {
            chips: reversed.length,
            puffs: kick.length,
            storey: collapse.failedStorey,
            spread: Math.max(...spread) - Math.min(...spread),
          }
          break
        }
        if (collapse && !collapse.falling) {
          assert(!kick.length, 'A partial cut triggered the collapse burst')
          partial++
        }
      }
    }
    if (effect) break
  }
  assert(effect && partial > 0, 'Did not exercise both partial damage and storey failure after ' + shots + ' pulses')
  return { selected, stats: { ...effect, shots, partial } }
}
