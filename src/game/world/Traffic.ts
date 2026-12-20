import * as THREE from 'three'
import RAPIER from '@dimforge/rapier3d'
import {
  CITY_SCALE as S,
  STREET_OBJECT_SCALE as V,
  CITY_STREETS,
  COASTAL_CONNECTORS,
  OUTER_CONNECTORS,
  BRIDGE_CENTER,
  BRIDGE_JUNCTION,
  INNER_ROAD_HALF,
  INNER_ROAD_RADIUS,
  COASTAL_ROAD_HALF,
  COASTAL_ROAD_RADIUS,
  OUTER_ROAD_HALF,
  OUTER_ROAD_RADIUS,
} from './cityLayout'

const lane = 1.85
type Street = readonly [number, number, number, number]
type Point = { x: number; z: number }
type Pose = Point & { dx: number; dz: number }

// Sample the two lanes once in layout units. Distance along each lane is
// independent of frame time, so individual cars can brake and resume.
class Lane {
  readonly points: Point[]
  readonly length: number
  constructor(length: number, sample: (distance: number) => Point) {
    const n = Math.ceil(length * 4)
    this.points = Array.from({ length: n }, (_, i) => sample((length * i) / n))
    this.length = length
  }

  at(distance: number, shift = 0): Pose {
    const n = this.points.length
    const t = ((distance % this.length) * n) / this.length
    const i = Math.floor(t),
      f = t - i
    const a = this.points[i],
      b = this.points[(i + 1) % n]
    const prev = this.points[(i + n - 1) % n],
      next = this.points[(i + 2) % n]
    const x = (b.x - prev.x) * (1 - f) + (next.x - a.x) * f
    const z = (b.z - prev.z) * (1 - f) + (next.z - a.z) * f
    const len = Math.hypot(x, z),
      dx = x / len,
      dz = z / len
    return { x: a.x + (b.x - a.x) * f + dz * shift, z: a.z + (b.z - a.z) * f - dx * shift, dx, dz }
  }
}

// Turn back inside the road ends, leaving the crossing lanes clear.
function street([x, z, endX, endZ]: Street, bridge = false) {
  const length = Math.hypot(endX - x, endZ - z)
  const dx = (endX - x) / length,
    dz = (endZ - z) / length
  const straight = length - 7 - (bridge ? 6.5 : 7)
  const half = straight + Math.PI * lane
  return new Lane(2 * half, d => {
    const side = d < half ? 1 : -1
    const u = d % half,
      angle = Math.max(0, u - straight) / lane
    const along = 7 + (side > 0 ? 0 : straight) + side * (Math.min(u, straight) + lane * Math.sin(angle))
    const across = side * lane * Math.cos(angle)
    return { x: x + along * dx - across * dz, z: z + along * dz + across * dx }
  })
}

export function trafficRoutes(rounded: (half: number, radius: number) => THREE.CurvePath<THREE.Vector3>) {
  const cars: Driver[] = []
  function add(path: Lane, count: number, phase = 0.38) {
    for (let i = 0; i < count; i++) {
      let start = ((i + phase) * path.length) / count
      // Avoid placing two cars on the same crossing at startup.
      for (let attempt = 0; ; attempt++) {
        const p = path.at(start)
        if (!cars.some(c => Math.hypot(c.pose.x - p.x, c.pose.z - p.z) < 4.7)) break
        if (attempt >= path.length) throw new Error('No safe traffic spawn on lane')
        start += 1
      }
      cars.push(new Driver(path, start, cars.length))
    }
  }
  for (const [half, radius, count] of [
    [INNER_ROAD_HALF, INNER_ROAD_RADIUS, 7],
    [COASTAL_ROAD_HALF, COASTAL_ROAD_RADIUS, 9],
    [OUTER_ROAD_HALF, OUTER_ROAD_RADIUS, 12],
  ]) {
    const route = rounded(half, radius),
      length = route.getLength()
    for (const dir of [1, -1]) {
      add(
        new Lane(length, d => {
          const t = dir === 1 ? d / length : 1 - d / length
          const p = route.getPointAt(t),
            v = route.getTangentAt(t)
          return { x: p.x - v.z * lane * dir, z: p.z + v.x * lane * dir }
        }),
        count,
        dir === 1 ? 0.2 : 0.55,
      )
    }
  }
  CITY_STREETS.forEach((s, i) => add(street(s), [6, 6, 4, 6, 4, 3, 3][i]))
  for (const s of [...COASTAL_CONNECTORS, ...OUTER_CONNECTORS]) add(street(s), 1, 0.2 + (cars.length % 2) * 0.5)
  const end = BRIDGE_CENTER + 21 / Math.SQRT2
  add(street([BRIDGE_JUNCTION, BRIDGE_JUNCTION, end, end], true), 2)
  return cars
}

// Separating axes of the two car footprints, including a small safety margin.
function overlaps(a: Pose, b: Pose) {
  const x = b.x - a.x,
    z = b.z - a.z
  const cos = Math.abs(a.dx * b.dx + a.dz * b.dz)
  const sin = Math.abs(a.dx * b.dz - a.dz * b.dx)
  const length = 2.12 * (1 + cos) + sin
  const width = 1 + cos + 2.12 * sin
  return (
    Math.abs(x * a.dx + z * a.dz) < length &&
    Math.abs(x * a.dz - z * a.dx) < width &&
    Math.abs(x * b.dx + z * b.dz) < length &&
    Math.abs(x * b.dz - z * b.dx) < width
  )
}

