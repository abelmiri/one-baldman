import * as THREE from 'three'
import type { Destructible } from './Destructible'
import type { FireEffects } from '../effects/FireEffects'
import { GrassScorch } from '../effects/GrassScorch.ts'
import { GROUND_HEIGHT } from '../world/cityLayout.ts'

type Source = { point: THREE.Vector3; delay: number; age: number; step: number; angle: number; tree?: Destructible }

/** Each burning patch heats a few neighbours, then becomes spent fuel. */
export class VegetationSpread {
  private lawns: THREE.Box3[] = []
  private trees = new Map<Destructible, THREE.Vector3>()
  private spent = new Set<string>()
  private sources: Source[] = []
  private scorch: GrassScorch
  private probe = new THREE.Vector3()

  private fire: FireEffects
  private lightTree: (tree: Destructible, point: THREE.Vector3) => void
  private blocked: (point: THREE.Vector3) => boolean

  constructor(
    root: THREE.Group,
    fire: FireEffects,
    lightTree: (tree: Destructible, point: THREE.Vector3) => void,
    blocked: (point: THREE.Vector3) => boolean,
  ) {
    this.fire = fire
    this.lightTree = lightTree
    this.blocked = blocked
    this.scorch = new GrassScorch(root)
  }

  addLawn(bounds: THREE.Box3) {
    this.lawns.push(bounds.clone())
  }

  addTree(tree: Destructible) {
    if (this.trees.has(tree) || !tree.parts.length) return
    const base = new THREE.Vector3().setFromMatrixPosition(tree.parts[0].matrix)
    base.y = GROUND_HEIGHT
    this.trees.set(tree, base)
  }

  private lawnAt(p: THREE.Vector3) {
    return this.lawns.find(
      ({ min, max }) => p.x >= min.x && p.x <= max.x && p.z >= min.z && p.z <= max.z && Math.abs(p.y - max.y) < 0.45,
    )
  }

  private schedule(point: THREE.Vector3, tree?: Destructible) {
    this.sources.push({
      point: point.clone(),
      step: 0,
      age: 0,
      delay: 1.4 + Math.random() * 0.7,
      angle: Math.random() * Math.PI * 2,
      tree,
    })
  }

  treeLit(tree: Destructible) {
    const base = this.trees.get(tree)
    if (base && !tree.damaged && !this.blocked(base)) this.schedule(base, tree)
  }

  ignite(point: THREE.Vector3) {
    const lawn = this.lawnAt(point)
    if (!lawn || this.blocked(point)) return false
    const key = Math.round(point.x / 1.5) + ':' + Math.round(point.z / 1.5)
    if (!this.spent.has(key) && this.fire.igniteGround(point)) {
      this.spent.add(key)
      this.scorch.mark(point, lawn.max.y)
      this.schedule(point)
    }
    return true
  }

  extinguish = (point: THREE.Vector3, owner?: object) => {
    this.sources = this.sources.filter(source =>
      owner ? source.tree !== owner : source.tree || !source.point.equals(point),
    )
  }

  private clearPath(a: THREE.Vector3, b: THREE.Vector3, canopy = false) {
    const steps = Math.ceil(a.distanceTo(b) / 0.65)
    for (let i = 1; i <= steps; i++) {
      const p = this.probe.lerpVectors(a, b, i / steps)
      if (this.blocked(p) || (!canopy && i < steps && !this.lawnAt(p))) return false
    }
    return true
  }

  update(dt: number) {
    if (dt <= 0) return
    // Visit only pre-existing sources. Newly lit neighbours must wait their own turn.
    for (let i = this.sources.length - 1; i >= 0; i--) {
      const source = this.sources[i]
      source.age += dt
      if (source.age >= 8 || source.tree?.damaged) {
        this.sources.splice(i, 1)
        continue
      }
      source.delay -= dt
      if (source.delay > 0) continue
      if (!this.fire.canSpread) continue
      if (++source.step >= 3) this.sources.splice(i, 1)
      if (this.blocked(source.point)) continue
      source.delay = 1.2 + Math.random() * 0.7
      if (source.step === 1) {
        for (const [tree, base] of this.trees) {
          if (!this.fire.canSpread) break
          if (
            tree === source.tree ||
            tree.damaged ||
            base.distanceToSquared(source.point) > (source.tree ? 6 : 3.2) ** 2
          )
            continue
          if (this.clearPath(source.point, base, !!source.tree)) this.lightTree(tree, base)
        }
        if (source.tree && this.fire.canSpread) this.ignite(source.point)
      }
      if (!this.fire.canSpread) continue
      const angle = source.angle + (source.step * 2 * Math.PI) / 3
      const next = source.point.clone()
      next.x += Math.cos(angle) * 2.15
      next.z += Math.sin(angle) * 2.15
      if (this.clearPath(source.point, next)) this.ignite(next)
    }
  }

  reset() {
    this.sources.length = 0
    this.spent.clear()
    this.trees.clear()
    this.scorch.reset()
  }

  dispose() {
    this.scorch.dispose()
  }
}
