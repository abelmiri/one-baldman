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
    const lengths = [n, n - 1, n - 3, n - 5, 4, 0]
    const hem = [10, 8, 10, 7, 9, 10, 9, 7, 10, 8, 10, 9]
    const active = new Uint8Array(count * count)
    for (let x = 0; x < n; x++) {
      const ragged = hem[x % hem.length]
      const limit = stage < 2 ? n : stage === 2 ? Math.min(n, ragged + 2)
        : stage === 3 ? ragged : stage === 4 ? ragged - 4 : 0
      for (let y = 0; y < n; y++) {
        const id = x * count + y
        if (previous && !previous.has(x, y)) continue
        if (y >= limit || (x === notch && y >= lengths[stage])) continue
        if (stage >= 3 && ((x === 2 && y === 5) || (x === n - 3 && y === 4))) continue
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
      const width = THREE.MathUtils.lerp(.924, 1.64, down ** .8)
      const collar = -.065 - .16 * (1 - THREE.MathUtils.smoothstep(Math.abs(across), .58, .83))
      const phase = u * Math.PI * 8
      const pleat = Math.cos(phase + .28 * Math.sin(down * 3.7))
        * (.035 + .055 * down) * THREE.MathUtils.smoothstep(down, 0, .2)
      coords.push(across * width / 2,
        1.96 - down * 1.67 + .075 * across ** 2 * down ** 4 + .014 * (1 - Math.cos(phase)) * down ** 8,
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
