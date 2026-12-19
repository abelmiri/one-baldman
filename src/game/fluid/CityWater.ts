import * as THREE from 'three'
import type { DestructiblePart } from '../destruction/LaserDestruction'
import type { WaterBodyPart } from '../hero/Ragdoll'
import { CITY_SCALE, ISLAND_HALF, ISLAND_RADIUS } from '../world/cityLayout'
import { ParkPond } from './ParkPond'

export const SEA_LEVEL = -2.2 * CITY_SCALE
export const SEA_FLOOR = SEA_LEVEL - .85
export const SEA_HALF = 700 * CITY_SCALE
const PATCH = 10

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

function rectangle(x: number, z: number, halfX: number, halfZ: number) {
  return [new THREE.Vector2(x-halfX,z-halfZ), new THREE.Vector2(x+halfX,z-halfZ),
    new THREE.Vector2(x+halfX,z+halfZ), new THREE.Vector2(x-halfX,z+halfZ)]
}

/** One additional local solver shared by the sea, fountain and rooftop pools. */
export class CityWater {
  private basins: Basin[] = []
  private current?: Basin | 'ocean'
  private volume?: ParkPond
  private night = false
  private matrix = new THREE.Matrix4()

  constructor(private root: THREE.Group, private ocean: THREE.Mesh, private invalidate: () => void) {}

  add(kind: Basin['kind'], anchor: DestructiblePart) {
    const center = new THREE.Vector3().setFromMatrixPosition(anchor.matrix)
    const scale = new THREE.Vector3().setFromMatrixScale(anchor.matrix)
    const fountain = kind === 'fountain'
    center.y += scale.y / 2
    if (!fountain) {
      const bounds = new THREE.Box3(new THREE.Vector3(-.5,-.5,-.5), new THREE.Vector3(.5,.5,.5))
      bounds.applyMatrix4(anchor.matrix).getSize(scale)
    }
    const outline = fountain
      ? Array.from({length: 24}, (_, i) => new THREE.Vector2(center.x + Math.cos(i*Math.PI/12)*scale.x,
        center.z + Math.sin(i*Math.PI/12)*scale.z))
      : rectangle(center.x, center.z, scale.x/2, scale.z/2)
    const shape = new THREE.Shape(outline.map(p => new THREE.Vector2(p.x, -p.y)))
    const fallback = new THREE.Mesh(new THREE.ShapeGeometry(shape), this.ocean.material)
    fallback.name = kind + ' water'
    fallback.rotation.x = -Math.PI/2
    fallback.position.y = center.y + .09
    fallback.userData.worldSpaceEffect = true
    this.root.add(fallback)
    this.basins.push({kind, anchor, center, outline, fallback})
  }

  update(dt: number, camera: THREE.Vector3, parts: ReadonlyMap<string,WaterBodyPart> | undefined,
    reduced: boolean, jets: THREE.BufferAttribute) {
    const p = parts?.get('pelvis')?.body.translation()
    let next: Basin | 'ocean' | undefined
    for (const basin of this.basins) {
      const {mesh, index} = basin.anchor
      if (!mesh || index === undefined) continue
      mesh.getMatrixAt(index, this.matrix)
      const intact = this.matrix.elements[15] === 1 && this.matrix.elements[0] ** 2 + this.matrix.elements[2] ** 2 > .01
        && Math.abs(this.matrix.elements[13] - basin.anchor.matrix.elements[13]) < .01
      basin.fallback.visible = intact && (this.current !== basin || this.volume?.state !== 'volumetric')
      if (intact && p && basin.center.distanceToSquared(p) < 28**2 && camera.distanceToSquared(basin.center) < 95**2) next = basin
    }
    if (!next && p && Math.abs(p.y - SEA_LEVEL) < 20 && offshore(p.x,p.z,16)
      && Math.max(Math.abs(p.x), Math.abs(p.z)) < SEA_HALF && camera.distanceToSquared(p) < 75**2) next = 'ocean'
    if (next !== this.current) {
      this.volume?.dispose()
      this.volume = undefined
      this.current = next
      if (next && p) {
        this.volume = next === 'ocean'
          ? new ParkPond(this.root, rectangle(p.x,p.z,PATCH,PATCH), SEA_FLOOR, this.ocean, this.invalidate, 'ocean')
          : new ParkPond(this.root, next.outline, next.center.y - .31, next.fallback, this.invalidate, next.kind)
        this.volume.setNight(this.night)
      }
    }
    if (!this.volume || !p) return
    if (next === 'ocean' && Math.hypot(p.x-this.volume.center.x,p.z-this.volume.center.z) > PATCH*.55) {
      this.volume.recenter(p.x,p.z)
    }
    this.volume.update(dt, camera, parts, reduced, next !== 'ocean' && next?.kind === 'fountain' ? jets : undefined)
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
    for (const basin of this.basins) {
      basin.fallback.removeFromParent()
      basin.fallback.geometry.dispose()
    }
  }
}
