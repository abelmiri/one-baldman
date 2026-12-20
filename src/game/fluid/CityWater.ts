import { FountainSpray } from './Fountain'
import type { BreathField } from '../effects/BlowEffect'
import * as THREE from 'three'
import type { DestructiblePart } from '../destruction/Destructible'
import type { WaterBodyPart } from '../hero/Ragdoll'
import { CITY_SCALE, ISLAND_HALF, ISLAND_RADIUS } from '../world/cityLayout'
import { ParkPond, shorelineAt } from './ParkPond'
import { makeOceanMaterial } from './OceanSurface'

export const SEA_LEVEL = -2.2 * CITY_SCALE
export const SEA_DEPTH = 3.36
export const SEA_FLOOR = SEA_LEVEL - SEA_DEPTH
export const SEA_HALF = 700 * CITY_SCALE
const PATCH = 7.75

type Basin = {
  kind: 'pool' | 'fountain'
  anchor: DestructiblePart
  outline: THREE.Vector2[]
  fallback: THREE.Mesh
  center: THREE.Vector3
}

// The island uses quadratic Bezier corners. In a corner square the curve
// satisfies sqrt(distance to east edge) + sqrt(distance to north edge) = sqrt(radius).
export function offshore(x: number, z: number, padding = 0) {
  const dx = ISLAND_HALF * CITY_SCALE - Math.abs(x) - padding
  const dz = ISLAND_HALF * CITY_SCALE - Math.abs(z) - padding
  return dx <= 0 || dz <= 0 || Math.sqrt(dx) + Math.sqrt(dz) < Math.sqrt(ISLAND_RADIUS * CITY_SCALE)
}

// Same extent as the drawn sea, but independent of the local GPU solver.
export function oceanWaterHeight(point: THREE.Vector3Like) {
  return withinSea(point.x, point.z) ? SEA_LEVEL : undefined
}

function withinSea(x: number, z: number, margin = 0) {
  return Math.max(Math.abs(x), Math.abs(z)) <= SEA_HALF - margin && offshore(x, z, margin)
}

function rectangle(x: number, z: number, halfX: number, halfZ: number) {
  return [
    new THREE.Vector2(x - halfX, z - halfZ),
    new THREE.Vector2(x + halfX, z - halfZ),
    new THREE.Vector2(x + halfX, z + halfZ),
    new THREE.Vector2(x - halfX, z + halfZ),
  ]
}

/** One additional local solver shared by the sea, fountain and rooftop pools. */
export class CityWater {
  private basins: Basin[] = []
  readonly jets = new FountainSpray()
  private fountainLevel = 0
  readonly fountainHeight = (point: THREE.Vector4) =>
    (this.current && this.current !== 'ocean' && this.current.kind === 'fountain'
      ? this.volume?.contactHeight(point)
      : undefined) ?? this.fountainLevel

  private current?: Basin | 'ocean'
  private volume?: ParkPond
  private night = false
  private matrix = new THREE.Matrix4()

  private readonly basinMaterial: THREE.ShaderMaterial
  private readonly oceanMaterial: THREE.ShaderMaterial

  constructor(
    private root: THREE.Group,
    private ocean: THREE.Mesh,
    private invalidate: () => void,
  ) {
    this.basinMaterial = ocean.material as THREE.ShaderMaterial
    this.oceanMaterial = makeOceanMaterial(this.basinMaterial)
    ocean.material = this.oceanMaterial
  }

