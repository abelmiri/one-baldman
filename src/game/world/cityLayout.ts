export const BASE_PROP_SCALE = 1.12
export const STREET_OBJECT_SCALE = BASE_PROP_SCALE * 1.2
export const CITY_SCALE = 2.25
export const GROUND_HEIGHT = 0.04 * CITY_SCALE
const AREA_MULTIPLIER = 4
const shorelineScale = Math.sqrt(AREA_MULTIPLIER)

export const ISLAND_HALF = 101 * shorelineScale
export const ISLAND_RADIUS = 33 * shorelineScale
export const SHORE_HALF = 99 * shorelineScale
export const SHORE_RADIUS = 31 * shorelineScale
export const INNER_ROAD_HALF = 83
export const INNER_ROAD_RADIUS = 21
export const COASTAL_ROAD_HALF = 118
export const COASTAL_ROAD_RADIUS = 30

// Each line stores x1, z1, x2 and z2 in city layout coordinates.
export const CITY_STREETS = [
  [-83, -31, 83, -31],
  [-83, 15, 83, 15],
  [-42, 57, 61, 57],
  [-42, -83, -42, 83],
  [17, -31, 17, 57],
  [61, 15, 61, 83],
  [48, -83, 48, -31],
] as const

export const COASTAL_CONNECTORS = [
  [-COASTAL_ROAD_HALF, -31, -INNER_ROAD_HALF, -31],
  [INNER_ROAD_HALF, 15, COASTAL_ROAD_HALF, 15],
  [48, -COASTAL_ROAD_HALF, 48, -INNER_ROAD_HALF],
  [-42, INNER_ROAD_HALF, -42, COASTAL_ROAD_HALF],
] as const

export const OUTER_ROAD_HALF = 155
export const OUTER_ROAD_RADIUS = 40
export const OUTER_CONNECTORS = [-80, -40, 0, 40, 80].flatMap(offset =>
  [-1, 1].flatMap(side => {
    const start = side * COASTAL_ROAD_HALF,
      end = side * OUTER_ROAD_HALF
    return [
      [start, offset, end, offset],
      [offset, start, offset, end],
    ] as const
  }),
)

// Midpoints of the quadratic bends on the southeast diagonal.
export const BRIDGE_CENTER = SHORE_HALF - SHORE_RADIUS / 4
export const BRIDGE_JUNCTION = OUTER_ROAD_HALF - OUTER_ROAD_RADIUS / 4