const bumper = new RAPIER.Cuboid(1.02 * V, 0.73 * V, 2.1 * V)
function clearance(world: RAPIER.World, p: Pose, range: number) {
  const half = Math.atan2(p.dx, p.dz) / 2
  // Traffic is checked separately against its planned poses, including turns.
  const hit = world.castShape(
    { x: p.x * S, y: 0.86 * V, z: p.z * S },
    { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) },
    { x: p.dx * S, y: 0, z: p.dz * S },
    bumper,
    0,
    range,
    true,
    RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
    undefined,
    undefined,
    undefined,
    collider => !(collider.parent()?.userData instanceof Driver),
  )
  return hit?.time_of_impact ?? Infinity
}

function nearPlayer(p: Pose, player: THREE.Vector3) {
  if (player.y > 1.65 * V + 1.6 || player.y < -2) return false
  const x = player.x / S - p.x,
    z = player.z / S - p.z
  const ahead = x * p.dx + z * p.dz
  return ahead > 0 && ahead < 4.1 && Math.abs(x * p.dz - z * p.dx) < 1.6
}

type Vehicle = { driver: Driver; owner: { damaged: boolean } }

export class Driver {
  pose: Pose
  previous: Pose
  private distance: number
  private velocity = 5
  private wait = 0
  private scan = 0
  private gap = Infinity
  private passing = -1

  constructor(
    private path: Lane,
    private start: number,
    private id: number,
  ) {
    this.distance = start
    this.previous = this.pose = path.at(start)
  }

  reset() {
    this.distance = this.start
    this.previous = this.pose = this.path.at(this.start)
    this.velocity = 5
    this.wait = this.scan = 0
    this.gap = Infinity
    this.passing = -1
  }

  private predict(d: number, pass = this.passing) {
    if (pass < 0) return this.path.at(this.distance + d)
    const u = pass + d
    const blend = THREE.MathUtils.smoothstep(Math.min(u, 18 - u), 0, 6)
    const q = this.path.at(this.distance + d, 2 * lane * blend)
    const t = Math.min(u, 18 - u) / 6
    const slope = t > 0 && t < 1 ? 2 * lane * t * (1 - t) * (u < 9 ? 1 : -1) : 0
    const norm = Math.hypot(1, slope)
    return { x: q.x, z: q.z, dx: (q.dx + slope * q.dz) / norm, dz: (q.dz - slope * q.dx) / norm }
  }

  private canPass(world: RAPIER.World, cars: Vehicle[], player: THREE.Vector3) {
    const p = this.pose
    for (const { driver: other, owner } of cars) {
      if (other === this || owner.damaged) continue
      const x = other.pose.x - p.x,
        z = other.pose.z - p.z
      const ahead = x * p.dx + z * p.dz,
        across = x * p.dz - z * p.dx
      if (ahead > -5 && ahead < 43 && across > 1 && across < 7) return false
    }
    for (let d = 0; d <= 18; d += 0.75) {
      const q = this.predict(d, 0)
      const road = this.path.at(this.distance + d)
      if (road.dx * p.dx + road.dz * p.dz < 0.995 || nearPlayer(q, player) || clearance(world, q, 0.4) < Infinity)
        return false
      if (cars.some(c => c.driver !== this && !c.owner.damaged && overlaps(q, c.driver.pose))) return false
    }
    return true
  }

  step(dt: number, world: RAPIER.World, cars: Vehicle[], player: THREE.Vector3) {
    const p = (this.previous = this.pose)
    this.scan -= dt
    const scanning = this.scan <= 0
    if (scanning) {
      this.scan = 0.1 + (this.id % 7) * 0.003
      this.gap = clearance(world, p, this.passing < 0 ? 8 : 1.5)
    }
    let stop = nearPlayer(p, player)
    let passable = this.gap <= 6.5
    const next = this.predict(0.18)
    for (const { driver: other, owner } of cars) {
      if (other === this || owner.damaged) continue
      const q = other.pose,
        x = q.x - p.x,
        z = q.z - p.z
      if (Math.abs(x) > 12 || Math.abs(z) > 12) continue
      const ahead = x * p.dx + z * p.dz
      if (overlaps(next, q)) stop = true
      if (ahead <= 0) continue
      const alignment = p.dx * q.dx + p.dz * q.dz
      if (alignment > 0.85 && Math.abs(x * p.dz - z * p.dx) < 2.1) {
        if (ahead < 5.4) stop = true
        if (ahead < 10.5 && other.wait > 1) passable = true
      }
      // Yield before entering a crossing. Break simultaneous arrivals by ID.
      if (Math.abs(alignment) < 0.5) {
        const approach = -x * q.dx - z * q.dz
        if (
          ahead < 4.2 &&
          approach > -3.4 &&
          approach < 7 &&
          (approach < 3.5 || approach < ahead || (approach === ahead && other.id < this.id))
        )
          stop = true
      }
    }
    if (!stop && scanning && passable && this.passing < 0 && this.canPass(world, cars, player)) {
      this.passing = 0
    }
    // Leave room to steer around a blockage while waiting for opposing traffic.
    if (passable && this.passing < 0) {
      const forward = this.predict(7)
      if (forward.dx * p.dx + forward.dz * p.dz > 0.995) stop = true
    }
    const speed = stop ? 0 : Math.min(5, Math.max(0, (this.gap - 0.6) * 2))
    this.velocity = Math.min(speed, this.velocity + 6 * dt)
    this.wait = this.velocity < 0.1 ? this.wait + dt : 0
    const travel = this.velocity * dt
    if (!travel) return
    this.pose = this.predict(travel)
    this.distance += travel
    this.gap -= travel
    if (this.passing >= 0) {
      this.passing += travel
      if (this.passing >= 18) this.passing = -1
    }
  }
}