  add(kind: Basin['kind'], anchor: DestructiblePart) {
    const center = new THREE.Vector3().setFromMatrixPosition(anchor.matrix)
    const scale = new THREE.Vector3().setFromMatrixScale(anchor.matrix)
    const fountain = kind === 'fountain'
    center.y += scale.y / 2
    if (!fountain) {
      const bounds = new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5))
      bounds.applyMatrix4(anchor.matrix).getSize(scale)
    }
    const outline = fountain
      ? Array.from(
          { length: 24 },
          (_, i) =>
            new THREE.Vector2(
              center.x + Math.cos((i * Math.PI) / 12) * scale.x,
              center.z + Math.sin((i * Math.PI) / 12) * scale.z,
            ),
        )
      : rectangle(center.x, center.z, scale.x / 2, scale.z / 2)
    const shape = new THREE.Shape(outline.map(p => new THREE.Vector2(p.x, -p.y)))
    const material = fountain ? makeOceanMaterial(this.basinMaterial) : this.basinMaterial
    if (fountain) {
      material.defines = { FOUNTAIN: 1 }
      material.uniforms.hits = { value: this.jets.hits }
    }
    const fallback = new THREE.Mesh(new THREE.ShapeGeometry(shape), material)
    fallback.name = kind + ' water'
    fallback.rotation.x = -Math.PI / 2
    fallback.position.y = center.y + (fountain ? 0.09 : 0.93)
    if (fountain) this.fountainLevel = fallback.position.y
    fallback.userData.worldSpaceEffect = true
    this.root.add(fallback)
    this.basins.push({ kind, anchor, center, outline, fallback })
  }

  update(
    dt: number,
    camera: THREE.Vector3,
    parts: ReadonlyMap<string, WaterBodyPart> | undefined,
    reduced: boolean,
    breath?: BreathField,
    swimming = false,
  ) {
    const p = parts?.get('pelvis')?.body.translation()
    let next: Basin | 'ocean' | undefined
    let nearest = 28 ** 2
    let previousIntact = false
    for (const basin of this.basins) {
      const { mesh, index } = basin.anchor
      if (!mesh || index === undefined) continue
      mesh.getMatrixAt(index, this.matrix)
      const intact =
        this.matrix.elements[15] === 1 &&
        this.matrix.elements[0] ** 2 + this.matrix.elements[2] ** 2 > 0.01 &&
        Math.abs(this.matrix.elements[13] - basin.anchor.matrix.elements[13]) < 0.01
      if (this.current === basin) previousIntact = intact
      basin.fallback.visible = intact && (this.current !== basin || this.volume?.state !== 'volumetric')
      if (intact && p && camera.distanceToSquared(basin.center) < 95 ** 2) {
        const distance = basin.center.distanceToSquared(p)
        if (distance < nearest) {
          next = basin
          nearest = distance
        }
      }
    }
    // Warm the local sea before hands or feet cross the shoreline. Only
    // actually wet sample positions can then generate splashes.
    if (p && Math.abs(p.y - SEA_LEVEL) < 20 && withinSea(p.x, p.z, 2.5) && camera.distanceToSquared(p) < 75 ** 2)
      next = 'ocean'
    else if (
      !next &&
      p &&
      Math.abs(p.y - SEA_LEVEL) < 14 &&
      withinSea(p.x, p.z, -2.5) &&
      camera.distanceToSquared(p) < 75 ** 2
    )
      next = 'ocean'
    if (next !== this.current) {
      this.volume?.dispose()
      // Disposal restores fallback rendering by default; a destroyed roof must
      // not restore its water plane, even for one frame.
      if (this.current && this.current !== 'ocean') this.current.fallback.visible = previousIntact
      this.volume = undefined
      this.current = next
      if (next && p) {
        this.volume =
          next === 'ocean'
            ? new ParkPond(
                this.root,
                rectangle(p.x, p.z, PATCH, PATCH),
                SEA_FLOOR,
                this.ocean,
                this.invalidate,
                'ocean',
                withinSea,
                SEA_DEPTH,
              )
            : new ParkPond(
                this.root,
                next.outline,
                next.center.y - (next.kind === 'pool' ? 0.12 : 0.31),
                next.fallback,
                this.invalidate,
                next.kind,
              )
        this.volume.setNight(this.night)
      }
    }
    if (!this.volume || !p) return
    if (next === 'ocean' && Math.hypot(p.x - this.volume.center.x, p.z - this.volume.center.z) > PATCH * 0.55) {
      this.volume.recenter(p.x, p.z)
    }
    this.volume.update(
      dt,
      camera,
      parts,
      reduced,
      next !== 'ocean' && next?.kind === 'fountain' && this.jets.visible ? this.jets.hits : undefined,
      breath,
      next === 'ocean' && swimming,
    )
    if (this.volume.splash.speed) return this.volume.splash
  }

  private sample = new THREE.Vector3()

  // Test the visible segment only. Refine the nominal plane against the local wave field.
  beamContact(start: THREE.Vector3, end: THREE.Vector3, out: THREE.Vector3, park?: ParkPond) {
    const dy = end.y - start.y
    const low = Math.min(start.y, end.y)
    const high = Math.max(start.y, end.y)
    // Fully submerged shots vent above their far end.
    const fraction = (y: number) => (dy && y >= low && y <= high ? (y - start.y) / dy : 1)
    let nearest = Infinity
    const test = (level: number, volume?: ParkPond, basin?: Basin) => {
      if (basin && !volume && low > level) return
      const point = this.sample
      const surfaceAt = (t: number) => {
        point.lerpVectors(start, end, t)
        point.y = level
        if (volume) return volume.contactHeight(point)
        if (basin) return shorelineAt(point.x, point.z, basin.outline)[0] >= 0 ? level : undefined
        return this.swimSurface(point)
      }
      const initial = fraction(level)
      const height = surfaceAt(initial)
      if (height === undefined || low > height) return
      const t = fraction(height)
      if (t >= nearest) return
      const surface = t === initial ? height : surfaceAt(t)
      if (surface === undefined || low > surface) return
      nearest = t
      out.set(point.x, surface, point.z)
    }
    // Ray hits can land slightly below a basin floor due to physics precision.
    const floorTolerance = 0.01
    if (high >= SEA_FLOOR - floorTolerance) test(SEA_LEVEL)
    if (park && high >= park.center.y - floorTolerance) test(park.nominalSurface, park)
    for (const basin of this.basins) {
      if (high < basin.center.y - floorTolerance) continue
      if (this.current === basin && this.volume) test(this.volume.nominalSurface, this.volume, basin)
      else if (basin.fallback.visible) test(basin.fallback.position.y, undefined, basin)
    }
    return nearest < Infinity
  }

  swimSurface(point: THREE.Vector3Like) {
    const nominal = oceanWaterHeight(point)
    return nominal === undefined ? undefined : (this.volume?.oceanSurfaceHeight(point) ?? nominal)
  }

  near(point: THREE.Vector3Like) {
    return (Math.abs(point.y - SEA_LEVEL) < 6 && offshore(point.x, point.z, 3)) || this.volume?.near(point)
  }

  contactHeight(point: THREE.Vector3Like) {
    if (point.y >= SEA_FLOOR - 0.2 && oceanWaterHeight(point) !== undefined) return this.swimSurface(point)
    return this.current === 'ocean' ? undefined : this.volume?.contactHeight(point)
  }

  contains(point: THREE.Vector3Like) {
    if (oceanWaterHeight(point) !== undefined && point.y >= SEA_FLOOR - 0.15 && point.y <= SEA_LEVEL) return true
    return this.current !== 'ocean' && !!this.volume?.contains(point)
  }

  setNight(night: boolean) {
    this.night = night
    this.volume?.setNight(night)
  }

  reset() {
    this.volume?.dispose()
    this.volume = undefined
    this.current = undefined
    for (const basin of this.basins) basin.fallback.visible = true
  }

  dispose() {
    this.reset()
    this.oceanMaterial.dispose()
    for (const basin of this.basins) {
      basin.fallback.removeFromParent()
      basin.fallback.geometry.dispose()
      if (basin.kind === 'fountain') (basin.fallback.material as THREE.ShaderMaterial).dispose()
    }
  }
}
