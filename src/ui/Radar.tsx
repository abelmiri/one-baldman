import { useLayoutEffect, useRef } from 'react'
import type { ClothLab } from '../game/ClothLab'
import type { FlightTelemetry } from '../game/GameTypes'
import {
  OUTER_ROAD_HALF,
  OUTER_ROAD_RADIUS,
  OUTER_CONNECTORS,
  BRIDGE_CENTER,
  BRIDGE_JUNCTION,
  CITY_SCALE,
  ISLAND_HALF,
  ISLAND_RADIUS,
  CITY_STREETS,
  COASTAL_CONNECTORS,
  INNER_ROAD_HALF,
  INNER_ROAD_RADIUS,
  COASTAL_ROAD_HALF,
  COASTAL_ROAD_RADIUS,
} from '../game/world/cityLayout'

type Point = { x: number; z: number }
type Pixel = [number, number]
type Buildings = ClothLab['mapBuildings']

function loop(half: number, radius: number) {
  const points: Point[] = []
  for (let side = 0; side < 4; side++) {
    const center = half - radius
    for (let i = 0; i <= 12; i++) {
      const angle = ((side + i / 12) * Math.PI) / 2
      points.push({
        x: (side === 0 || side === 3 ? center : -center) + radius * Math.cos(angle),
        z: (side < 2 ? center : -center) + radius * Math.sin(angle),
      })
    }
  }
  return points
}

// Keep a sample between the bottom of the viewport and the camera so
// clamping points behind the camera never bends a visible road or shoreline.
function sampleGround(points: Point[], closed: boolean) {
  const samples: Point[] = []
  for (let i = 0; i < points.length; i++) {
    const a = points[i],
      b = points[i + 1] ?? (closed ? points[0] : a)
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 48))
    for (let j = 0; j < steps; j++) {
      samples.push({ x: a.x + ((b.x - a.x) * j) / steps, z: a.z + ((b.z - a.z) * j) / steps })
    }
  }
  if (closed) samples.push(points[0])
  return samples
}

const coast = sampleGround(loop(ISLAND_HALF, ISLAND_RADIUS), true)
const rings = [
  loop(INNER_ROAD_HALF, INNER_ROAD_RADIUS),
  loop(COASTAL_ROAD_HALF, COASTAL_ROAD_RADIUS),
  loop(OUTER_ROAD_HALF, OUTER_ROAD_RADIUS),
]
const streets = [
  ...CITY_STREETS,
  ...COASTAL_CONNECTORS,
  ...OUTER_CONNECTORS,
  [BRIDGE_JUNCTION, BRIDGE_JUNCTION, BRIDGE_CENTER, BRIDGE_CENTER],
].map(([x, z, endX, endZ]) => [
  { x, z },
  { x: endX, z: endZ },
])

const roads = [...rings, ...streets].map(points => sampleGround(points, points.length > 2))

function draw(ctx: CanvasRenderingContext2D, buildings: Buildings, { x, z, heading }: FlightTelemetry) {
  const sin = Math.sin(heading),
    cos = Math.cos(heading)
  const px = x / CITY_SCALE,
    pz = z / CITY_SCALE
  const forward = (p: Point) => (p.x - px) * sin + (p.z - pz) * cos
  // Elevated chase camera. Keep the player's ground position at (90, 84).
  function project(p: Point, height = 0): Pixel {
    const right = (p.z - pz) * sin - (p.x - px) * cos
    const depth = forward(p)
    const scale = 160 / Math.max(20, 96 + 0.8 * depth - 0.6 * height)
    return [90 + right * scale, 84 - (0.6 * depth + 0.8 * height) * scale]
  }
  function polygon(points: Pixel[], fill: string) {
    ctx.beginPath()
    for (const pt of points) ctx.lineTo(...pt)
    ctx.closePath()
    ctx.fillStyle = fill
    ctx.fill()
    ctx.stroke()
  }
  ctx.setTransform(2, 0, 0, 2, 0, 0)
  ctx.clearRect(0, 0, 180, 120)
  ctx.lineJoin = 'round'
  ctx.lineWidth = 1
  ctx.strokeStyle = '#97ddff99'
  polygon(
    coast.map(p => project(p)),
    '#488ec533',
  )
  ctx.beginPath()
  for (const road of roads) {
    ctx.moveTo(...project(road[0]))
    for (let i = 1; i < road.length; i++) ctx.lineTo(...project(road[i]))
  }
  ctx.strokeStyle = '#83ceff55'
  ctx.lineWidth = 3
  ctx.stroke()
  ctx.strokeStyle = '#c4ecff99'
  ctx.lineWidth = 0.55
  ctx.stroke()

  const visible = buildings
    .map(b => ({ ...b, depth: (forward(b.corners[0]) + forward(b.corners[2])) / 2 }))
    .filter(b => b.depth > -65 && b.depth < 250)
    .sort((a, b) => b.depth - a.depth)
  for (const { corners, height, depth } of visible) {
    const base = corners.map(p => project(p))
    if (base.every(([u]) => u < 0) || base.every(([u]) => u > 180)) continue
    // Compress skyscrapers to keep their roofs below the chase camera.
    const roofHeight = height > 20 ? 20 + (height - 20) * 0.16 : height
    const roof = corners.map(p => project(p, roofHeight))
    ctx.globalAlpha = Math.min(1, (250 - depth) / 140)
    ctx.strokeStyle = '#a5e1ffbd'
    ctx.lineWidth = 0.7
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4
      const [u, v] = base[i],
        [r, s] = base[j]
      if ((r - u) * (roof[i][1] - v) > (s - v) * (roof[i][0] - u)) {
        polygon([base[i], base[j], roof[j], roof[i]], i % 2 ? '#5bbcff66' : '#81ccff88')
      }
    }
    polygon(roof, '#a7e2ff99')
  }
  ctx.globalAlpha = 1
  ctx.strokeStyle = '#b8ebff99'
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.ellipse(90, 85, 13, 8, 0, 0, Math.PI * 2)
  ctx.stroke()
  ctx.strokeStyle = '#10395d'
  ctx.lineWidth = 1.6
  polygon(
    [
      [90, 75],
      [97, 91],
      [90, 88],
      [83, 91],
    ],
    '#e3f7ff',
  )
}

export default function Radar({
  telemetry,
  buildings,
  onOpen,
}: {
  telemetry: FlightTelemetry
  buildings?: Buildings
  onOpen: () => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const { x, z, heading } = telemetry
  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (ctx && buildings) draw(ctx, buildings, telemetry)
  }, [buildings, x, z, heading])
  return (
    <button className="radar" type="button" onClick={onOpen} aria-label="باز کردن نقشهٔ شهر">
      <canvas ref={canvas} width={360} height={240} aria-hidden="true" />
    </button>
  )
}
