import type { CapePattern } from './CapePattern'
import { CapeFabric } from './FabricWear'
import * as THREE from 'three'

// Keep physics inexpensive; a separate smooth surface carries the tailoring.
const SUBDIVISIONS = 3

export class CapeSurface {
  readonly geometry = new THREE.BufferGeometry()
  readonly material: THREE.MeshPhysicalMaterial
  private fabric = new CapeFabric()
  private patches: { output: number; a: number; b: number; c: number; d: number; u: number; v: number }[] = []
  private weave: THREE.DataTexture
  private samples: { indices: number[]; weights: number[] }[] = []
  private count: number
  private columnCount: number
  private particles: Float32Array
  private columns: Float32Array
  private folds: Float32Array
  private wrinkles: Float32Array
  private compression: Float32Array
  private rippleSines: Float32Array
  private rippleCosines: Float32Array

  constructor(
    private pattern: CapePattern,
    subdivisions = SUBDIVISIONS,
  ) {
    const particleCount = pattern.count
    this.count = (particleCount - 1) * subdivisions + 1
    // Twice as many panels across the cape resolve its narrow vertical folds.
    this.columnCount = (this.count - 1) * 2 + 1
    this.particles = new Float32Array(particleCount * particleCount * 3)
    this.columns = new Float32Array(this.columnCount * particleCount * 3)
    this.folds = new Float32Array(this.columnCount * this.count)
    this.wrinkles = new Float32Array(this.folds.length)
    this.compression = new Float32Array(particleCount ** 2)
    this.rippleSines = new Float32Array(this.folds.length)
    this.rippleCosines = new Float32Array(this.folds.length)
    const positions = new Float32Array(this.columnCount * this.count * 3)
    const uv = new Float32Array(this.columnCount * this.count * 2)
    const colors = new Float32Array(positions.length)
    const indices: number[] = []
    const color = new THREE.Color()
    for (let column = 0; column < this.columnCount; column++) {
      const u = column / (this.columnCount - 1)
      const coordinate = u * (particleCount - 1)
      const cell = Math.min(Math.floor(coordinate), particleCount - 2)
      const t = coordinate - cell
      // Catmull–Rom interpolation preserves the sewn particle positions.
      this.samples.push({
        indices: [-1, 0, 1, 2].map(offset => THREE.MathUtils.clamp(cell + offset, 0, particleCount - 1)),
        weights: [
          -0.5 * t + t * t - 0.5 * t ** 3,
          1 - 2.5 * t * t + 1.5 * t ** 3,
          0.5 * t + 2 * t * t - 1.5 * t ** 3,
          -0.5 * t * t + 0.5 * t ** 3,
        ],
      })
      for (let row = 0; row < this.count; row++) {
        const v = row / (this.count - 1)
        const index = column * this.count + row
        // Folds fan out from the clasps and relax at different heights.
        const envelope = THREE.MathUtils.smoothstep(v, 0, 0.13)
        const drift = 0.025 * Math.sin(6 * v + 9 * u)
        const crease = (center: number, width: number) => Math.exp(-(((u + drift - center) / width) ** 2))
        const gather =
          0.018 * crease(0.19 - 0.1 * v, 0.032 + 0.036 * v) +
          0.012 * crease(0.28 + 0.11 * v, 0.045) +
          0.021 * crease(0.74 + 0.15 * v, 0.04 + 0.025 * v) +
          0.013 * crease(0.67 - 0.12 * v, 0.035)
        const valley = (1 - 0.54 * v) * gather + 0.012 * v * crease(0.4 - 0.13 * v, 0.066)
        this.folds[index] =
          envelope * (1.45 * valley - 0.043 + 0.014 * Math.sin(17 * u + 2 * v + 1.4 * Math.sin(7 * u - 3 * v)))
        // Fine bias folds split away from the long gathers.
        const bias = u + 0.034 * Math.sin(7 * v + 5 * u) + 0.05 * v * (u - 0.5)
        this.wrinkles[index] =
          envelope *
          (0.009 * Math.sin(46 * bias + 2 * Math.sin(11 * u - 3 * v)) +
            0.004 * Math.sin(75 * bias - 8 * v) * Math.sin(13 * u + 5 * v))
        const ripplePhase = u * 16 - v * 9 + 1.2 * Math.sin(9 * u + 2 * v)
        const ripple = 0.006 * v * v * envelope
        this.rippleSines[index] = Math.sin(ripplePhase) * ripple
        this.rippleCosines[index] = Math.cos(ripplePhase) * ripple
        uv.set([u, v], index * 2)
        // A narrow turned hem and inset seam, in the same crimson fabric.
        const edge = Math.min(u, 1 - u, 1 - v)
        color.set(edge < 0.009 ? '#9a1923' : edge < 0.025 ? '#d74a45' : '#ffffff')
        // Approximate ambient occlusion inside the same narrow gathers.
        color.multiplyScalar(1 - 14 * envelope * valley - 18 * Math.max(0, this.wrinkles[index]))
        colors.set([color.r, color.g, color.b], index * 3)
        if (column < this.columnCount - 1 && row < this.count - 1) {
          indices.push(index, index + 1, index + this.count, index + 1, index + this.count + 1, index + this.count)
        }
      }
    }
    this.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage))
    this.geometry.setAttribute(
      'normal',
      new THREE.BufferAttribute(new Float32Array(positions.length), 3).setUsage(THREE.DynamicDrawUsage),
    )
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
    this.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    this.geometry.setIndex(indices)

    // A tiny repeatable woven height map, without an external texture download.
    const size = 64
    const threads = new Uint8Array(size * size * 4)
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const grain = ((x * 73 + y * 151 + x * y * 13) % 31) / 31
        const height = 158 + 56 * Math.sin((x * Math.PI) / 4) * Math.cos((y * Math.PI) / 4) + grain * 34
        const index = (y * size + x) * 4
        threads.set([height, height, height, 255], index)
      }
    }
    this.weave = new THREE.DataTexture(threads, size, size)
    this.weave.wrapS = this.weave.wrapT = THREE.RepeatWrapping
    this.weave.repeat.set(12, 16)
    this.weave.magFilter = THREE.LinearFilter
    this.weave.minFilter = THREE.LinearMipmapLinearFilter
    this.weave.generateMipmaps = true
    this.weave.needsUpdate = true
    this.material = new THREE.MeshPhysicalMaterial({
      map: this.fabric.map,
      alphaTest: 0.5,
      color: '#dc3646',
      side: THREE.DoubleSide,
      vertexColors: true,
      roughness: 0.78,
      metalness: 0,
      sheen: 1,
      sheenColor: '#df5550',
      sheenRoughness: 0.69,
      bumpMap: this.weave,
      bumpScale: 0.003,
    })
    this.fabric.setWear()
  }

  tear(pattern: CapePattern) {
    this.pattern = pattern
    this.fabric.setWear(pattern)
    // Reuse the original GPU buffers. At cuts each patch only samples the four
    // particles on its own side, so interpolation cannot sew a slit back up.
    this.patches.length = 0
    const h = (this.count - 1) / (pattern.count - 1),
      w = h * 2
    const seen = new Uint8Array(this.folds.length)
    const index = this.geometry.index!
    let size = 0
    for (const id of pattern.panels) {
      const left = Math.floor(id / pattern.count) * w,
        top = (id % pattern.count) * h
      const a = pattern.particle[id] * 3,
        b = pattern.particle[id + 1] * 3
      const c = pattern.particle[id + pattern.count] * 3,
        d = pattern.particle[id + pattern.count + 1] * 3
      const col = left / w,
        row = top / h
      const hem = !pattern.has(col, row + 1) && (row < pattern.count - 2 || pattern.stage >= 3)
      const freeLeft = !pattern.has(col - 1, row)
      const freeRight = !pattern.has(col + 1, row)
      for (let x = 0; x <= w; x++) {
        for (let y = 0; y <= h; y++) {
          const i = (left + x) * this.count + top + y
          if (!seen[i]) {
            // Taper the loose tips inside their surviving physical panels.
            const s = x / w,
              t = y / h
            const taper = hem ? t * t * (0.34 + 0.14 * Math.sin(id)) : 0
            const u = s + taper * ((freeLeft ? 1 - s : 0) - (freeRight ? s : 0))
            const tip = 0.5 + 0.32 * Math.sin(id * 1.71)
            const v = t - taper * (1.4 * Math.abs(s - tip) + 0.12 * (1 + Math.sin(s * 11 + id)))
            this.patches.push({ output: i * 3, a, b, c, d, u, v })
          }
          seen[i] = 1
          if (x === w || y === h) continue
          index.array.set([i, i + 1, i + this.count, i + 1, i + this.count + 1, i + this.count], size)
          size += 6
        }
      }
    }
    this.geometry.setDrawRange(0, size)
    index.needsUpdate = true
  }

  update(previous: Float32Array, current: Float32Array, alpha: number, time: number, wind = 0) {
    const attribute = this.geometry.getAttribute('position') as THREE.BufferAttribute
    const positions = attribute.array as Float32Array
    // Interpolate time once per physics particle, then evaluate the bicubic
    // surface as two four-tap passes. Scratch buffers are reused every frame.
    for (let i = 0; i < current.length; i++) {
      this.particles[i] = previous[i] + (current[i] - previous[i]) * alpha
    }
    if (this.pattern.stage) {
      for (const { output, a, b, c, d, u, v } of this.patches) {
        for (let axis = 0; axis < 3; axis++) {
          const p = this.particles
          const left = p[a + axis] * (1 - v) + p[b + axis] * v
          const right = p[c + axis] * (1 - v) + p[d + axis] * v
          positions[output + axis] = left * (1 - u) + right * u
        }
      }
    } else this.interpolateIntact(positions, this.pattern.count)
    this.updateNormals(positions)
    const normals = this.geometry.getAttribute('normal')
    const flutter = 1 + Math.min(1.7, wind / 17)
    const rippleSin = flutter * Math.sin(time * 1.65),
      rippleCos = flutter * Math.cos(time * 1.65)
    this.measureCompression()
    const n = this.pattern.count
    const h = (this.count - 1) / (n - 1),
      w = h * 2
    for (let column = 0; column < this.columnCount; column++) {
      const col = Math.min(Math.floor(column / w), n - 2)
      const u = column / w - col
      for (let row = 1; row < this.count; row++) {
        const index = column * this.count + row
        const cell = Math.min(Math.floor(row / h), n - 2)
        const v = row / h - cell,
          a = col * n + cell
        const slack = this.compression
        const left = slack[a] + v * (slack[a + 1] - slack[a])
        const right = slack[a + n] + v * (slack[a + n + 1] - slack[a + n])
        const wrinkle = this.wrinkles[index] * (0.65 + 1.35 * (left + u * (right - left)))
        const offset =
          this.folds[index] + wrinkle + this.rippleSines[index] * rippleCos + this.rippleCosines[index] * rippleSin
        for (let axis = 0; axis < 3; axis++) positions[index * 3 + axis] += normals.array[index * 3 + axis] * offset
      }
    }
    attribute.needsUpdate = true
    this.updateNormals(positions)
  }

  // Compare the chord across two weft threads to the original cut.
  // A shorter chord leaves room for finer buckling. Never span a tear.
  private measureCompression() {
    const { ids, neighbors, rest } = this.pattern
    const span = (p: Float32Array, a: number, b: number) => {
      const x = p[a] - p[b],
        y = p[a + 1] - p[b + 1],
        z = p[a + 2] - p[b + 2]
      return x * x + y * y + z * z
    }
    for (let i = 0; i < ids.length; i++) {
      const a = neighbors[i * 4] * 3,
        b = neighbors[i * 4 + 1] * 3
      const ratio = span(this.particles, a, b) / span(rest, a, b)
      this.compression[ids[i]] = 1 - THREE.MathUtils.smoothstep(ratio, 0.75, 1.07)
    }
  }

  private interpolateIntact(positions: Float32Array, particleCount: number) {
    for (let column = 0; column < this.columnCount; column++) {
      const across = this.samples[column]
      for (let row = 0; row < particleCount; row++) {
        const output = (column * particleCount + row) * 3
        for (let axis = 0; axis < 3; axis++) {
          let value = 0
          for (let x = 0; x < 4; x++) {
            value += this.particles[(across.indices[x] * particleCount + row) * 3 + axis] * across.weights[x]
          }
          this.columns[output + axis] = value
        }
      }
    }
    for (let column = 0; column < this.columnCount; column++) {
      for (let row = 0; row < this.count; row++) {
        const down = this.samples[row * 2]
        const output = (column * this.count + row) * 3
        for (let axis = 0; axis < 3; axis++) {
          let value = 0
          for (let y = 0; y < 4; y++) {
            value += this.columns[(column * particleCount + down.indices[y]) * 3 + axis] * down.weights[y]
          }
          positions[output + axis] = value
        }
      }
    }
  }

  private updateNormals(positions: Float32Array) {
    const attribute = this.geometry.getAttribute('normal') as THREE.BufferAttribute
    const normals = attribute.array as Float32Array
    const indices = this.geometry.index!.array
    normals.fill(0)
    const size = Math.min(indices.length, this.geometry.drawRange.count)
    for (let i = 0; i < size; i += 3) {
      const a = indices[i] * 3,
        b = indices[i + 1] * 3,
        c = indices[i + 2] * 3
      const cbx = positions[c] - positions[b],
        cby = positions[c + 1] - positions[b + 1],
        cbz = positions[c + 2] - positions[b + 2]
      const abx = positions[a] - positions[b],
        aby = positions[a + 1] - positions[b + 1],
        abz = positions[a + 2] - positions[b + 2]
      const nx = cby * abz - cbz * aby,
        ny = cbz * abx - cbx * abz,
        nz = cbx * aby - cby * abx
      normals[a] += nx
      normals[a + 1] += ny
      normals[a + 2] += nz
      normals[b] += nx
      normals[b + 1] += ny
      normals[b + 2] += nz
      normals[c] += nx
      normals[c + 1] += ny
      normals[c + 2] += nz
    }
    for (let i = 0; i < normals.length; i += 3) {
      const x = normals[i],
        y = normals[i + 1],
        z = normals[i + 2]
      const inverse = 1 / (Math.sqrt(x * x + y * y + z * z) || 1)
      normals[i] *= inverse
      normals[i + 1] *= inverse
      normals[i + 2] *= inverse
    }
    attribute.needsUpdate = true
  }

  dispose() {
    this.geometry.dispose()
    this.material.dispose()
    this.weave.dispose()
    this.fabric.map.dispose()
  }
}
