import { fountain, type FountainSpray } from '../fluid/Fountain'
import { makeWaterMaterial } from '../fluid/OceanSurface'
import { WaterWeather } from '../fluid/WaterWeather'
import { BreathField } from '../effects/BlowEffect'
import { CityWater, SEA_FLOOR, SEA_HALF, SEA_LEVEL, offshore, oceanWaterHeight } from '../fluid/CityWater'
import type { WaterBodyPart } from '../hero/Ragdoll'
import { ParkPond } from '../fluid/ParkPond'
import { trafficRoutes, type Driver } from './Traffic'
import * as THREE from 'three'
import RAPIER from '@dimforge/rapier3d'
import { CityTextures, type CitySurface } from './CityTextures'
import { LaserDestruction } from '../destruction/LaserDestruction'
import type { Destructible, DestructiblePart } from '../destruction/Destructible'
import { buildingShell, type ShellCell } from './BuildingShell'
import { CIVIC_SUPPORT_LENGTH, civicShell, fountainSectors } from './CivicShell'
import { CameraOcclusion } from './CameraOcclusion'
import {
  OUTER_ROAD_HALF,
  OUTER_ROAD_RADIUS,
  OUTER_CONNECTORS,
  BRIDGE_CENTER,
  BRIDGE_JUNCTION,
  CITY_SCALE,
  BASE_PROP_SCALE,
  STREET_OBJECT_SCALE,
  GROUND_HEIGHT,
  ISLAND_HALF,
  ISLAND_RADIUS,
  SHORE_HALF,
  SHORE_RADIUS,
  INNER_ROAD_HALF,
  INNER_ROAD_RADIUS,
  COASTAL_ROAD_HALF,
  COASTAL_ROAD_RADIUS,
  CITY_STREETS,
  COASTAL_CONNECTORS,
} from './cityLayout'

type RoofUse = 'helipad' | 'pool' | 'cafe'
type Shape = 'bulb' | 'box' | 'sphere' | 'rock' | 'cylinder' | 'cone' | 'roof' | 'dome'
type Instance = DestructiblePart & { surface: CitySurface | null; buildingOwner?: Destructible }
type BuildingBounds = { origin: THREE.Vector3; inverseRotation: THREE.Quaternion; bounds: THREE.Box3 }
type Obstacle = {
  center: THREE.Vector3
  half: THREE.Vector3
  rotation: THREE.Quaternion
  inverse: THREE.Quaternion
  shape: RAPIER.Shape
  landing: boolean
  order: number
  owner?: Destructible
}
const CELL_SIZE = 12
const RENDER_CELL_SIZE = 64
const cellKey = (x: number, z: number) => (x + 1024) * 2048 + z + 1024
const C = {
  grass: '#70a64b',
  lawn: '#83b854',
  hedge: '#38723f',
  leaf: '#468741',
  lime: '#94bd43',
  bark: '#765039',
  stone: '#e5d4b8',
  path: '#ead3ad',
  road: '#535c70',
  white: '#fff2db',
  trim: '#f3e5cd',
  glass: '#38718a',
  roof: '#536780',
  brick: '#cb7b5d',
  metal: '#344b4b',
}

/** A deterministic, instanced, world-scale interpretation of the reference map. */
export class City {
  readonly root = new THREE.Group()
  readonly destruction: LaserDestruction
  private fireBreaks: THREE.Box3[] = []
  private vegetationSurfaces: THREE.Mesh[] = []
  private structureOwner?: Destructible
  private fixtureOwner?: Destructible
  private fountain?: Destructible
  private batches = new Map<Shape, Instance[]>()
  private occlusion = new CameraOcclusion()
  private occlusionFragments: THREE.Mesh[] = []
  readonly mapBuildings: { corners: THREE.Vector3[]; height: number }[] = []
  private buildingBounds = new Map<Destructible, BuildingBounds>()
  private treeColliders = new Map<Destructible, RAPIER.ColliderDesc[]>()
  private obstacles: Obstacle[] = []
  private obstacleCells = new Map<number, Obstacle[]>()
  private candidates: Obstacle[] = []
  private candidateSet = new Set<Obstacle>()
  private local = new THREE.Vector3()
  private localStep = new THREE.Vector3()
  private travelStep = new THREE.Vector3()
  private supportRay = new RAPIER.Ray(new THREE.Vector3(), new THREE.Vector3(0, -1, 0))
  private trafficTime = 0
  private trafficStep = 0
  private geometries: Record<Shape, THREE.BufferGeometry> = {
    bulb: new THREE.SphereGeometry(1, 8, 6),
    box: new THREE.BoxGeometry(1, 1, 1),
    sphere: new THREE.SphereGeometry(1, 8, 6),
    rock: new THREE.IcosahedronGeometry(1, 1),
    cylinder: new THREE.CylinderGeometry(1, 1, 1, 12),
    cone: new THREE.ConeGeometry(1, 1, 8),
    dome: new THREE.SphereGeometry(1, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2),
    roof: this.roofGeometry(),
  }
  private material = new THREE.MeshStandardMaterial({ roughness: 0.84, metalness: 0.02 })
  private textures: CityTextures
  private transform = new THREE.Matrix4()
  private randomState = 7319
  private shellLayouts = new Map<string, ShellCell[]>()
  private water: THREE.ShaderMaterial
  private readonly waterWeather = new WaterWeather()
  private cityWater: CityWater
  private parkPond?: ParkPond
  private lamps = new THREE.MeshStandardMaterial({ color: '#ffffff', emissive: '#ffc569', emissiveIntensity: 0.35 })
  private readonly hiddenLampMatrix = new THREE.Matrix4().makeScale(0, 0, 0)
  private streetLampPools?: {
    mesh: THREE.InstancedMesh
    owners: Destructible[]
    matrices: THREE.Matrix4[]
    hidden: boolean[]
  }
  private glow = new THREE.MeshBasicMaterial({ color: '#ffc773', transparent: true, opacity: 0, depthWrite: false })
  private nightLights: THREE.PointLight[] = []
  private jets: FountainSpray
  private traffic: { mesh: THREE.Group; driver: Driver; owner: Destructible; body?: RAPIER.RigidBody }[] = []
  private route: THREE.CurvePath<THREE.Vector3>

  constructor(
    scene: THREE.Scene,
    anisotropy = 1,
    invalidate: () => void = () => {},
    dust?: (
      point: THREE.Vector3Like,
      normal: THREE.Vector3Like,
      speed: number,
      width?: number,
      recoil?: boolean,
    ) => void,
    private breath = new BreathField(),
  ) {
    const waterPoint = new THREE.Vector3()
    this.destruction = new LaserDestruction(
      this.root,
      dust,
      point =>
        this.beamWaterContact(point, point, waterPoint) ||
        this.fireBreaks.some(bounds => bounds.containsPoint(point)) ||
        !!this.buildingAt(point),
    )
    this.textures = new CityTextures(anisotropy, invalidate)
    this.root.name = 'Reference city'
    this.transform.makeScale(CITY_SCALE, CITY_SCALE, CITY_SCALE)
    scene.add(this.root)
    this.water = makeWaterMaterial(breath, this.waterWeather)
    this.route = this.roundedRoute(INNER_ROAD_HALF, INNER_ROAD_RADIUS)
    this.cityWater = new CityWater(this.root, this.terrain(), invalidate)
    this.streets()
    this.civicQuarter()
    this.park(invalidate)
    this.neighborhoods()
    this.landscaping()
    this.streetFurniture()
    this.coastalDistricts()
    this.outerDistricts()
    this.bridge()
    // These standalone meshes and lights are built outside the instanced transform.
    for (const object of this.root.children) {
      if (object.userData.worldSpaceEffect) continue
      object.position.multiplyScalar(CITY_SCALE)
      object.scale.multiplyScalar(CITY_SCALE)
      if (object instanceof THREE.PointLight) object.distance *= CITY_SCALE
    }
    this.root.updateMatrixWorld(true)
    for (const mesh of this.vegetationSurfaces)
      this.destruction.registerVegetation(new THREE.Box3().setFromObject(mesh))
    this.flush()
    this.createTraffic()
    this.jets = this.cityWater.jets
    this.root.add(this.jets)
    // The city is static; only car roots and fountain vertices change at runtime.
    this.root.traverse(object => {
      object.updateMatrix()
      object.matrixAutoUpdate = false
    })
    this.traffic.forEach(car => {
      car.mesh.matrixAutoUpdate = true
    })
  }

  private rand() {
    this.randomState = (Math.imul(this.randomState, 1664525) + 1013904223) >>> 0
    return this.randomState / 4294967296
  }

  private at(x: number, z: number, rotation: number, build: () => void) {
    const previous = this.transform
    this.transform = previous
      .clone()
      .multiply(new THREE.Matrix4().makeTranslation(x, 0, z))
      .multiply(new THREE.Matrix4().makeRotationY(rotation))
    build()
    this.transform = previous
  }

  // Keep street-level objects in metres while their anchors follow the city grid.
  private atMeters(x: number, z: number, angle: number, build: () => void, base = -0.035, scale = STREET_OBJECT_SCALE) {
    this.at(x, z, angle, () => {
      this.transform.scale(new THREE.Vector3().setScalar(1 / CITY_SCALE))
      this.transform.multiply(new THREE.Matrix4().makeTranslation(0, base, 0))
      this.transform.scale(new THREE.Vector3().setScalar(scale))
      build()
    })
  }

