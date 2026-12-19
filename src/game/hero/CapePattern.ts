import * as THREE from 'three'

// Stable IDs refer to the uncut pattern. Only particles used by surviving
// panels enter the solver. UVs, collar anchors and momentum use the same IDs.
export class CapePattern {
  readonly ids: number[] = []
  readonly particle: Int16Array
  readonly panels: number[] = []
  private intact: Uint8Array
  readonly indices: Uint32Array
  readonly rest: Float32Array
  readonly neighbors: Int16Array

  constructor(readonly count: number, readonly stage = 0, previous?: CapePattern, strike = .5) {
    const n = count - 1
    this.intact = new Uint8Array(count * count)
    this.particle = new Int16Array(count * count).fill(-1)
    const notch = Math.max(1, Math.min(n - 2, Math.floor(strike * n)))
    // Successive impacts open a slit at the struck side, then propagate it
    // towards the collar. Keep a strip across the top on both shoulders.
    const active = new Uint8Array(count * count)
    for (let x = 0; x < n; x++) {
      // A loaded thread splits first. Adjacent runs unravel at different
      // rates, with the original cut retained even if the next hit moves.
      const distance = Math.abs(x - notch)
      const grain = .5 + .32 * Math.sin(x * 2.49 + 1) + .18 * Math.sin(x * 5.13)
      const depth = [0, 1, 4, 7, n - 2, n][stage]
      const spread = Math.max(0, 1 - distance / (stage + .5))
      const loss = distance === 0 ? depth : Math.round(
        Math.max(0, stage - 1) ** 2 * (.38 + .42 * grain) + spread * depth * grain * .65)
      const limit = stage === 5 ? 0 : Math.max(2, n - loss)
      for (let y = 0; y < n; y++) {
        const id = x * count + y
        if (previous && !previous.has(x, y)) continue
        if (y >= limit) continue
        this.panels.push(id)
        this.intact[id] = 1
        active[id] = active[id + 1] = active[id + count] = active[id + count + 1] = 1
      }
    }
    const coords: number[] = []
    for (let id = 0; id < active.length; id++) {
      if (!active[id]) continue
      this.particle[id] = this.ids.length
      this.ids.push(id)
      const u = Math.floor(id / count) / n, across = u * 2 - 1, down = id % count / n
      const width = THREE.MathUtils.lerp(.924, 1.38, down ** .96)
      const collar = -.065 - .16 * (1 - THREE.MathUtils.smoothstep(Math.abs(across), .58, .83))
      // A shallow bias in the cut breaks symmetry without rigid accordion pleats.
      const pleat = .018 * Math.sin(13 * u + down * 2) * down
      coords.push(across * width / 2,
        1.96 - down * 1.67 + .055 * across ** 2 * down ** 4,
        THREE.MathUtils.lerp(collar, -.34, Math.min(down / .14, 1)) - down * .13 + pleat)
    }
    this.rest = new Float32Array(coords)
    const triangles: number[] = []
    this.neighbors = new Int16Array(this.ids.length * 4)
    for (let i = 0; i < this.ids.length; i++) this.neighbors.fill(i, i * 4, i * 4 + 4)
    for (const id of this.panels) {
      const a = this.particle[id], b = this.particle[id + 1]
      const c = this.particle[id + count], d = this.particle[id + count + 1]
      triangles.push(a, b, c, b, d, c)
      // Left, right, up, down. No pressure or drag samples across a slit.
      this.neighbors[a * 4 + 1] = c
      this.neighbors[c * 4] = a
      this.neighbors[b * 4 + 1] = d
      this.neighbors[d * 4] = b
      this.neighbors[a * 4 + 3] = b
      this.neighbors[b * 4 + 2] = a
      this.neighbors[c * 4 + 3] = d
      this.neighbors[d * 4 + 2] = c
    }
    this.indices = new Uint32Array(triangles)
  }

  has(x: number, y: number) {
    return x >= 0 && y >= 0 && x < this.count - 1 && y < this.count - 1 && !!this.intact[x * this.count + y]
  }
}
