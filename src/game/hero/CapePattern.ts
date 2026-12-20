import * as THREE from 'three'

// Stable IDs refer to the uncut pattern. Only particles used by surviving
// panels enter the solver. UVs, collar anchors and momentum use the same IDs.
export class CapePattern {
  static readonly stages = 100
  readonly ids: number[] = []
  readonly particle: Int16Array
  readonly panels: number[] = []
  private intact: Uint8Array
  readonly indices: Uint32Array
  readonly rest: Float32Array
  readonly neighbors: Int16Array

  constructor(
    readonly count: number,
    readonly stage = 0,
    previous?: CapePattern,
    strike = 0.5,
  ) {
    const n = count - 1
    this.intact = new Uint8Array(count * count)
    this.particle = new Int16Array(count * count).fill(-1)
    // Each column stays connected to its clasp. Distribute 144 panels
    // over 100 hits, peeling the last row from its ends toward the centre.
    const heights = new Array<number>(n).fill(previous ? 0 : n)
    if (previous) for (const id of previous.panels) heights[Math.floor(id / count)]++
    const target = Math.round(n * n * (1 - stage / CapePattern.stages))
    const remaining = previous?.panels.length ?? n * n
    const notch = THREE.MathUtils.clamp(strike, 0, 1) * n
    for (let left = remaining; left > target; left--) {
      let cut = -1,
        best = -Infinity
      for (let x = 0; x < n; x++) {
        const height = heights[x]
        if (!height || (left > n && height === 1)) continue
        if (left <= n && heights[x - 1] && heights[x + 1]) continue
        // Favor the struck side, but let longer strands catch up.
        const score = height + 0.6 * Math.sin(x * 2.49 + stage) - 0.8 * Math.abs(x + 0.5 - notch)
        if (score > best) {
          best = score
          cut = x
        }
      }
      heights[cut]--
    }
    const active = new Uint8Array(count * count)
    for (let x = 0; x < n; x++) {
      for (let y = 0; y < heights[x]; y++) {
        const id = x * count + y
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
      const u = Math.floor(id / count) / n,
        across = u * 2 - 1,
        down = (id % count) / n
      const width = THREE.MathUtils.lerp(0.924, 1.38, down ** 0.96)
      const collar = -0.065 - 0.16 * (1 - THREE.MathUtils.smoothstep(Math.abs(across), 0.58, 0.83))
      // A shallow bias in the cut breaks symmetry without rigid accordion pleats.
      const pleat = 0.018 * Math.sin(13 * u + down * 2) * down
      coords.push(
        (across * width) / 2,
        1.96 - down * 1.67 + 0.055 * across ** 2 * down ** 4,
        THREE.MathUtils.lerp(collar, -0.34, Math.min(down / 0.14, 1)) - down * 0.13 + pleat,
      )
    }
    this.rest = new Float32Array(coords)
    const triangles: number[] = []
    this.neighbors = new Int16Array(this.ids.length * 4)
    for (let i = 0; i < this.ids.length; i++) this.neighbors.fill(i, i * 4, i * 4 + 4)
    for (const id of this.panels) {
      const a = this.particle[id],
        b = this.particle[id + 1]
      const c = this.particle[id + count],
        d = this.particle[id + count + 1]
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