  private put(
    shape: Shape,
    color: string,
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    rotation = 0,
    surface: CitySurface | null = null,
    cameraWall = false,
    structural = true,
  ) {
    const matrix = new THREE.Matrix4().compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromAxisAngle(THREE.Object3D.DEFAULT_UP, rotation),
      new THREE.Vector3(sx, sy, sz),
    )
    matrix.premultiply(this.transform)
    if (!this.batches.has(shape)) this.batches.set(shape, [])
    const buildingOwner = cameraWall && this.structureOwner?.kind === 'building' ? this.structureOwner : undefined
    const instance: Instance = {
      matrix,
      color: new THREE.Color(color),
      surface,
      geometry: this.geometries[shape],
      buildingOwner,
      structural,
    }
    this.batches.get(shape)!.push(instance)
    if (this.structureOwner?.kind !== 'tree' && [C.grass, C.lawn, C.hedge, C.leaf, C.lime, '#6d7b3b'].includes(color)) {
      instance.geometry.computeBoundingBox()
      this.destruction.registerVegetation(instance.geometry.boundingBox!.clone().applyMatrix4(matrix), false)
    } else if (shape === 'box' && (color === C.road || color === C.path)) {
      instance.geometry.computeBoundingBox()
      const bounds = instance.geometry.boundingBox!.clone().applyMatrix4(matrix)
      if (bounds.min.y <= GROUND_HEIGHT) {
        bounds.expandByVector(new THREE.Vector3(0, 0.3, 0))
        this.fireBreaks.push(bounds)
      }
    }
    // Ground paths stay in the static city even when the structure above is cut.
    if (
      this.structureOwner &&
      (this.fixtureOwner === this.structureOwner ||
        cameraWall ||
        y + sy / 2 > 0.3 ||
        (this.structureOwner.kind === 'building' && matrix.elements[13] > 0.3 * CITY_SCALE) ||
        ['rock', 'pebble', 'prop'].includes(this.structureOwner.kind))
    )
      this.structureOwner.parts.push(instance)
    if (this.fixtureOwner && this.fixtureOwner === this.structureOwner && structural) {
      this.obstacle(x, y, z, sx, sy, sz, true, shape)
    }
    return instance
  }

  private structure(kind: Destructible['kind'], build: () => void) {
    const previous = this.structureOwner
    const owner = this.destruction.create(kind)
    this.structureOwner = owner
    build()
    this.structureOwner = previous
    return owner
  }

  /** Register visible fixture primitives with matching physics and a shared
   * destruction owner. Terrain and road markings keep their static support. */
  private fixture(kind: 'building' | 'prop', build: () => void) {
    return this.structure(kind, () => {
      const previous = this.fixtureOwner
      this.fixtureOwner = this.structureOwner
      try {
        build()
      } finally {
        this.fixtureOwner = previous
      }
    })
  }

  private surfaceForColor(color: string): CitySurface | null {
    if (color === C.road) return 'asphalt'
    if (color === C.grass || color === C.lawn) return 'grass'
    if (color === C.stone || color === C.path) return 'paving'
    return null
  }

  private box(
    color: string,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    rotation = 0,
    surface = this.surfaceForColor(color),
    storeys?: number,
  ) {
    if (this.isBuildingVolume(w, h, d)) {
      const owner = this.structureOwner
      if (owner && !this.buildingBounds.has(owner)) {
        const parentPosition = new THREE.Vector3()
        const parentRotation = new THREE.Quaternion()
        this.transform.decompose(parentPosition, parentRotation, new THREE.Vector3())
        const localRotation = new THREE.Quaternion().setFromAxisAngle(THREE.Object3D.DEFAULT_UP, rotation)
        const center = new THREE.Vector3(x, y, z).applyMatrix4(this.transform)
        const inverseRotation = parentRotation.multiply(localRotation).invert()
        const wall = 0.24
        const bounds = new THREE.Box3(
          new THREE.Vector3(-w / 2 + wall, -h / 2 + 0.12, -d / 2 + wall).multiplyScalar(CITY_SCALE),
          new THREE.Vector3(w / 2 - wall, h / 2 - 0.24, d / 2 - wall).multiplyScalar(CITY_SCALE),
        )
        this.buildingBounds.set(owner, { origin: center, inverseRotation, bounds })
      }
      const cosine = Math.cos(rotation),
        sine = Math.sin(rotation)
      // Bake the footprint once in layout units, including any rotated parent block.
      const corners = [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ].map(([i, j]) =>
        new THREE.Vector3(x + (cosine * i * w + sine * j * d) / 2, 0, z + (cosine * j * d - sine * i * w) / 2)
          .applyMatrix4(this.transform)
          .divideScalar(CITY_SCALE),
      )
      this.mapBuildings.push({ corners, height: y + h / 2 })
      for (const cell of this.shellLayout(w, h, d, y - h / 2 > 0.1, storeys))
        this.put(
          'box',
          cell.role === 'wall' ? color : cell.role === 'floor' ? '#a29782' : '#c8bea9',
          x + cosine * cell.x + sine * cell.z,
          y + cell.y,
          z - sine * cell.x + cosine * cell.z,
          cell.w,
          cell.h,
          cell.d,
          rotation,
          cell.role === 'wall' ? surface : null,
          cell.role === 'wall',
        )
      return
    }
    this.put('box', color, x, y, z, w, h, d, rotation, surface)
  }

  private isBuildingVolume(w: number, h: number, d: number) {
    return this.structureOwner?.kind === 'building' && w >= 4 && d >= 4 && h >= 2
  }

  private shellLayout(w: number, h: number, d: number, includeBase: boolean, storeys?: number) {
    const key = `${w},${h},${d},${includeBase},${storeys}`
    let cells = this.shellLayouts.get(key)
    if (!cells) {
      cells = buildingShell(w, h, d, includeBase, storeys)
      this.shellLayouts.set(key, cells)
    }
    return cells
  }

  private obstacle(
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    landing = false,
    geometry: Shape = 'box',
    storeys?: number,
  ) {
    if (geometry === 'box' && this.isBuildingVolume(w, h, d)) {
      for (const cell of this.shellLayout(w, h, d, y - h / 2 > 0.1, storeys))
        this.obstacle(x + cell.x, y + cell.y, z + cell.z, cell.w, cell.h, cell.d, cell.role === 'floor')
      return
    }
    const center = new THREE.Vector3(x, y, z).applyMatrix4(this.transform)
    const rotation = new THREE.Quaternion()
    const scale = new THREE.Vector3()
    this.transform.decompose(new THREE.Vector3(), rotation, scale)
    const half = new THREE.Vector3(w, h, d).multiply(scale).multiplyScalar(geometry === 'sphere' ? 1 : 0.5)
    let shape: RAPIER.Shape = new RAPIER.Cuboid(half.x, half.y, half.z)
    if (geometry === 'sphere' && w === h && w === d) shape = new RAPIER.Ball(w * scale.x)
    else if (geometry !== 'box') {
      // Match the transformed vertices of the visible rock, roof or fixture.
      const source = this.geometries[geometry].getAttribute('position')
      const vertices = new Float32Array(source.count * 3)
      const bounds = new THREE.Box3()
      for (let i = 0; i < source.count; i++) {
        const point = new THREE.Vector3(source.getX(i) * w, source.getY(i) * h, source.getZ(i) * d).multiply(scale)
        point.toArray(vertices, i * 3)
        bounds.expandByPoint(point)
      }
      const offset = bounds.getCenter(new THREE.Vector3())
      bounds.getSize(half).multiplyScalar(0.5)
      center.add(offset.clone().applyQuaternion(rotation))
      for (let i = 0; i < source.count; i++) {
        vertices[i * 3] -= offset.x
        vertices[i * 3 + 1] -= offset.y
        vertices[i * 3 + 2] -= offset.z
      }
      shape = new RAPIER.ConvexPolyhedron(vertices)
    }
    const obstacle = {
      center,
      half,
      rotation,
      inverse: rotation.clone().invert(),
      shape,
      landing,
      order: this.obstacles.length,
      owner: this.structureOwner,
    }
    this.obstacles.push(obstacle)
    // Insert the rotated footprint into every overlapped cell, including long walls.
    const e = new THREE.Matrix4().makeRotationFromQuaternion(rotation).elements
    const extentX = Math.abs(e[0]) * half.x + Math.abs(e[8]) * half.z
    const extentZ = Math.abs(e[2]) * half.x + Math.abs(e[10]) * half.z
    for (
      let xCell = Math.floor((center.x - extentX) / CELL_SIZE);
      xCell <= Math.floor((center.x + extentX) / CELL_SIZE);
      xCell++
    ) {
      for (
        let zCell = Math.floor((center.z - extentZ) / CELL_SIZE);
        zCell <= Math.floor((center.z + extentZ) / CELL_SIZE);
        zCell++
      ) {
        const key = cellKey(xCell, zCell)
        if (!this.obstacleCells.has(key)) this.obstacleCells.set(key, [])
        this.obstacleCells.get(key)!.push(obstacle)
      }
    }
  }

  private roundShape(w: number, d: number, r: number) {
    const s = new THREE.Shape(),
      x = -w / 2,
      y = -d / 2
    s.moveTo(x + r, y)
    s.lineTo(x + w - r, y)
    s.quadraticCurveTo(x + w, y, x + w, y + r)
    s.lineTo(x + w, y + d - r)
    s.quadraticCurveTo(x + w, y + d, x + w - r, y + d)
    s.lineTo(x + r, y + d)
    s.quadraticCurveTo(x, y + d, x, y + d - r)
    s.lineTo(x, y + r)
    s.quadraticCurveTo(x, y, x + r, y)
    return s
  }

  private surface(shape: THREE.Shape, color: string, y: number, x = 0, z = 0) {
    const geometry = new THREE.ShapeGeometry(shape, 24)
    const surface = this.surfaceForColor(color)
    const mesh = new THREE.Mesh(
      surface ? this.textures.apply(geometry, surface) : geometry,
      surface ? this.textures.surfaceMaterial(color) : new THREE.MeshStandardMaterial({ color, roughness: 0.95 }),
    )
    if (surface === 'grass') this.vegetationSurfaces.push(mesh)
    mesh.rotation.x = -Math.PI / 2
    mesh.position.set(x, y, z)
    mesh.receiveShadow = true
    this.root.add(mesh)
    return mesh
  }

  private roundedRoute(half: number, radius: number) {
    const path = new THREE.CurvePath<THREE.Vector3>(),
      b = half - radius
    const v = (x: number, z: number) => new THREE.Vector3(x, 0, z)
    path.add(new THREE.LineCurve3(v(-b, -half), v(b, -half)))
    path.add(new THREE.QuadraticBezierCurve3(v(b, -half), v(half, -half), v(half, -b)))
    path.add(new THREE.LineCurve3(v(half, -b), v(half, b)))
    path.add(new THREE.QuadraticBezierCurve3(v(half, b), v(half, half), v(b, half)))
    path.add(new THREE.LineCurve3(v(b, half), v(-b, half)))
    path.add(new THREE.QuadraticBezierCurve3(v(-b, half), v(-half, half), v(-half, b)))
    path.add(new THREE.LineCurve3(v(-half, b), v(-half, -b)))
    path.add(new THREE.QuadraticBezierCurve3(v(-half, -b), v(-half, -half), v(-b, -half)))
    return path
  }

  private terrain() {
    const ocean = new THREE.Mesh(
      new THREE.PlaneGeometry((2 * SEA_HALF) / CITY_SCALE, (2 * SEA_HALF) / CITY_SCALE, 80, 80),
      this.water,
    )
    ocean.rotation.x = -Math.PI / 2
    ocean.position.y = SEA_LEVEL / CITY_SCALE
    this.root.add(ocean)
    const island = this.roundShape(ISLAND_HALF * 2, ISLAND_HALF * 2, ISLAND_RADIUS)
    const land = new THREE.Mesh(
      this.textures.apply(
        new THREE.ExtrudeGeometry(island, { depth: 2.5, bevelEnabled: false, curveSegments: 32 }),
        'grass',
      ),
      this.textures.surfaceMaterial(C.grass),
    )
    land.rotation.x = -Math.PI / 2
    land.position.y = -2.62
    land.receiveShadow = true
    this.root.add(land)
    const coast = this.roundedRoute(SHORE_HALF, SHORE_RADIUS)
    for (let i = 0; i < 320; i++) {
      const p = coast.getPointAt(i / 320)
      const size = 1 + this.rand() * 1.5
      const y = -1.1 + this.rand() * 0.4,
        angle = this.rand() * 6
      const underBridge = p.x > 90 && p.z > 90 && Math.abs(p.x - p.z) < 12
      if (!underBridge && y + size > 0.04)
        this.structure('rock', () =>
          this.at(p.x, p.z, angle, () => {
            this.put('rock', ['#a5a69a', '#bab6a3', '#8e968c'][i % 3], 0, y, 0, size * 1.4, size, size)
            this.obstacle(0, y, 0, size * 1.4, size, size, false, 'rock')
          }),
        )
      if (i % 3 === 0) {
        const inland = p.clone().multiplyScalar(0.978)
        if (inland.x < 90 || inland.z < 90 || Math.abs(inland.x - inland.z) > 10)
          this.tree(inland.x, inland.z, 0.65 + this.rand() * 0.3)
      }
    }
    // Put the inner face six world metres offshore, including around the rounded corners.
    const offset = 6 / CITY_SCALE + 0.35
    const guard = this.roundedRoute(ISLAND_HALF + offset, ISLAND_RADIUS + offset)
    for (let i = 0; i < 96; i++) {
      const a = guard.getPointAt(i / 96),
        b = guard.getPointAt((i + 1) / 96)
      const midX = (a.x + b.x) / 2,
        midZ = (a.z + b.z) / 2
      const bridgeDistance = Math.abs(midX - midZ) / Math.SQRT2
      if (midX > 90 && midZ > 90 && bridgeDistance < 5.5 + a.distanceTo(b) / 2) continue
      this.at(midX, midZ, Math.atan2(b.x - a.x, b.z - a.z), () =>
        this.obstacle(0, 35, 0, 0.7, 80, a.distanceTo(b) + 0.2),
      )
    }
    for (let i = 0; i < 280; i++) {
      const side = i % 4,
        along = (this.rand() * 2 - 1) * (SHORE_HALF - SHORE_RADIUS),
        outer = SHORE_HALF - 8 + this.rand() * 4
      const x = side < 2 ? along : side === 2 ? -outer : outer
      const z = side < 2 ? (side === 0 ? -outer : outer) : along
      this.structure('pebble', () => {
        this.put('sphere', ['#a8a397', '#c4b998', '#847e6f'][i % 3], x, 0.12, z, 0.18, 0.18, 0.18)
        this.obstacle(x, 0.12, z, 0.18, 0.18, 0.18, false, 'sphere')
      })
    }
    return ocean
  }

  private streets() {
    const sidewalk = this.roundShape(179, 179, 26)
    sidewalk.holes.push(new THREE.Path(this.roundShape(155, 155, 14).getPoints(32).reverse()))
    this.surface(sidewalk, C.stone, -0.07)
    const road = this.roundShape(174, 174, 23)
    road.holes.push(new THREE.Path(this.roundShape(158, 158, 15).getPoints(32).reverse()))
    this.surface(road, C.road, -0.045)
    const intersections = [-42, 17, 61]
    for (const [start, z, end] of CITY_STREETS.slice(0, 3)) {
      this.box(C.stone, (start + end) / 2, -0.08, z, end - start, 0.1, 12)
      this.box(C.road, (start + end) / 2, -0.015, z, end - start, 0.04, 8)
      for (let x = start + 2; x < end; x += 5) {
        if (intersections.some(ix => Math.abs(x - ix) < 7)) continue
        this.box('#e8d59a', x, 0.012, z, 2.4, 0.015, 0.1)
      }
      for (const edge of [-3.65, 3.65]) this.box(C.white, (start + end) / 2, 0.012, z + edge, end - start, 0.015, 0.09)
    }
    for (const [x, start, , end] of CITY_STREETS.slice(3)) {
      this.box(C.stone, x, -0.07, (start + end) / 2, 12, 0.1, end - start)
      this.box(C.road, x, 0.015, (start + end) / 2, 8, 0.04, end - start)
      for (let z = start + 3; z < end; z += 5) {
        if ([-31, 15, 57].some(iz => Math.abs(z - iz) < 7)) continue
        this.box('#e8d59a', x, 0.043, z, 0.1, 0.015, 2.4)
      }
      for (const edge of [-3.65, 3.65]) this.box(C.white, x + edge, 0.043, (start + end) / 2, 0.09, 0.015, end - start)
    }
    for (let i = 0; i < 122; i++) {
      const p = this.route.getPointAt(i / 122),
        tangent = this.route.getTangentAt(i / 122)
      if ([-31, 15].some(z => Math.abs(z - p.z) < 6) || Math.abs(p.x + 42) < 6) continue
      this.box(C.white, p.x, 0.01, p.z, 0.1, 0.015, 2.2, Math.atan2(tangent.x, tangent.z))
    }
    for (const [x, z] of [
      [-42, -31],
      [17, -31],
      [48, -31],
      [-42, 15],
      [17, 15],
      [61, 15],
      [-42, 57],
      [17, 57],
      [61, 57],
    ]) {
      for (const side of [-1, 1]) {
        for (let i = -3; i <= 3; i++) {
          this.box(C.white, x + i * 0.95, 0.065, z + side * 5.5, 0.48, 0.018, 2.2)
          if (z !== -31 || x === -42) this.box(C.white, x + side * 5.5, 0.067, z + i * 0.95, 2.2, 0.018, 0.48)
        }
      }
    }
    const plots = [
      [-64, -57, 28, 38],
      [5, -57, 72, 38],
      [64, -57, 24, 38],
      [-64, -8, 28, 32],
      [-12, -8, 46, 32],
      [48, -8, 50, 32],
      [-64, 43, 28, 44],
      [-12, 36, 46, 28],
      [39, 36, 29, 28],
      [72, 45, 12, 48],
      [9, 70, 86, 14],
    ]
    for (const [x, z, w, d] of plots) {
      this.surface(this.roundShape(w + 2, d + 2, 2), C.path, -0.025, x, z)
      this.surface(this.roundShape(w - 1, d - 1, 1.5), C.lawn, -0.005, x, z)
    }
  }

  private tree(x: number, z: number, scale = 1, blossom = false) {
    scale *= 1.3
    this.structure('tree', () =>
      this.at(x, z, this.rand() * 6, () => {
        this.put('cylinder', C.bark, 0, 1.45 * scale, 0, 0.34 * scale, 3 * scale, 0.34 * scale)
        const greens = blossom ? ['#e9a0b4', '#d87f9f', '#f0b3c4'] : [C.leaf, C.lime, '#639343']
        for (let i = 0; i < 6; i++) {
          const angle = i * 2.4,
            radius = i ? 0.9 * scale : 0
          this.put(
            'rock',
            greens[i % 3],
            Math.sin(angle) * radius,
            (3.15 + (i % 3) * 0.5) * scale,
            Math.cos(angle) * radius,
            1.4 * scale,
            (1.3 + this.rand() * 0.5) * scale,
            1.4 * scale,
          )
        }
        this.obstacle(0, 1.3 * scale, 0, 0.55 * scale, 3 * scale, 0.55 * scale)
      }),
    )
  }

  private hedge(x: number, z: number, w: number, d: number) {
    const count = Math.ceil(Math.max(w, d) / 2.6)
    for (let i = 0; i < count; i++)
      this.fixture('prop', () => {
        const width = w >= d ? w / count : w,
          depth = d > w ? d / count : d
        const px = x + (w >= d ? (i + 0.5) * width - w / 2 : 0)
        const pz = z + (d > w ? (i + 0.5) * depth - d / 2 : 0)
        this.box(C.hedge, px, 0.42, pz, width, 0.9, depth)
        for (const offset of [-0.25, 0.25]) {
          this.put(
            'rock',
            C.leaf,
            px + (w >= d ? offset * width : 0),
            0.8,
            pz + (d > w ? offset * depth : 0),
            w >= d ? 0.8 : width * 0.6,
            0.48,
            d > w ? 0.8 : depth * 0.6,
          )
        }
      })
  }

  private flowers(x: number, z: number, length: number) {
    this.structure('prop', () => {
      this.box('#6d7b3b', x, 0.06, z, length, 0.15, 0.9)
      this.obstacle(x, 0.06, z, length, 0.15, 0.9, true)
      for (let i = 0; i < length * 3; i++) {
        const px = x - length / 2 + this.rand() * length
        const py = 0.25 + this.rand() * 0.25
        const pz = z + (this.rand() - 0.5) * 0.7
        this.put('sphere', ['#df9fb5', '#f5d792', '#ede4ca'][i % 3], px, py, pz, 0.17, 0.2, 0.17, 0, null, false, false)
        this.obstacle(px, py, pz, 0.17, 0.2, 0.17, false, 'sphere')
      }
    })
  }

  private bench(x: number, z: number, angle = 0) {
    this.structure('prop', () =>
      this.atMeters(x, z, angle, () => {
        for (const dx of [-0.72, 0.72]) {
          this.box(C.metal, dx, 0.22, 0, 0.08, 0.44, 0.5)
          this.box(C.metal, dx, 0.65, -0.31, 0.07, 0.58, 0.07)
        }
        for (let i = 0; i < 4; i++) this.box('#aa7951', 0, 0.44, -0.21 + i * 0.14, 1.95, 0.06, 0.125)
        for (let i = 0; i < 3; i++) this.box('#b48a60', 0, 0.58 + i * 0.15, -0.255, 1.95, 0.12, 0.06)
        this.obstacle(0, 0.235, 0, 1.95, 0.47, 0.55)
        this.obstacle(0, 0.705, -0.285, 1.95, 0.47, 0.12)
      }),
    )
  }

  private window(x: number, y: number, z: number, w = 1, h = 1.6) {
    this.put('box', C.trim, x, y, z, w + 0.24, h + 0.24, 0.16, 0, null, true, false)
    this.put('box', C.glass, x, y, z + 0.09, w, h, 0.08, 0, null, true, false)
    this.put('box', '#a6bbba', x - w * 0.16, y + h * 0.07, z + 0.14, 0.08, h * 0.78, 0.025, 0, null, true, false)
    this.put('box', C.trim, x, y, z + 0.15, w + 0.04, 0.07, 0.04, 0, null, true, false)
    this.put('box', C.trim, x, y - h / 2 - 0.08, z + 0.15, w + 0.4, 0.16, 0.35, 0, null, true, false)
  }

  private lowRise(w: number, d: number, floors: number) {
    const footprint = this.mapBuildings[this.mapBuildings.length - 1]
    const center = new THREE.Vector3().setFromMatrixPosition(this.transform)
    const rotation = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(this.transform))
    // A bungalow can lose its lower walls while the upper walls and roof fall together.
    const courses = Math.max(2, floors)
    this.structureOwner!.tower = {
      center,
      footprint,
      floors: courses,
      pitch: (footprint.height * CITY_SCALE) / courses,
      width: w * CITY_SCALE,
      depth: d * CITY_SCALE,
      rotation,
    }
  }

  private building(
    x: number,
    z: number,
    w: number,
    d: number,
    floors: number,
    color: string,
    shops = false,
    office = false,
  ) {
    this.structure('building', () =>
      this.at(x, z, 0, () => {
        const h = floors * 2.9 + 0.6
        if (office) {
          this.put('box', '#31677b', 0, 3.2, d / 2 + 0.1, 15, 5.5, 0.18, 0, null, true, false)
          for (let x = -7; x <= 7; x += 2.3)
            this.put('box', C.trim, x, 3.2, d / 2 + 0.3, 0.13, 5.5, 0.1, 0, null, true, false)
          this.put('box', C.trim, 0, 3.8, d / 2 + 0.3, 15, 0.14, 0.1, 0, null, true, false)
        }
        this.box(color, 0, h / 2, 0, w, h, d, 0, 'plaster')
        this.lowRise(w, d, floors)
        this.obstacle(0, h / 2, 0, w, h, d, true)
        for (let f = 0; f < floors; f++) {
          for (const side of [-1, 1]) {
            this.at(0, 0, side === 1 ? 0 : Math.PI, () => {
              for (let dx = -w / 2 + 1.7; dx < w / 2 - 0.6; dx += 2.7) {
                if (shops && f === 0) continue
                this.window(dx, 1.7 + f * 2.9, d / 2 + 0.05, 1.25, 1.7)
              }
            })
            this.at((side * w) / 2, 0, (side * Math.PI) / 2, () => {
              for (let dx = -d / 2 + 1.6; dx < d / 2 - 0.5; dx += 2.8) this.window(dx, 1.7 + f * 2.9, 0.04, 1.1, 1.65)
            })
          }
          if (f > 0) this.box(C.trim, 0, f * 2.9 + 0.2, 0, w + 0.18, 0.15, d + 0.18)
        }
        this.box('#71767a', 0, h + 0.1, 0, w + 0.45, 0.3, d + 0.45)
        this.box('#a7a39b', 0, h + 0.28, 0, w - 0.6, 0.12, d - 0.6)
        this.obstacle(0, h + 0.1, 0, w + 0.45, 0.3, d + 0.45, true)
        this.obstacle(0, h + 0.28, 0, w - 0.6, 0.12, d - 0.6, true)
        for (const side of [-1, 1]) {
          this.box(C.trim, side * (w / 2 + 0.1), h + 0.47, 0, 0.2, 0.55, d + 0.4)
          this.box(C.trim, 0, h + 0.47, side * (d / 2 + 0.1), w + 0.4, 0.55, 0.2)
          this.obstacle(side * (w / 2 + 0.1), h + 0.47, 0, 0.2, 0.55, d + 0.4, true)
          this.obstacle(0, h + 0.47, side * (d / 2 + 0.1), w + 0.4, 0.55, 0.2, true)
        }
        for (let i = 0; i < Math.max(1, w / 4); i++) {
          const dx = -w / 3 + i * 2.9
          this.box('#d0cbc0', dx, h + 0.65, -d * 0.15, 1.5, 0.8, 1.5)
          this.put('cylinder', '#646c6a', dx, h + 1.08, -d * 0.15, 0.43, 0.08, 0.43)
          this.obstacle(dx, h + 0.65, -d * 0.15, 1.5, 0.8, 1.5, true)
          this.obstacle(dx, h + 1.08, -d * 0.15, 0.43, 0.08, 0.43, true, 'cylinder')
          for (let j = 0; j < 4; j++) this.box('#898b82', dx, h + 0.62 + j * 0.12, -d * 0.15 + 0.77, 1.2, 0.04, 0.02)
        }
        this.box(C.trim, 0, 1.4, d / 2 + 0.13, 1.8, 2.8, 0.22)
        this.box('#354a49', 0, 1.25, d / 2 + 0.28, 1.35, 2.5, 0.1)
        if (shops) {
          this.box(C.glass, 0, 1.4, d / 2 + 0.18, w - 0.9, 2.5, 0.12)
          for (let dx = -w / 2 + 0.5; dx < w / 2; dx += 1.65) this.box(C.trim, dx, 1.4, d / 2 + 0.27, 0.1, 2.6, 0.12)
          const awning = ['#b95750', '#2c8279', '#e5ad48', '#508e84', '#c66957'][Math.floor(x / 10 + 10) % 5]
          for (let i = 0; i < Math.ceil(w / 0.55); i++) {
            this.box(
              i % 2 ? C.white : awning,
              -w / 2 + ((i + 0.5) * w) / Math.ceil(w / 0.55),
              3.03,
              d / 2 + 0.9,
              w / Math.ceil(w / 0.55),
              0.17,
              1.8,
            )
            this.box(
              i % 2 ? C.white : awning,
              -w / 2 + ((i + 0.5) * w) / Math.ceil(w / 0.55),
              2.83,
              d / 2 + 1.75,
              w / Math.ceil(w / 0.55),
              0.4,
              0.1,
            )
          }
        }
      }),
    )
  }

  private house(x: number, z: number, color: string, roof: string, angle = 0, yardDepth = 9.7) {
    this.structure('building', () =>
      this.at(x, z, angle, () => {
        // Keep the eaves at 4.05 and anchor the shell at grade like taller buildings.
        const h = 4.05
        this.box(color, 0, h / 2, 0, 8, h, 7.6, 0, 'plaster')
        this.lowRise(8, 7.6, 1)
        this.obstacle(0, h / 2, 0, 8, h, 7.6, true)
        this.put('roof', roof, 0, 5, 0, 9.4, 2.5, 9.2)
        this.obstacle(0, 5, 0, 9.4, 2.5, 9.2, true, 'roof')
        this.box(C.trim, 0, 4.05, 0, 8.7, 0.23, 8.4)
        this.box('#ac937b', 2.5, 5.15, -1.5, 0.75, 2.4, 0.8)
        this.obstacle(2.5, 5.15, -1.5, 0.75, 2.4, 0.8, true)
        this.window(-2.25, 2.25, 3.87, 1.4, 1.65)
        this.window(2.25, 2.25, 3.87, 1.4, 1.65)
        this.box(C.trim, 0, 1.45, 4, 1.6, 2.8, 0.25)
        this.box('#6e827d', 0, 1.35, 4.16, 1.25, 2.65, 0.1)
        this.fixture('building', () => {
          this.box(C.trim, 0, 0.08, 5.1, 3, 0.16, 2.1)
          this.box(C.trim, 0, 0.24, 4.8, 3, 0.16, 1.5)
        })
        this.put('roof', roof, 0, 3.4, 4.5, 3.5, 1.1, 2.7)
        this.obstacle(0, 3.4, 4.5, 3.5, 1.1, 2.7, true, 'roof')
        for (const dx of [-1.4, 1.4]) this.fixture('prop', () => this.box(C.trim, dx, 1.5, 5.4, 0.16, 2.7, 0.16))
        this.box(C.path, 0, 0.025, (5.4 + yardDepth) / 2, 1.6, 0.045, yardDepth - 5.4)
        for (const dx of [-5.7, 5.7]) {
          this.hedge(dx, 1, 1.2, 12)
          this.tree(dx, -4, 0.65)
          this.flowers(dx, 5, 1.6)
        }
        for (const side of [-1, 1])
          this.fixture('prop', () => {
            for (let i = 0; i < 5; i++) this.box('#bcaa85', side * (2.5 + i * 0.7), 0.65, yardDepth, 0.16, 1.3, 0.16)
            this.box('#c5b795', side * 3.9, 0.9, yardDepth, 3.5, 0.13, 0.12)
            this.box('#c5b795', side * 3.9, 0.4, yardDepth, 3.5, 0.13, 0.12)
          })
      }),
    )
  }

  private civicQuarter() {
    this.building(-66, -65, 15, 11, 4, '#b97b59')
    this.building(-59, -45, 14, 10, 3, '#ac7151')
    const hall = this.structure('building', () =>
      this.at(6, -62, 0, () => {
        // Paving stays outside the hall; its interior shares the game terrain.
        this.box(C.path, 0, 0.02, 15, 31, 0.1, 11)
        this.box('#c9b897', 0, 1, 0, 34, 2, 19)
        this.box('#d2b88c', 0, 4.725, 0, 30, 9.45, 17)
        this.obstacle(0, 1, 0, 34, 2, 19, true)
        this.obstacle(0, 4.725, 0, 30, 9.45, 17, true)
        this.box(C.trim, 0, 9.3, 0, 32, 0.6, 19)
        this.put('roof', '#487778', 0, 11, 0, 33, 3.2, 21)
        this.obstacle(0, 9.3, 0, 32, 0.6, 19, true)
        this.obstacle(0, 11, 0, 33, 3.2, 21, true, 'roof')
        for (const side of [-1, 1]) {
          for (const dx of [-12, -8, 8, 12]) {
            this.at(0, 0, side === 1 ? 0 : Math.PI, () => this.window(dx, 5.9, 8.6, 1.7, 3.7))
          }
        }
        this.box(C.trim, 0, 2.4, 11.1, 11, 0.6, 6)
        this.obstacle(0, 2.4, 11.1, 11, 0.6, 6, true)
        this.fixture('building', () => {
          for (let i = 0; i < 18; i++) {
            const top = (i + 1) * 0.15
            this.put('box', C.trim, 0, top / 2, 19.55 - i * 0.32, 11, top, 0.32)
          }
        })
        for (const dx of [-4.5, -1.5, 1.5, 4.5]) {
          this.put('cylinder', C.trim, dx, 5.9, 12.3, 0.45, 6.8, 0.45)
          this.box(C.trim, dx, 2.7, 12.3, 1.1, 0.4, 1.1)
          this.box(C.trim, dx, 9.2, 12.3, 1.1, 0.4, 1.1)
          this.obstacle(dx, 5.9, 12.3, 0.45, 6.8, 0.45, true, 'cylinder')
          this.obstacle(dx, 2.7, 12.3, 1.1, 0.4, 1.1, true)
          this.obstacle(dx, 9.2, 12.3, 1.1, 0.4, 1.1, true)
        }
        this.box(C.trim, 0, 9.7, 11.3, 12, 0.6, 6)
        this.obstacle(0, 9.7, 11.3, 12, 0.6, 6, true)
        this.put('roof', C.trim, 0, 11.25, 11.3, 13, 2.6, 6.5)
        const shell = civicShell()
        this.put('cylinder', '#dbc7a2', 0, 12.2, -1, 5.1, 5.3, 5.1).fractureParts = shell.drum
        this.obstacle(0, 11.25, 11.3, 13, 2.6, 6.5, true, 'roof')
        this.obstacle(0, 12.2, -1, 5.1, 5.3, 5.1, true, 'cylinder')
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2
          this.at(Math.sin(a) * 5.08, -1 + Math.cos(a) * 5.08, a, () => this.window(0, 12.5, 0.02, 1.1, 2.7))
        }
        this.put('cylinder', C.trim, 0, 14.9, -1, 5.65, 0.45, 5.65).fractureParts = shell.rim
        this.put('dome', '#387c7d', 0, 15.05, -1, 5.55, 6.8, 5.55).fractureParts = shell.dome
        this.obstacle(0, 14.9, -1, 5.65, 0.45, 5.65, true, 'cylinder')
        this.obstacle(0, 15.05, -1, 5.55, 6.8, 5.55, true, 'dome')
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2
          const points = Array.from({ length: 11 }, (_, j) => {
            const t = ((j / 10) * Math.PI) / 2
            return new THREE.Vector3(
              Math.cos(t) * 5.59 * Math.sin(a),
              15.06 + Math.sin(t) * 6.84,
              -1 + Math.cos(t) * 5.59 * Math.cos(a),
            )
          })
          // Convex segments also participate in cutting and stay attached to the dome.
          for (let j = 0; j < points.length - 1; j++) {
            const direction = points[j + 1].clone().sub(points[j])
            const matrix = new THREE.Matrix4()
              .compose(
                points[j].clone().lerp(points[j + 1], 0.5),
                new THREE.Quaternion().setFromUnitVectors(THREE.Object3D.DEFAULT_UP, direction.clone().normalize()),
                new THREE.Vector3(0.055, direction.length() + 0.015, 0.055),
              )
              .premultiply(this.transform)
            const instance = {
              matrix,
              color: new THREE.Color('#c0b080'),
              surface: null,
              structural: false,
              geometry: this.geometries.cylinder,
            }
            if (!this.batches.has('cylinder')) this.batches.set('cylinder', [])
            this.batches.get('cylinder')!.push(instance)
            this.structureOwner!.parts.push(instance)
          }
        }
        this.put('cylinder', '#d6ae5a', 0, 22.1, -1, 0.55, 0.6, 0.55)
        this.put('cone', '#e3bf6e', 0, 23.2, -1, 0.52, 1.9, 0.52)
        this.obstacle(0, 22.1, -1, 0.55, 0.6, 0.55, true, 'cylinder')
        this.obstacle(0, 23.2, -1, 0.52, 1.9, 0.52, true, 'cone')
      }),
    )
    // The wide roof and rotunda load the narrow perimeter walls together.
    hall.supportLength = CIVIC_SUPPORT_LENGTH
    // Symmetrical civic garden.
    for (const dx of [-17, 29]) {
      this.hedge(dx, -40, 17, 1.3)
      this.tree(dx - 4, -46, 1, true)
      this.tree(dx + 5, -53, 0.95)
      this.flowers(dx, -43, 8)
      for (const offset of [-5, 0, 5]) this.bench(dx + offset, -38.7)
    }
    // The bottom step ends at -42.29 and the sidewalk starts at -37.
    this.box(C.path, fountain.x, 0.02, -39.25, 8, 0.1, 4.5)
    this.fountain = this.fixture('prop', () =>
      this.at(fountain.x, fountain.z, 0, () => {
        const base = fountainSectors(12)
        this.put('cylinder', '#c4b389', 0, 0.11, 0, 1.94, 0.22, 1.94).fractureParts = base
        this.put('cylinder', C.trim, 0, 0.3, 0, 1.85, 0.16, 1.85).fractureParts = base
        // Match the twelve flat sides of the stone base and retain the water below the coping.
        for (let i = 0; i < 12; i++) {
          const angle = ((i + 0.5) * Math.PI) / 6
          this.at(0, 0, angle, () => this.put('box', C.trim, 0, 0.47, 1.69, 0.97, 0.18, 0.24))
        }
        // Hide both water surfaces on destruction without creating solid debris.
        const water = this.put('cylinder', '#176477', 0, 0.39, 0, 1.62, 0.02, 1.62, 0, null, false, false)
        water.fractureParts = []
        this.cityWater.add('fountain', water)
        this.put('cylinder', C.trim, 0, 0.51, 0, 0.46, 0.26, 0.46)
        this.put('cylinder', '#d2bd91', 0, 0.89, 0, 0.23, 0.54, 0.23)
        this.put('cylinder', C.trim, 0, 1.18, 0, 0.44, 0.12, 0.44)
        this.put('cylinder', C.trim, 0, 1.29, 0, fountain.lip, 0.1, fountain.lip).fractureParts = fountainSectors(4)
        const lip = fountain.lip
        const top = this.put('cylinder', '#59bcc9', 0, fountain.top - 0.02, 0, lip, 0.04, lip, 0, null, false, false)
        top.fractureParts = []
      }),
    )
    // Parking lot and its small service building.
    this.box(C.road, 64, 0.035, -56, 23, 0.08, 34)
    this.building(65, -69, 9, 5, 1, '#b99e80')
    for (const x of [57, 71]) {
      for (let z = -62.25; z <= -39.75; z += 1.5) {
        this.box(C.white, x, 0.09, z, 2.5, 0.025, 0.05)
      }
      this.box(C.white, x + (x === 57 ? -1.25 : 1.25), 0.09, -51, 0.05, 0.025, 22.5)
    }
    for (const [x, z, color] of [
      [57, -60, '#b74e4c'],
      [71, -55.5, '#efbe49'],
      [57, -46.5, '#dce2d9'],
      [71, -42, '#cbd4d0'],
    ] as const) {
      this.car(x, z, color, Math.PI / 2, true)
    }
    for (const z of [-64, -51, -39]) this.tree(75, z, 0.7)
  }

  private park(invalidate: () => void) {
    this.hedge(-13, -23, 39, 1.1)
    this.hedge(-13, 6.8, 39, 1.1)
    this.hedge(-34, -8, 1, 28)
    this.box(C.path, 1, 0.03, -7, 2.4, 0.07, 31)
    const loop = new THREE.EllipseCurve(-15, -8, 12, 10, 0, Math.PI * 2, false, 0)
    const path = new THREE.CatmullRomCurve3(
      loop.getPoints(80).map(p => new THREE.Vector3(p.x, 0.045, p.y)),
      true,
    )
    const trail = new THREE.Mesh(
      new THREE.TubeGeometry(path, 90, 1.05, 5, true),
      new THREE.MeshStandardMaterial({ color: C.path, roughness: 1 }),
    )
    trail.scale.y = 0.055
    this.root.add(trail)
    this.box(C.path, -6, 0.025, -7, 13, 0.065, 2.2)
    this.fixture('building', () =>
      this.at(-10, -8, 0, () => {
        // Three walkable risers of at most 36 cm in world units. The cylinders
        // meet at their shared faces and also support the roof during carving.
        this.put('cylinder', C.trim, 0, 0.065, 0, 4.2, 0.23, 4.2)
        this.put('cylinder', C.trim, 0, 0.25, 0, 3.75, 0.14, 3.75)
        this.put('cylinder', '#b09b79', 0, 0.39, 0, 3.3, 0.14, 3.3)
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2,
            x = Math.sin(a) * 2.8,
            z = Math.cos(a) * 2.8
          this.put('cylinder', C.trim, x, 2, z, 0.12, 3.5, 0.12)
        }
        this.put('cone', '#ad6552', 0, 4.8, 0, 4.2, 2.6, 4.2)
        this.put('sphere', '#b99458', 0, 6.2, 0, 0.16, 0.3, 0.16)
      }),
    )
    const pond = new THREE.Shape()
    pond.moveTo(-30, 0)
    pond.bezierCurveTo(-33, -5, -28, -12, -24, -9)
    pond.bezierCurveTo(-21, -8, -23, -4, -18, -2)
    pond.bezierCurveTo(-12, 1, -17, 5, -22, 4)
    pond.bezierCurveTo(-28, 5, -31, 4, -30, 0)
    const water = new THREE.Mesh(new THREE.ShapeGeometry(pond, 28), this.water)
    water.rotation.x = -Math.PI / 2
    water.position.set(0, 0.055, -3)
    this.root.add(water)
    this.parkPond = new ParkPond(
      this.root,
      pond.getPoints(48).map(p => new THREE.Vector2(p.x * CITY_SCALE, (-p.y - 3) * CITY_SCALE)),
      0.055 * CITY_SCALE,
      water,
      invalidate,
    )
    const points = pond.getPoints(50)
    for (let i = 0; i < points.length; i += 2) {
      const p = points[i]
      this.structure('rock', () => {
        this.put('rock', '#b7b89a', p.x, 0.22, -p.y - 3, 0.6, 0.35, 0.55)
        this.obstacle(p.x, 0.22, -p.y - 3, 0.6, 0.35, 0.55, false, 'rock')
      })
    }
    for (let i = 0; i < 11; i++) {
      const x = -29 + this.rand() * 7,
        z = -5 + this.rand() * 8
      this.put('cylinder', '#608752', x, 0.09, z, 0.27, 0.025, 0.27)
    }
    this.fixture('building', () =>
      this.at(-26, -9, -0.25, () => {
        for (let i = 0; i < 15; i++) {
          const height = 0.16 + Math.sin((i / 14) * Math.PI) * 0.5
          this.box('#ad875c', (i - 7) * 0.33, height - 0.065, 0, 0.33, 0.13, 2.1)
          this.box('#95734f', (i - 7) * 0.33, (height - 0.13) / 2, 0, 0.33, height - 0.13, 0.2)
        }
        for (const z of [-1.1, 1.1]) {
          this.box('#95734f', 0, 1.35, z, 5, 0.15, 0.13)
          for (const x of [-2.2, 0, 2.2]) this.box('#95734f', x, 0.9, z, 0.15, 1.5, 0.15)
        }
      }),
    )
    for (const [x, z, s] of [
      [-30, -18, 0.85],
      [-22, -20, 0.9],
      [-7, -20, 0.9],
      [6, -19, 0.8],
      [-32, 3, 0.7],
      [-7, 4, 0.65],
      [7, 4, 0.65],
    ])
      this.tree(x, z, s)
    this.tree(-27, -14, 0.85, true)
    this.bench(-18, -20)
    this.bench(-3, -12, Math.PI / 2)
    this.bench(-17, 3, Math.PI)
    for (const side of [-1, 1]) {
      this.bench(1 + side * 2.45, 3.4, (-side * Math.PI) / 2)
      this.bin(1 + side * 2.45, 1.65)
    }
    this.flowers(-18, 6, 10)
    this.flowers(6, -8, 8)
    this.building(-65, -10, 17, 13, 3, '#82a4a8', false, true)
  }

  private neighborhoods() {
    for (const [i, color] of ['#d18369', '#e3b46b', '#92bdbe', '#dd917d', '#d4c48f'].entries()) {
      this.building(28 + i * 9.25, -9, 8.8, 13 + (i % 2), 2 + Number(i === 0), color, true)
    }
    this.building(39, 35, 21, 19, 5, '#ad7958')
    this.box(C.path, 39, 0.04, 48, 7, 0.08, 5)
    for (const x of [27, 51]) {
      this.tree(x, 26, 0.8)
      this.tree(x, 45, 0.85)
      this.flowers(x, 39, 2)
    }
    this.house(-65, 29, '#f4d59e', '#c47762')
    this.house(-64, 51, '#99c6df', '#556a7d')
    this.house(-57, 67, '#ecc2a8', '#b56e57', -0.4)
    this.house(-29, 34, '#a8d1c5', '#546a80')
    this.house(-14, 34, '#e8c178', '#927861')
    this.house(1, 34, '#ecc1aa', '#bb6b52')
    for (const [i, color] of ['#a8cdcb', '#efc39c', '#dfd1a5'].entries()) {
      this.house(-24 + i * 30, 69, color, ['#59788a', '#ae6958', '#5b6972'][i], 0, 8.2)
    }
    for (const [i, color] of ['#d7c5a1', '#c3c9b1', '#d2ba97'].entries()) {
      this.house(72, 28 + i * 18, color, i === 1 ? '#606c79' : '#637184', -Math.PI / 2, 6.5)
    }
    // Café terrace with striped parasols and little round tables.
    for (const x of [39, 46, 64])
      this.fixture('prop', () =>
        this.atMeters(
          x,
          4.7,
          0,
          () => {
            this.put('cylinder', C.metal, 0, 0.38, 0, 0.07, 0.76, 0.07)
            this.put('cylinder', C.trim, 0, 0.76, 0, 0.9, 0.12, 0.9)
            this.put('cylinder', '#a99476', 0, 1.8, 0, 0.055, 3.6, 0.055)
            this.put('cone', x === 39 ? '#cf6a57' : '#f1d8ab', 0, 3.3, 0, 1.9, 0.8, 1.9)
            const seat = STREET_OBJECT_SCALE / BASE_PROP_SCALE
            for (const dx of [-1.4, 1.4]) {
              this.box('#af7f57', dx, 0.44 * seat, 0, 0.55 * seat, 0.08 * seat, 0.5 * seat)
              this.box(C.metal, dx, 0.2 * seat, 0, 0.1 * seat, 0.4 * seat, 0.45 * seat)
            }
          },
          undefined,
          BASE_PROP_SCALE,
        ),
      )
    for (const z of [9.5, 52]) {
      for (let x = -31; x < 54; x += 10) {
        if (Math.abs(x - 17) < 7) continue
        this.tree(x, z, 0.7)
      }
    }
  }

  private landscaping() {
    // Frame each block with planting, leaving the pavement and entrances open.
    for (const x of [-29, 39]) {
      for (const z of [-72, -62, -52, -41]) this.tree(x, z, 0.8 + this.rand() * 0.2)
      this.hedge(x, -57, 1.2, 33)
    }
    for (const x of [-18, -8, 22, 31]) {
      this.tree(x, -75, 0.8)
      this.flowers(x, -47.5, 4.2)
    }
    for (const x of [-15, 27]) {
      this.box(C.path, x, 0.035, -58, 1.4, 0.06, 27)
      for (const z of [-67, -59]) this.flowers(x + (x < 0 ? 3 : -3), z, 3.8)
      this.bench(x, -52, x < 0 ? Math.PI / 2 : -Math.PI / 2)
    }
    for (const x of [-76, -50]) {
      for (const z of [-73, -57, -39]) this.tree(x, z, 0.75)
    }
    this.hedge(-77, -57, 1, 32)
    this.flowers(-66, -38.5, 9)
    this.tree(-76, -21, 0.8)
    this.tree(-52, -21, 0.7)
    this.tree(-76, 4, 0.7)
    this.tree(-51, 5, 0.7)
    this.flowers(-64, 6, 8)
    this.building(-52, -7, 4, 7, 1, '#c7956d', true)
    this.bench(-65, 4)
    for (const x of [-76, -51]) {
      for (const z of [23, 42, 62]) this.tree(x, z, 0.7)
    }
    this.tree(-73, 60, 0.8, true)
    this.tree(-51, 28, 0.65, true)
    for (const x of [-32, -19, -5, 8]) {
      this.tree(x, 24, 0.6)
      this.flowers(x, 48, 2.7)
    }
    for (const x of [-9, 21, 49]) {
      this.tree(x, 65, 0.8)
      this.tree(x, 76, 0.7)
      this.flowers(x, 73, 2.8)
    }
    for (const z of [-21, -12, 0]) this.tree(75, z, 0.7)
    for (const x of [27, 39, 51, 63]) this.tree(x, -22, 0.65)
    this.flowers(32, 7, 6)
    this.flowers(68, 7, 5)
    this.tree(-7, -16, 0.55, true)
    // Small flower islands in the broad southern avenue.
    for (const x of [-19, 39]) {
      this.fixture('building', () => this.box(C.trim, x, 0.08, 57, 17, 0.16, 1.5))
      this.hedge(x, 57, 16, 1.2)
      this.flowers(x, 57, 13)
    }
  }

  private streetFurniture() {
    const pools: THREE.Matrix4[] = []
    const lampOwners: Destructible[] = []
    for (const z of [-36.5, 9, 62]) {
      for (let x = -75; x < 77; x += 15) {
        if ([-42, 17, 48, 61].some(ix => Math.abs(x - ix) < 6)) continue
        lampOwners.push(
          this.fixture('prop', () =>
            this.at(x, z, 0, () => {
              this.put('cylinder', C.metal, 0, 2.4, 0, 0.075, 4.8, 0.075)
              this.put('cylinder', C.metal, 0, 0.12, 0, 0.22, 0.3, 0.22)
              this.box(C.metal, 0.35, 4.85, 0, 0.85, 0.1, 0.14)
              this.put('cone', C.metal, 0.7, 4.75, 0, 0.4, 0.25, 0.4)
              this.put('bulb', '#ffe2a2', 0.7, 4.62, 0, 0.22, 0.22, 0.22)
              pools.push(
                new THREE.Matrix4().compose(
                  new THREE.Vector3(x + 0.7, 0.09, z),
                  new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2),
                  new THREE.Vector3(2.6, 2.6, 1),
                ),
              )
            }),
          ),
        )
      }
    }
    const illumination = new THREE.InstancedMesh(new THREE.CircleGeometry(1, 24), this.glow, pools.length)
    pools.forEach((matrix, i) => illumination.setMatrixAt(i, matrix))
    illumination.computeBoundingSphere()
    this.root.add(illumination)
    this.streetLampPools = {
      mesh: illumination,
      owners: lampOwners,
      matrices: pools,
      hidden: lampOwners.map(() => false),
    }
    for (const [x, z] of [
      [1, -2],
      [fountain.x, fountain.z],
      [44, 3],
    ]) {
      const light = new THREE.PointLight('#ffc271', 0, 16, 1.6)
      light.position.set(x, 4, z)
      this.root.add(light)
      this.nightLights.push(light)
    }
    for (const [x, z] of [
      [-47, -36],
      [12, 10],
      [56, 10],
      [-47, 52],
    ]) {
      this.structure('prop', () => {
        this.put('cylinder', C.metal, x, 1.8, z, 0.06, 3.6, 0.06)
        this.box('#335e58', x, 3.15, z, 2.6, 0.65, 0.1)
        this.box(C.white, x, 3.15, z + 0.06, 1.8, 0.09, 0.02)
        this.obstacle(x, 1.8, z, 0.12, 3.6, 0.12)
        this.obstacle(x, 3.15, z, 2.6, 0.65, 0.1)
      })
    }
    for (const x of [-35, 24, 68]) this.bin(x, 7)
    for (const side of [-1, 1]) {
      // Keep bins and bollards on the sidewalks between junctions.
      for (const along of [-72, -61, -50, -28, -17, -8, 8, 17, 28, 50, 61, 72]) {
        this.box(C.stone, along, -0.07, side * 125, 3.5, 0.12, 1.2)
        this.box(C.stone, side * 125, -0.07, along, 1.2, 0.12, 1.2)
        this.bin(along, side * 125)
        this.bin(side * 125, along)
        for (const dx of [-1.4, 1.4]) {
          this.structure('prop', () =>
            this.at(along + dx, side * 124.5, 0, () => {
              this.put('cylinder', C.metal, 0, 0.37, 0, 0.105, 0.74, 0.105)
              this.put('cylinder', '#ffd46d', 0, 0.62, 0, 0.11, 0.13, 0.11)
              this.obstacle(0, 0.37, 0, 0.21, 0.74, 0.21)
            }),
          )
        }
      }
    }
  }

  private bin(x: number, z: number) {
    this.structure('prop', () =>
      this.atMeters(x, z, 0, () => {
        this.put('cylinder', '#35645c', 0, 0.44, 0, 0.3, 0.88, 0.3)
        this.put('cylinder', C.metal, 0, 0.91, 0, 0.34, 0.1, 0.34)
        this.put('cylinder', '#e6ae58', 0, 0.73, 0, 0.305, 0.07, 0.305)
        this.box(C.metal, 0, 0.99, 0, 0.22, 0.08, 0.08)
        this.obstacle(0, 0.5, 0, 0.31, 1, 0.31, false, 'cylinder')
      }),
    )
  }

  private districtRoad(
    half: number,
    radius: number,
    samples: number,
    connectors: readonly (readonly number[])[],
    junctions = connectors,
  ) {
    const ring = (half: number, radius: number, width: number, color: string, y: number) => {
      const outer = this.roundShape(half * 2 + width, half * 2 + width, radius + width / 2)
      const inner = this.roundShape(half * 2 - width, half * 2 - width, radius - width / 2)
      outer.holes.push(new THREE.Path(inner.getPoints(24).reverse()))
      this.surface(outer, color, y)
    }
    ring(half, radius, 12, C.stone, -0.07)
    ring(half, radius, 8, C.road, -0.045)
    for (const [x1, z1, x2, z2] of connectors) {
      const w = Math.abs(x2 - x1),
        d = Math.abs(z2 - z1)
      const x = (x1 + x2) / 2,
        z = (z1 + z2) / 2
      this.box(C.stone, x, -0.07, z, w ? w - 8 : 12, 0.08, d ? d - 8 : 12)
      this.box(C.road, x, -0.015, z, w || 8, 0.04, d || 8)
    }
    const route = this.roundedRoute(half, radius)
    for (let i = 0; i < samples; i++) {
      const point = route.getPointAt(i / samples),
        tangent = route.getTangentAt(i / samples)
      const junction = junctions.some(
        ([x1, z1, x2, z2]) =>
          point.x >= Math.min(x1, x2) - 6 &&
          point.x <= Math.max(x1, x2) + 6 &&
          point.z >= Math.min(z1, z2) - 6 &&
          point.z <= Math.max(z1, z2) + 6,
      )
      if (!junction) this.box('#e8d59a', point.x, -0.025, point.z, 0.16, 0.01, 2.8, Math.atan2(tangent.x, tangent.z))
    }
  }

  private coastalDistricts() {
    this.districtRoad(COASTAL_ROAD_HALF, COASTAL_ROAD_RADIUS, 140, COASTAL_CONNECTORS, [
      ...COASTAL_CONNECTORS,
      ...OUTER_CONNECTORS,
    ])
    this.tower(-30, 94, 52, 'cafe', 1)
    this.tower(58.5, -102, 68, 'helipad', 3)
    // West: waterfront homes. East: a denser row of shops and apartments.
    for (const z of [-62, -5, 23, 54]) {
      this.house(-101, z, '#d4c3a9', '#54747a', -Math.PI / 2, 8)
      this.tree(-109, z + 6, 0.8, z > 0)
    }
    for (const [z, floors] of [
      [-60, 3],
      [-31, 4],
      [-4, 2],
      [45, 3],
      [68, 2],
    ]) {
      this.building(101, z, 12, 12, floors, '#bda595', true)
      this.tree(110, z + 7, 0.8)
    }
    // North: civic annex. South: a promenade with a landscaped plaza.
    for (const x of [-65, -37, -9, 20, 72]) this.building(x, -102, 14, 11, x === -9 ? 4 : 2, '#c7bca8')
    this.surface(this.roundShape(115, 20, 5), C.path, -0.015, 26, 101)
    for (const x of [-23, -8, 7, 22, 37, 52, 67, 82]) {
      this.tree(x, 108, 0.9, true)
      this.bench(x - 3, 104)
      this.bench(x + 3, 104)
      this.bin(x + 4, 104)
      this.flowers(x, x === -23 ? 101 : 99, 7)
    }
    for (const [i, color] of ['#da946e', '#95bab4', '#e2bd81', '#c28b79'].entries()) {
      this.building(-16 + 30 * i, 94, 11, 7, 2 + (i % 2), color, true)
    }
    for (const x of [-78, -63]) this.house(x, 101, '#e1c4a4', '#a96350', 0, 8)
  }

  private outerDistricts() {
    this.districtRoad(OUTER_ROAD_HALF, OUTER_ROAD_RADIUS, 192, OUTER_CONNECTORS)
    const walls = ['#d69270', '#e5c494', '#8eb8b6', '#d2ab92', '#b3bd98', '#ecb897']
    const roofs = ['#55697d', '#a65442', '#437678']
    // Fill gaps between the older blocks, keeping the park and promenade open.
    for (const [i, z] of [-80, -47, -18, 9, 39, 72].entries()) {
      this.building(-101, z, 10, 9, 2, walls[i])
    }
    for (const [i, z] of [-78, -46, -18, 30, 82].entries()) {
      this.building(101, z, 10, 8, 2 + (i % 2), walls[i])
    }
    for (const x of [-82, -51, -23, 6, 34]) this.house(x, -102, '#eac49c', '#597583', 0, 9)
    for (const [i, x] of [-96, 96].entries()) {
      this.building(x, -96, 13, 11, 3, walls[i], true)
      this.building(x, 96, 13, 11, 2, walls[i + 2], true)
      for (const z of [-88, 88]) this.tree(x - 7, z, 0.85, true)
    }
    for (const side of [0, 1, 2, 3])
      this.at(0, 0, (side * Math.PI) / 2, () => {
        // Back-to-back lots between the boulevard and the shoreline.
        for (let i = 0; i < 24; i++) {
          const x = (i - 11.5) * 12.9
          this.house(x, -181.5, walls[(i + side) % walls.length], roofs[i % roofs.length], Math.PI, 7)
        }
        for (let i = -11; i <= 11; i++) {
          const x = i * 13.3
          const index = i + 11 + side * 3
          const color = walls[index % walls.length]
          if (Math.abs(i) === 3 || Math.abs(i) === 8) {
            this.building(x, -168.5, 13, 11, 2, color)
            this.box(C.path, x, -0.04, -162, 3, 0.06, 2)
          } else {
            this.house(x, -168.5, color, roofs[index % roofs.length], 0, 7.5)
          }
        }
        // Cross streets run between pairs of apartment lots every 40 units.
        for (let i = 1; i <= 12; i++) {
          const x = i * 20 - 130 + (i % 2 ? 2 : -2)
          const index = i + side * 3
          this.at(x, -137, Math.PI, () => {
            const shops = (i + side) % 3 === 1
            const floors = 2 + ((i * 3 + side) % 4)
            this.box(C.stone, 0, -0.05, 0, 15, 0.08, 24)
            this.building(0, 0, 11, 12, floors, walls[(index + 2) % walls.length], shops)
            this.tree(-4, 10, 0.72)
            this.bench(4, 10)
            if (shops) this.bench(-4, -9, Math.PI)
          })
        }
        // Two plots flank each corner office inside the bend of the boulevard.
        const heights = [
          [40, 65],
          [55, 80],
          [48, 72],
          [60, 44],
        ][side]
        this.tower(120, -141, heights[0], side % 2 ? 'cafe' : 'pool', side)
        this.at(0, 0, Math.PI / 2, () =>
          this.tower(120, 141, heights[1], side === 0 ? 'pool' : 'helipad', (side + 2) % 4),
        )
        // Seafront sites beyond the last gardens, clear of the bridge approach.
        this.tower(161.5, -180, [46, 62, 50, 74][side], side % 2 ? 'pool' : 'cafe', (side + 1) % 4)
        this.tower(180, -161.5, [58, 70, 42, 64][side], side % 2 ? 'helipad' : 'pool', (side + 3) % 4)
        // Leave the southeast diagonal clear for the bridge.
        this.at(128, -128, (3 * Math.PI) / 4, () => this.building(0, 0, 16, 12, 5, '#8aacae', false, true))
        if (side !== 3) this.house(155, -155, walls[side], roofs[side], -Math.PI / 4, 10)
      })
  }

  private tower(x: number, z: number, floors: number, use: RoofUse, style: number) {
    const width = 10.8,
      pitch = 1.6,
      h = floors * pitch
    const glass = ['#34738b', '#417d79', '#385477', '#536a83'][style]
    const trim = ['#e3d4b6', '#c2e0d6', '#d1ddeb', '#e9b684'][style]
    this.box(C.stone, x, -0.06, z, 13, 0.12, 13)
    const center = new THREE.Vector3(x, 0, z).applyMatrix4(this.transform)
    const footprintIndex = this.mapBuildings.length
    const owner = this.structure('building', () =>
      this.at(x, z, 0, () => {
        this.box(glass, 0, h / 2, 0, width, h, width, 0, null, floors)
        this.obstacle(0, h / 2, 0, width, h, width, true, 'box', floors)
        // Wrap the glass shell with one spandrel per storey and continuous fins.
        for (let face = 0; face < 4; face++)
          this.at(0, 0, (face * Math.PI) / 2, () => {
            for (let f = 0; f < floors; f++) {
              const belt = f % 10 === 0
              const depth = belt ? 0.15 : 0.04
              this.put(
                'box',
                belt ? trim : '#263f53',
                0,
                f * pitch + 0.13,
                (width + depth) / 2,
                width + 2 * depth,
                belt ? 0.32 : 0.18,
                depth,
                0,
                null,
                true,
                false,
              )
            }
            for (let i = -4; i <= 4; i++) {
              const rib = i % (style % 2 ? 2 : 4) === 0
              this.put(
                'box',
                rib ? trim : '#233c50',
                i * 1.32,
                h / 2,
                5.44,
                rib ? 0.16 : 0.055,
                h,
                rib ? 0.21 : 0.09,
                0,
                null,
                true,
                false,
              )
            }
            this.box('#183448', 0, 0.8, 5.51, 2.35, 1.6, 0.1)
            this.box(trim, 0, 0.8, 5.58, 0.05, 1.6, 0.04)
            this.box(trim, 0, 1.66, 5.85, 3.3, 0.12, 1)
            this.obstacle(0, 1.66, 5.85, 3.3, 0.12, 1, true)
          })
        this.box(trim, 0, h, 0, 11.15, 0.28, 11.15)
        this.obstacle(0, h, 0, 11.15, 0.28, 11.15, true)
        this.atMeters(0, 0, 0, () => this.towerRoof(use, trim), (h + 0.14) * CITY_SCALE, 1)
      }),
    )
    owner.tower = {
      footprint: this.mapBuildings[footprintIndex],
      center,
      floors,
      pitch: pitch * CITY_SCALE,
      width: width * CITY_SCALE,
    }
  }

  private towerRoof(use: RoofUse, trim: string) {
    // All fittings belong to the tower so they disappear with a destroyed roof.
    const solid = (color: string, x: number, y: number, z: number, w: number, h: number, d: number) => {
      const part = this.put('box', color, x, y, z, w, h, d)
      this.obstacle(x, y, z, w, h, d, true)
      return part
    }
    for (const side of [-12, 12]) {
      solid('#415463', side, 0.45, 0, 0.24, 0.9, 24)
      solid('#415463', 0, 0.45, side, 24, 0.9, 0.24)
      for (const end of [-12, 12]) this.put('bulb', '#ff603b', side, 1, end, 0.18, 0.2, 0.18)
    }
    if (use === 'helipad') {
      this.put('cylinder', '#344651', 0, 0.09, 0, 10, 0.18, 10)
      this.obstacle(0, 0.09, 0, 10, 0.18, 10, true, 'cylinder')
      for (let i = 0; i < 48; i++) {
        const a = (i * Math.PI) / 24
        this.box('#ffca42', Math.sin(a) * 8.6, 0.19, Math.cos(a) * 8.6, 1.16, 0.02, 0.38, a)
      }
      for (const x of [-2.4, 2.4]) this.box(C.white, x, 0.19, 0, 1.3, 0.02, 9)
      this.box(C.white, 0, 0.19, 0, 3.5, 0.02, 1.4)
      return
    }
    if (use === 'pool') {
      this.cityWater.add('pool', solid('#189eaf', 0, 0.12, 0, 10, 0.24, 17))
      for (const side of [-1, 1]) {
        solid(C.white, side * 5.25, 0.75, 0, 0.5, 1.5, 18)
        solid(C.white, 0, 0.75, side * 8.75, 10, 1.5, 0.5)
        for (const z of [-6, -2, 2, 6]) {
          const x = side * 8
          solid('#a76b43', x, 0.17, z, 2.3, 0.34, 1)
          solid(C.white, x, 0.39, z, 2.3, 0.1, 1)
          solid('#edaa52', x + side * 0.82, 0.52, z, 0.55, 0.16, 0.9)
        }
      }
      for (let i = -8; i <= 8; i++) {
        this.put('box', '#51d8dc', 0, 0.245, i, 10, 0.01, 0.035, 0, null, false, false)
        this.put('box', '#9deae4', Math.sin(i * 4) * 3, 0.25, i + 0.21, 0.95, 0.01, 0.07, 0.2, null, false, false)
      }
      return
    }
    // Shaded counter and outdoor tables, leaving the central aisle clear for landing.
    solid('#865137', 0, 1.5, -10, 15, 3, 0.35)
    solid('#a9754d', 0, 0.55, -6.4, 15, 1.1, 0.9)
    solid(C.white, 0, 1.15, -6.4, 15.3, 0.1, 1.1)
    for (const x of [-7, 7]) solid(C.metal, x, 1.5, -6.4, 0.16, 3, 0.16)
    solid(trim, 0, 3.1, -8, 16, 0.2, 5.5)
    for (let i = 0; i < 16; i++) this.box(i % 2 ? C.white : '#ce5340', i - 7.5, 2.92, -5.25, 1, 0.38, 0.12)
    for (const x of [-6, 6])
      for (const z of [-2, 3, 8]) {
        solid(C.metal, x, 1.3, z, 0.1, 2.6, 0.1)
        this.put('cylinder', '#a86b42', x, 0.76, z, 0.88, 0.1, 0.88)
        this.obstacle(x, 0.76, z, 0.88, 0.1, 0.88, true, 'cylinder')
        this.put('cone', z === 3 ? C.white : '#db5c44', x, 2.65, z, 2, 0.7, 2)
        this.obstacle(x, 2.65, z, 2, 0.7, 2, true, 'cone')
        for (const dx of [-1.35, 1.35]) {
          solid('#70462e', x + dx, 0.21, z, 0.36, 0.42, 0.36)
          solid(trim, x + dx, 0.46, z, 0.55, 0.08, 0.55)
        }
      }
  }

  private bridge() {
    this.at(BRIDGE_CENTER, BRIDGE_CENTER, Math.PI / 4, () => {
      const distance = (BRIDGE_CENTER - BRIDGE_JUNCTION) * Math.SQRT2
      const bridgeHalf = 21
      const approach = distance - bridgeHalf
      const midpoint = -(distance + bridgeHalf) / 2
      this.box(C.stone, 0, -0.07, midpoint + 2, 10, 0.08, approach - 4)
      this.box(C.road, 0, -0.015, midpoint, 7, 0.04, approach)
      for (let z = -25; z > -distance + 4; z -= 5) this.box('#e7cf89', 0, 0.02, z, 0.1, 0.02, 2.4)
      this.fixture('building', () => {
        for (let i = 0; i < 7; i++) {
          const z = -18 + i * 6
          this.put('box', '#9b9788', 0, -0.6, z, 9.4, 1.3, 6)
          this.put('box', C.road, 0, 0.065, z, 7, 0.08, 6, 0, 'asphalt', false, false)
        }
        for (const z of [-9, 9]) this.box('#9e9b8c', 0, -3, z, 8, 5, 1.6)
        for (let z = -20; z < 21; z += 5) this.put('box', '#e7cf89', 0, 0.12, z, 0.1, 0.02, 2.4, 0, null, false, false)
      })
      for (const x of [-4.25, 4.25]) {
        for (let i = 0; i < 14; i++)
          this.fixture('prop', () => {
            const z = -19.5 + i * 3
            this.box(C.trim, x, 0.65, z, 0.4, 1.3, 3)
            this.box('#d8cdb6', x, 1.35, z, 0.65, 0.2, 0.65)
          })
      }
      this.obstacle(0, 35, 20.5, 9, 80, 0.7)
    })
  }

  private car(x: number, z: number, color: string, angle: number, collision: boolean) {
    return this.structure('car', () =>
      this.atMeters(
        x,
        z,
        angle,
        () => {
          this.box('#26363c', 0, 0.38, 0, 1.65, 0.3, 3.8)
          this.box(color, 0, 0.8, 0, 1.85, 0.7, 4)
          this.box(color, 0, 1.35, -0.2, 1.6, 0.6, 2)
          this.box('#385766', 0, 1.4, 0.84, 1.4, 0.45, 0.09)
          this.box('#385766', 0, 1.4, -1.23, 1.4, 0.4, 0.09)
          for (const side of [-1, 1]) {
            this.box('#385766', side * 0.815, 1.4, -0.2, 0.04, 0.38, 1.7)
            this.box('#e8dfb1', side * 0.6, 0.82, 2.02, 0.4, 0.2, 0.05)
            this.box('#aa493d', side * 0.6, 0.82, -2.02, 0.4, 0.2, 0.05)
            for (const dz of [-1.2, 1.2]) this.put('sphere', '#263037', side * 0.88, 0.39, dz, 0.23, 0.39, 0.39)
          }
          if (collision) this.obstacle(0, 0.8, 0, 1.9, 1.6, 4.1)
        },
        collision ? 0.17 : 0,
      ),
    )
  }

  private createTraffic() {
    // Reuse the same instancing builder for each moving car, with shared geometries.
    const routes = trafficRoutes((half, radius) => this.roundedRoute(half, radius))
    const colors = ['#c26850', '#e9be59', '#d6ded4', '#668f9b', '#607c70', '#dfd2b8', '#986a64']
    for (const [i, driver] of routes.entries()) {
      const owner = this.car(0, 0, colors[i % colors.length], 0, false)
      const group = new THREE.Group()
      this.flush(group)
      this.root.add(group)
      owner.transform = group
      this.traffic.push({ mesh: group, driver, owner })
    }
    this.update(0)
  }

  private flush(target = this.root) {
    for (const [shape, instances] of this.batches) {
      // Spatial batches allow camera and shadow frusta to reject distant blocks.
      const chunks = new Map<number, Instance[]>()
      for (const instance of instances) {
        const key =
          target === this.root
            ? cellKey(
                Math.floor(instance.matrix.elements[12] / RENDER_CELL_SIZE),
                Math.floor(instance.matrix.elements[14] / RENDER_CELL_SIZE),
              )
            : 0
        if (!chunks.has(key)) chunks.set(key, [])
        chunks.get(key)!.push(instance)
      }
      for (const group of chunks.values()) {
        // Only box batches need per-instance surface data. Keep all materials
        // in the same draw, including untextured trim, glass, and road markings.
        const textured = group.some(instance => instance.surface !== null)
        const occluders = group.some(instance => instance.buildingOwner)
        const geometry = textured || occluders ? this.geometries[shape].clone() : this.geometries[shape]
        if (textured) {
          const surfaces = new Float32Array(group.length * 3)
          group.forEach((instance, i) => surfaces.set(this.textures.values(instance.surface), i * 3))
          geometry.setAttribute('citySurface', new THREE.InstancedBufferAttribute(surfaces, 3))
        }
        if (occluders) {
          const attribute = new THREE.InstancedBufferAttribute(new Float32Array(group.length).fill(1), 1)
          attribute.setUsage(THREE.DynamicDrawUsage)
          geometry.setAttribute('cameraOpacity', attribute)
          group.forEach((instance, index) => {
            if (instance.buildingOwner) this.occlusion.register(instance.buildingOwner, instance, attribute, index)
          })
        }
        const baseMaterial = shape === 'bulb' ? this.lamps : textured ? this.textures.material : this.material
        const material = occluders ? this.occlusion.material(baseMaterial) : baseMaterial
        const mesh = new THREE.InstancedMesh(geometry, material, group.length)
        group.forEach((instance, i) => {
          mesh.setMatrixAt(i, instance.matrix)
          mesh.setColorAt(i, instance.color)
          instance.mesh = mesh
          instance.index = i
        })
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
        mesh.castShadow = mesh.receiveShadow = true
        mesh.computeBoundingSphere()
        mesh.name = `City ${shape} (${group.length})`
        target.add(mesh)
      }
    }
    this.batches.clear()
  }

  buildingAt(position: THREE.Vector3) {
    for (const [owner, { origin, inverseRotation, bounds }] of this.buildingBounds) {
      if (owner.tower && owner.damaged) continue
      const local = this.local.copy(position).sub(origin).applyQuaternion(inverseRotation)
      if (
        local.x > bounds.min.x + 0.35 &&
        local.x < bounds.max.x - 0.35 &&
        local.z > bounds.min.z + 0.35 &&
        local.z < bounds.max.z - 0.35 &&
        local.y > bounds.min.y - 0.18 &&
        local.y < bounds.max.y - 0.35
      )
        return owner
    }
    return null
  }

  updateOcclusion(camera: THREE.Camera, character: THREE.Vector3, delta: number, enabled = true) {
    this.destruction.buildingMeshes(this.occlusionFragments)
    return this.occlusion.update(camera, character, delta, this.occlusionFragments, enabled)
  }

  dispose() {
    this.cityWater.dispose()
    this.parkPond?.dispose()
    this.occlusion.dispose()
    this.destruction.dispose()
    this.textures.dispose()
  }

  private roofGeometry() {
    const shape = new THREE.Shape()
    shape.moveTo(-0.5, -0.5)
    shape.lineTo(0.5, -0.5)
    shape.lineTo(0, 0.5)
    shape.closePath()
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false })
    geometry.translate(0, 0, -0.5)
    return geometry
  }

  addColliders(world: RAPIER.World) {
    this.occlusion.reset()
    // One reusable static environment is attached to each new physics world.
    // The support follows the original rounded island. A rectangular support
    // would hold a descending swimmer above the visible sea at every corner.
    const coastOutline = this.roundShape(ISLAND_HALF * 2, ISLAND_HALF * 2, ISLAND_RADIUS).getPoints(40)
    const vertices = new Float32Array(coastOutline.length * 6)
    coastOutline.forEach(({ x, y }, i) => {
      vertices.set(
        [
          x * CITY_SCALE,
          GROUND_HEIGHT,
          -y * CITY_SCALE,
          x * CITY_SCALE,
          GROUND_HEIGHT - 0.24 * CITY_SCALE,
          -y * CITY_SCALE,
        ],
        i * 6,
      )
    })
    const ground = world.createCollider(RAPIER.ColliderDesc.convexHull(vertices)!.setFriction(0.85))
    this.destruction.reset(world, ground)
    // A single submerged support lets the hero reach the water after flying over the coast.
    world.createCollider(RAPIER.ColliderDesc.cuboid(SEA_HALF, 0.1, SEA_HALF).setTranslation(0, SEA_FLOOR - 0.1, 0))
    for (const { center, shape, rotation, owner } of this.obstacles) {
      if (owner?.kind === 'tree') continue
      const collider = world.createCollider(
        new RAPIER.ColliderDesc(shape)
          .setTranslation(center.x, center.y, center.z)
          .setRotation(rotation)
          .setFriction(0.8),
      )
      if (owner) this.destruction.register(owner, collider)
    }
    // Crown and trunk colliders follow visible tree primitives, so a beam can
    // cut branches and foliage as well as the load-bearing trunk.
    if (!this.treeColliders.size) {
      const point = new THREE.Vector3()
      for (const owner of this.destruction.objects) {
        if (owner.kind !== 'tree') continue
        this.treeColliders.set(
          owner,
          owner.parts.map(part => {
            const source = part.geometry.getAttribute('position')
            const vertices = new Float32Array(source.count * 3)
            for (let i = 0; i < source.count; i++)
              point
                .fromBufferAttribute(source, i)
                .applyMatrix4(part.matrix)
                .toArray(vertices, i * 3)
            return new RAPIER.ColliderDesc(new RAPIER.ConvexPolyhedron(vertices)).setFriction(0.8)
          }),
        )
      }
    }
    for (const [owner, colliders] of this.treeColliders) {
      for (const desc of colliders) this.destruction.register(owner, world.createCollider(desc))
    }
    for (const car of this.traffic) {
      car.body = world.createRigidBody(
        RAPIER.RigidBodyDesc.kinematicPositionBased()
          .setUserData(car.driver)
          .setTranslation(car.mesh.position.x, 0, car.mesh.position.z)
          .setRotation(car.mesh.quaternion),
      )
      const s = STREET_OBJECT_SCALE
      const collider = world.createCollider(
        RAPIER.ColliderDesc.cuboid(0.95 * s, 0.8 * s, 2.05 * s)
          .setTranslation(0, 0.8 * s, 0)
          .setFriction(0.6),
        car.body,
      )
      this.destruction.register(car.owner, collider)
      car.owner.stop = () => {
        car.owner.velocity = car.body ? new THREE.Vector3().copy(car.body.linvel()) : new THREE.Vector3()
        if (car.body) world.removeRigidBody(car.body)
        car.body = undefined
      }
    }
  }

  private nearby(position: THREE.Vector3, radius: number) {
    this.candidates.length = 0
    this.candidateSet.clear()
    for (
      let x = Math.floor((position.x - radius) / CELL_SIZE);
      x <= Math.floor((position.x + radius) / CELL_SIZE);
      x++
    ) {
      for (
        let z = Math.floor((position.z - radius) / CELL_SIZE);
        z <= Math.floor((position.z + radius) / CELL_SIZE);
        z++
      ) {
        const cell = this.obstacleCells.get(cellKey(x, z))
        if (!cell) continue
        for (const obstacle of cell)
          if (!obstacle.owner?.damaged && !this.candidateSet.has(obstacle)) {
            this.candidateSet.add(obstacle)
            this.candidates.push(obstacle)
          }
      }
    }
    // Preserve construction order at corners where several façades overlap.
    return this.candidates.sort((a, b) => a.order - b.order)
  }

  /** Keep the standing support outside obstacles, so it never pulls a body through a wall. */
  constrainMovement(position: THREE.Vector3, direction: THREE.Vector3) {
    if (direction.lengthSq() === 0) return
    const local = this.local
    const step = this.travelStep.copy(direction).multiplyScalar(0.7)
    for (const obstacle of this.nearby(position, 1.5)) {
      if (
        obstacle.center.y + obstacle.half.y < position.y - 1.25 ||
        obstacle.center.y - obstacle.half.y > position.y + 1.1
      )
        continue
      local.copy(position).add(step).sub(obstacle.center).applyQuaternion(obstacle.inverse)
      if (Math.abs(local.x) < obstacle.half.x + 0.5 && Math.abs(local.z) < obstacle.half.z + 0.5) {
        // Slide along a façade, rather than stopping diagonal input completely.
        const localStep = this.localStep.copy(step).applyQuaternion(obstacle.inverse)
        const depthX = obstacle.half.x + 0.5 - Math.abs(local.x)
        const depthZ = obstacle.half.z + 0.5 - Math.abs(local.z)
        if (depthX < depthZ) {
          if (localStep.x * (local.x - localStep.x) < 0) localStep.x = 0
        } else if (localStep.z * (local.z - localStep.z) < 0) localStep.z = 0
        direction.copy(localStep.applyQuaternion(obstacle.rotation)).divideScalar(0.7)
        step.copy(direction).multiplyScalar(0.7)
      }
    }
  }

  groundHeightAt(position: THREE.Vector3) {
    let height = offshore(position.x, position.z) ? SEA_FLOOR : GROUND_HEIGHT
    this.supportRay.origin.x = position.x
    this.supportRay.origin.y = position.y
    this.supportRay.origin.z = position.z
    for (const obstacle of this.nearby(position, 0.4)) {
      if (!obstacle.landing) continue
      const hit = obstacle.shape.castRayAndGetNormal(
        this.supportRay,
        obstacle.center,
        obstacle.rotation,
        position.y - height,
        false,
      )
      if (hit && hit.normal.y > 0.65) height = Math.max(height, position.y - hit.timeOfImpact)
    }
    return this.destruction.groundHeightAt(position, height)
  }

  oceanWaterHeight(point: THREE.Vector3Like) {
    return oceanWaterHeight(point)
  }

  oceanSwimSurface(point: THREE.Vector3Like) {
    return this.cityWater.swimSurface(point)
  }

  beamWaterContact = (start: THREE.Vector3, end: THREE.Vector3, out: THREE.Vector3) =>
    this.cityWater.beamContact(start, end, out, this.parkPond)

  waterSurface(point: THREE.Vector3Like) {
    return this.cityWater.contactHeight(point) ?? this.parkPond?.contactHeight(point)
  }

  nearWater(point: THREE.Vector3Like) {
    return this.cityWater.near(point) || this.parkPond?.near(point)
  }

  inWater(point: THREE.Vector3Like) {
    return this.cityWater.contains(point) || !!this.parkPond?.contains(point)
  }

  fountainDistance(listener: THREE.Vector3) {
    if (!this.jets.visible) return Infinity
    const hit = this.jets.hits[0]
    return Math.hypot(listener.x - fountain.x * CITY_SCALE, listener.y - hit.y, listener.z - fountain.z * CITY_SCALE)
  }

  updatePond(
    delta: number,
    camera: THREE.Vector3,
    parts: ReadonlyMap<string, WaterBodyPart> | undefined,
    reduced: boolean,
    swimming = false,
  ) {
    this.parkPond?.update(delta, camera, parts, reduced, undefined, this.breath)
    const splash = this.cityWater.update(delta, camera, parts, reduced, this.breath, swimming)
    return this.parkPond?.splash.speed ? this.parkPond.splash : splash
  }

  setWaterWeather(time: number, wind: number, direction: number, focus: THREE.Vector3Like) {
    this.waterWeather.update(time, wind, direction, focus)
  }

  setNight(night: boolean) {
    this.cityWater.setNight(night)
    this.parkPond?.setNight(night)
    this.water.uniforms.night.value = Number(night)
    this.lamps.emissiveIntensity = night ? 3 : 0.35
    this.glow.opacity = night ? 0.18 : 0
    this.nightLights.forEach(light => {
      light.intensity = night ? 14 : 0
    })
  }

  resetTraffic() {
    this.cityWater.reset()
    this.parkPond?.reset()
    this.trafficTime = 0
    for (const car of this.traffic) car.driver.reset()
    this.update(0)
    for (const car of this.traffic) {
      if (car.owner.damaged) continue
      car.body?.setTranslation(car.mesh.position, true)
      car.body?.setRotation(car.mesh.quaternion, true)
    }
  }

  stepTraffic(time: number, world: RAPIER.World, player: THREE.Vector3) {
    this.trafficStep = time - this.trafficTime
    this.trafficTime = time
    for (const car of this.traffic) {
      if (car.owner.damaged) continue
      car.driver.step(this.trafficStep, world, this.traffic, player)
      const p = car.driver.pose
      const angle = Math.atan2(p.dx, p.dz)
      car.body?.setNextKinematicTranslation({ x: p.x * CITY_SCALE, y: 0, z: p.z * CITY_SCALE })
      car.body?.setNextKinematicRotation({ x: 0, y: Math.sin(angle / 2), z: 0, w: Math.cos(angle / 2) })
    }
  }

  update(time: number) {
    this.destruction.sync()
    this.water.uniforms.time.value = time
    const alpha = this.trafficStep ? THREE.MathUtils.clamp(1 + (time - this.trafficTime) / this.trafficStep, 0, 1) : 1
    for (const car of this.traffic) {
      if (car.owner.damaged) continue
      const { previous: a, pose: b } = car.driver
      const lerp = THREE.MathUtils.lerp
      car.mesh.rotation.y = Math.atan2(lerp(a.dx, b.dx, alpha), lerp(a.dz, b.dz, alpha))
      car.mesh.position.set(lerp(a.x, b.x, alpha) * CITY_SCALE, 0, lerp(a.z, b.z, alpha) * CITY_SCALE)
    }
    if (this.streetLampPools) {
      const { mesh, owners, matrices, hidden } = this.streetLampPools
      owners.forEach((owner, i) => {
        if (hidden[i] === owner.damaged) return
        hidden[i] = owner.damaged
        mesh.setMatrixAt(i, owner.damaged ? this.hiddenLampMatrix : matrices[i])
        mesh.instanceMatrix.needsUpdate = true
      })
    }
    if (this.jets) {
      this.jets.visible = !this.fountain?.damaged
      this.jets.update(time, this.cityWater.fountainHeight)
    }
  }
}
