import RAPIER from '@dimforge/rapier3d'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { GameAudio } from './GameAudio'
import type { CameraView, FlightTelemetry, MovementDirection, Settings } from './GameTypes'
import { HARD_IMPACT, ImpactTime } from './ImpactTime'
import { LaserCharge } from './LaserCharge'
import { breaksOnContact } from './destruction/LaserDestruction'
import { BlowEffect, BLOW_RANGE, BreathField } from './effects/BlowEffect'
import { HeatVision } from './effects/HeatVision'
import { ImpactDust } from './effects/ImpactDust'
import { ImpactFlash } from './effects/ImpactFlash'
import { ImpactShake } from './effects/ImpactShake'
import { WindEffect, windAt } from './effects/WindEffect'
import { CapeMotion } from './hero/CapeMotion'
import { CapePattern } from './hero/CapePattern'
import { CapeScraps } from './hero/CapeScraps'
import { CapeSurface } from './hero/CapeSurface'
import { fabricMaterial } from './hero/FabricAir'
import { Ragdoll } from './hero/Ragdoll'
import { City } from './world/City'
import { CITY_SCALE, ISLAND_HALF } from './world/cityLayout'

// Render tailoring separately: 53% fewer physics particles than the 19×19 grid.
const COUNT = 13
const CLOTH_MASS = 2 * (18 * 18 * 0.025)
const CAPE_MASS = 1.2
// Cape collides with the environment (1), itself (2) and body copies (8).
// The real ragdoll (4) and sewn shoulder copies (16) never receive cape forces.
const CAPE_COLLISION_GROUPS = 0x0002000b
// High-speed flight needs the environment and chest contacts. The collar and
// CapeMotion's rear boundary still keep the cloth behind the animated body.
const FAST_CAPE_COLLISION_GROUPS = 0x00020021
const FAST_CAPE_ENTER_SPEED = 45
const FAST_CAPE_EXIT_SPEED = 35
// Fixed 120 Hz physics; rendering interpolates on every display refresh.
const STEP = 1 / 120
const MAX_STEPS_PER_FRAME = 4
const CITY_WORLD_HALF = ISLAND_HALF * CITY_SCALE
const CAMERA_ROTATE_SPEED = 1.35
const CAMERA_SHOULDER_OFFSET = 1.4
const CAMERA_DEFAULT_ZOOM = 1.2
const CAMERA_GROUNDED_ZOOM = 1.22
const CAMERA_INTERIOR_ZOOM = 1.3
const CAMERA_GROUND_CLEARANCE = 0.35
const DAY_SKY = '#77cbfa'
const DAY_AMBIENT = '#e2f5ff'
const DAY_SUN = '#fff0d6'
const vector = (x: number, y: number, z: number) => ({ x, y, z })
const MOVEMENT_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight'])

function capeDescription(pattern: CapePattern) {
  const desc = RAPIER.SoftBodyDesc.trimesh(pattern.rest, pattern.indices)
  if (!desc) throw new Error('ساخت پارچهٔ شنل ناموفق بود')
  return desc.setShapeMatching(false)
}

export class ClothLab {
  private renderer: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private sky = new THREE.Color(DAY_SKY)
  private fog = new THREE.Fog(this.sky, 450, 1100)
  private touchDevice = window.matchMedia('(pointer: coarse)').matches
  private camera = new THREE.PerspectiveCamera(42, 1, 0.1, 1600)
  get mapBuildings() {
    return this.city.mapBuildings
  }
  private city: City
  private cameraView: CameraView = 'player'
  private ambient = new THREE.HemisphereLight(DAY_AMBIENT, '#799b73', 1.6)
  private controls: OrbitControls
  private world: RAPIER.World | null = null
  private cloth: RAPIER.SoftBody | null = null
  private ragdoll: Ragdoll | null = null
  private clothMesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material> | null = null
  private capeSurface: CapeSurface | null = null
  private capePattern = new CapePattern(COUNT)
  private scraps = new CapeScraps(this.scene)
  private capeStrike = 0.5
  private capeMotion: CapeMotion | null = null
  private fastCape = false
  private clothPositions = new Float32Array(0)
  private previousClothPositions = new Float32Array(0)
  private raf = 0
  private previousTime = 0
  private accumulator = 0
  private elapsed = 0
  private sizeObserver: ResizeObserver
  private pointerLocked = false
  private lookOffset = new THREE.Vector3()
  private pendingLook = new THREE.Vector2()
  private lookAngles = new THREE.Spherical()
  private settings: Settings
  private keys = new Set<string>()
  private touchDirections = new Set<MovementDirection>()
  private touchFlight = false
  private touchRunning = false
  private touchDescending = false
  private skipFirstMouseShot = true
  private mouseLaser = false
  private pendingMouseShot = false
  private touchLaser = false
  private touchBlow = false
  private blowCooldown = 0
  private impactDestruction = false
  private impactDestructionUntil: number | null = null
  private impactDestructionRecovery = false
  private destructionContacts: {
    collider: RAPIER.Collider
    point: THREE.Vector3
    normal: THREE.Vector3
    speed: number
  }[] = []
  private flightContacts: {
    collider: RAPIER.Collider
    from: THREE.Vector3
    to: THREE.Vector3
    normal: THREE.Vector3
  }[] = []
  private impactFlash: ImpactFlash
  private capeWear = 0
  private suitWear = 0
  private lastWearTime = -Infinity
  private impactTime = new ImpactTime()
  private impactShake = new ImpactShake()
  private flightFrom = new THREE.Vector3()
  private flightTo = new THREE.Vector3()
  private heatVision: HeatVision
  private laserCharge = new LaserCharge()
  private impactDust: ImpactDust
  private windEffect: WindEffect
  private blowEffect: BlowEffect
  private breath = new BreathField()
  private audio = new GameAudio()
  private wet = false
  private swingingFeet = 0
  private telemetryTime = 0
  private renderDirty = true
  private disposed = false
  private renderScale = 1
  private frameAverage = STEP
  private qualityTime = 0
  private movementForward = new THREE.Vector3()
  private movementRight = new THREE.Vector3()
  private movement = new THREE.Vector3()
  private focus = new THREE.Vector3()
  private followOffset = new THREE.Vector3()
  private cameraRight = new THREE.Vector3()
  private cameraZoom = 1
  private keyLight = new THREE.DirectionalLight(DAY_SUN, 3)
  private sunOffset = new THREE.Vector3(-75, 140, 65)

  constructor(
    private host: HTMLElement,
    settings: Settings,
    private onTelemetry: (telemetry: FlightTelemetry) => void = () => {},
    private onPointerUnlock: () => void = () => {},
  ) {
    this.settings = { ...settings }
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.touchDevice,
      alpha: false,
      powerPreference: 'high-performance',
    })
    this.renderer.outputColorSpace = THREE.SRGBColorSpace
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 0.95
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
    this.renderer.domElement.className = 'scene-canvas'
    this.renderer.domElement.tabIndex = 0
    this.renderer.domElement.setAttribute(
      'aria-label',
      'کچل‌من؛ WASD حرکت، Space برخاستن و صعود، W پرواز در جهت موس، Shift همراه W سرعت ۱۰ برابر، C فرود، F یا کلیک چپ لیزر چشم، G فوت پرقدرت، X رهاشدن، X یا Space بازگشت کنترل؛ کلیک برای کنترل موس و Escape برای منو',
    )
    host.appendChild(this.renderer.domElement)

    this.camera.position.set(0, 250, 190)
    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enabled = settings.playing
    this.controls.enableDamping = true
    this.controls.enablePan = false
    this.controls.minDistance = 4
    this.controls.maxDistance = 600
    this.controls.maxPolarAngle = Math.PI - 0.08
    this.controls.minPolarAngle = 0.08
    this.controls.target.set(0, 0, 0)
    this.controls.addEventListener('change', this.invalidate)

    this.scene.background = this.sky
    this.scene.fog = this.fog
    this.scene.add(this.ambient)
    const key = this.keyLight
    key.position.copy(this.sunOffset)
    key.castShadow = true
    const shadowSize = this.touchDevice ? 1024 : 2048
    key.shadow.mapSize.set(shadowSize, shadowSize)
    key.shadow.camera.left = -115
    key.shadow.camera.right = 115
    key.shadow.camera.top = 115
    key.shadow.camera.bottom = -115
    key.shadow.normalBias = 0.16
    key.shadow.bias = -0.00005
    this.scene.add(key, key.target)

    this.impactDust = new ImpactDust(this.scene, this.breath)
    this.city = new City(
      this.scene,
      this.renderer.capabilities.getMaxAnisotropy(),
      this.invalidate,
      this.onDebris,
      this.breath,
    )
    this.heatVision = new HeatVision(this.scene, this.city.beamWaterContact, this.breath)
    this.impactFlash = new ImpactFlash(this.scene)
    this.windEffect = new WindEffect(this.scene)
    this.blowEffect = new BlowEffect(this.scene)

    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDown, true)
    document.addEventListener('mousemove', this.onMouseMove)
    window.addEventListener('mouseup', this.onMouseUp, true)
    document.addEventListener('pointerlockchange', this.onPointerLockChange)
    window.addEventListener('blur', this.onBlur)
    window.addEventListener('keydown', this.onKeyDown)
    window.addEventListener('keyup', this.onKeyUp)
    document.addEventListener('visibilitychange', this.onVisibilityChange)
    this.sizeObserver = new ResizeObserver(this.resize)
    this.sizeObserver.observe(host)
    this.resize()
    this.reset()
    this.setCameraView('player')
  }

  update(settings: Settings) {
    const wasPlaying = this.settings.playing
    const rebuild = settings.mode !== this.settings.mode || settings.stiffness !== this.settings.stiffness
    this.settings = { ...settings }
    if (!settings.standing) {
      this.impactDestruction = false
      this.impactDestructionUntil = null
      this.impactDestructionRecovery = false
    }
    if (this.world) this.world.gravity = vector(0, -settings.gravity, 0)
    if (rebuild) this.reset()
    else this.ragdoll?.setStanding(settings.standing)
    if (!settings.playing || !settings.standing) this.clearMovement()
    if (!settings.playing) this.unlockPointer()
    this.controls.enabled = settings.playing
    if (wasPlaying !== settings.playing) {
      this.previousTime = 0
      this.frameAverage = STEP
      this.qualityTime = 0
    }
    this.invalidate()
  }

  reset() {
    this.wet = false
    this.swingingFeet = 0
    this.impactTime.reset()
    this.impactFlash.update(1, 1, this.camera.aspect)
    this.capeWear = 0
    this.suitWear = 0
    this.lastWearTime = -Infinity
    this.blowCooldown = 0
    this.impactShake.clear()
    this.flightContacts.length = 0
    this.impactDestruction = false
    this.impactDestructionUntil = null
    this.impactDestructionRecovery = false
    this.destructionContacts.length = 0
    this.clearMovement()
    this.skipFirstMouseShot = true
    this.laserCharge.reset()
    this.breath.reset()
    this.impactDust.clear()
    this.capeMotion = null
    this.capePattern = new CapePattern(COUNT)
    this.fastCape = false
    this.ragdoll?.dispose()
    if (this.world) this.scraps.clear(this.world)
    this.world?.free()
    this.world = new RAPIER.World(vector(0, -this.settings.gravity, 0))
    this.world.integrationParameters.dt = STEP
    this.world.integrationParameters.softBodiesMaxExtraSubsteps = 1
    this.world.integrationParameters.numSolverIterations = 4
    this.world.integrationParameters.maxCcdSubsteps = 1
    this.city.addColliders(this.world)
    this.elapsed = 0
    this.accumulator = 0
    this.previousTime = 0
    this.city.resetTraffic()
    if (this.clothMesh) {
      this.scene.remove(this.clothMesh)
      if (this.capeSurface) this.capeSurface.dispose()
      else {
        this.clothMesh.geometry.dispose()
        this.clothMesh.material.dispose()
      }
    }
    this.capeSurface = null

    const cape = this.settings.mode === 'cape'
    this.ragdoll = new Ragdoll(this.world, this.scene, 0, this.settings.standing, this.onImpact, this.invalidate)
    this.ragdoll.configureFlightDestruction(this.recordFlightContact, this.flightBuilding)
    this.ragdoll.configureImpactPassThrough(this.canBreakPropWithoutFalling)
    this.ragdoll.controlFocus(this.focus)
    if (this.cameraView === 'player') this.setCameraView('player')

    this.cloth = this.createCloth()
    if (cape) {
      // Sew every vertex of the collar: outer sections follow the shoulders,
      // and the entire middle section follows the upper back, without gaps.
      for (let column = 0; column < COUNT; column++) {
        const across = column / (COUNT - 1)
        const part = across < 0.14 ? 'rightShoulder' : across > 0.86 ? 'leftShoulder' : 'chest'
        this.cloth.attachParticle(column * COUNT, this.ragdoll.capeBodies.get(part)!)
      }
      this.capeMotion = new CapeMotion(this.cloth, this.ragdoll.capeBodies.get('chest')!, this.capePattern)
    }

    const positions = this.cloth.particlePositions()
    this.clothPositions = new Float32Array(positions)
    this.previousClothPositions = new Float32Array(positions)
    if (cape) {
      this.capeSurface = new CapeSurface(this.capePattern, this.touchDevice ? 3 : 4)
      this.ragdoll.appearance.addRim(this.capeSurface.material)
      this.clothMesh = new THREE.Mesh(this.capeSurface.geometry, this.capeSurface.material)
      this.ragdoll.appearance.clothing.shade(this.capeSurface.material)
      this.ragdoll.appearance.clothing.add(this.clothMesh)
    } else {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute(
        'position',
        new THREE.BufferAttribute(new Float32Array(positions), 3).setUsage(THREE.DynamicDrawUsage),
      )
      geometry.setIndex(Array.from(this.cloth.boundary()))
      this.clothMesh = new THREE.Mesh(
        geometry,
        new THREE.MeshStandardMaterial({
          color: '#536dff',
          side: THREE.DoubleSide,
          roughness: 0.68,
          metalness: 0.02,
        }),
      )
    }
    this.clothMesh.castShadow = true
    this.clothMesh.receiveShadow = true
    this.clothMesh.frustumCulled = false
    this.scene.add(this.clothMesh)
    this.updateMesh()
    this.invalidate()
  }

  private createCloth(fastCape = false) {
    const cape = this.settings.mode === 'cape'
    const spacing = 2.7 / (COUNT - 1)
    const mass = cape ? CAPE_MASS : CLOTH_MASS
    const radius = cape ? 0.018 : 0.04
    const material = cape
      ? fabricMaterial(this.settings.stiffness)
      : RAPIER.SoftBodyMaterial.uniform(this.settings.stiffness, 1)
    const groups = !cape ? 0xffffffff : fastCape ? FAST_CAPE_COLLISION_GROUPS : CAPE_COLLISION_GROUPS
    const desc = cape
      ? capeDescription(this.capePattern)
      : RAPIER.SoftBodyDesc.cloth(
          vector(-1.35, 3.75, -1.35),
          vector(spacing, 0, 0),
          vector(0, 0, spacing),
          COUNT,
          COUNT,
        )
    return this.world!.createSoftBody(
      desc
        .setMaterial(material)
        .setParticleMass(mass / (COUNT * COUNT))
        .setParticleRadius(radius)
        .setSurfaceCollider(RAPIER.ColliderDesc.ball(radius).setFriction(0.85).setCollisionGroups(groups))
        .setSelfContacts(!fastCape)
        .setAdditionalPgsIterations(1)
        .setLinearDamping(cape ? 0 : 1)
        .setCanSleep(false),
    )
  }

  private updateCapeCollision() {
    if (!this.capeMotion || !this.ragdoll || !this.cloth || !this.world) return
    const threshold = this.fastCape ? FAST_CAPE_EXIT_SPEED : FAST_CAPE_ENTER_SPEED
    const controlledFlight = this.ragdoll.isAirborne && !this.ragdoll.isReleased && !this.ragdoll.isRecovering
    const fast = controlledFlight && this.ragdoll.speed >= threshold
    const stage = this.capeWear
    const torn = stage > this.capePattern.stage
    if (!torn && fast === this.fastCape) return
    // Rebuild outside Rapier queries. Cutting and changing contact detail in the
    // same tick requires only one allocation. Rest lengths never bake in stretch.
    if (torn) {
      const next = new CapePattern(COUNT, stage, this.capePattern, this.capeMotion.tearOrigin(this.capeStrike))
      this.scraps.release(this.world, this.cloth, this.capePattern, next, this.settings.stiffness)
      this.capePattern = next
    }
    if (!this.capePattern.panels.length) {
      this.ragdoll.appearance.finishCape()
      // The short ends belong to the clasps. No free cloth remains to solve.
      this.world.removeSoftBody(this.cloth)
      this.cloth = this.capeMotion = null
      this.fastCape = false
      this.capeSurface?.tear(this.capePattern)
      if (this.clothMesh) this.clothMesh.visible = false
      this.previousClothPositions = this.clothPositions = new Float32Array(0)
      return
    }
    const cloth = this.createCloth(fast)
    this.capeMotion.replaceCloth(cloth, this.capePattern)
    if (torn) {
      this.capeSurface?.tear(this.capePattern)
      this.clothPositions = new Float32Array(cloth.particlePositions())
      this.previousClothPositions = new Float32Array(this.clothPositions)
    }
    this.world.removeSoftBody(this.cloth)
    this.cloth = cloth
    this.fastCape = fast
  }

  private trafficPlayer = new THREE.Vector3()
  private waterSurface = (point: THREE.Vector3Like) => this.city.waterSurface(point)
  private oceanSurface = (point: THREE.Vector3Like) => this.city.oceanWaterHeight(point)
  private localOceanSurface = (point: THREE.Vector3Like) => this.city.oceanSwimSurface(point)

  private step() {
    if (!this.world || !this.ragdoll) return
    this.elapsed += STEP
    this.city.stepTraffic(this.elapsed, this.world, this.ragdoll.controlFocus(this.trafficPlayer))
    this.updateMovement()
    if (this.impactDestructionUntil !== null && this.elapsed >= this.impactDestructionUntil - 1e-8) {
      this.impactDestruction = false
      this.impactDestructionUntil = null
    }
    this.destructionContacts.length = 0
    this.flightContacts.length = 0
    this.ragdoll.setCollisionProtection(
      this.impactDestruction &&
        this.settings.standing &&
        (this.impactDestructionRecovery || this.impactDestructionUntil !== null),
    )
    const destructiveContacts = this.recordDestructiveContact
    const wasRecovering = this.ragdoll.isRecovering
    this.ragdoll.step(
      STEP,
      destructiveContacts,
      this.isDestructibleCollider,
      this.oceanSurface,
      this.localOceanSurface,
      this.waterSurface,
    )
    if (this.impactDestructionRecovery && !this.ragdoll.isRecovering && (wasRecovering || !this.ragdoll.isReleased)) {
      this.impactDestructionRecovery = false
      this.impactDestructionUntil = this.elapsed + 6
    }
    const air = windAt(this.settings.wind, this.elapsed)
    this.scraps.step(this.world, STEP, air, this.settings.windDirection, this.elapsed)
    this.capeMotion?.beforeStep(STEP, air, this.settings.windDirection, this.elapsed, this.ragdoll.forwardGroundSpeed)
    this.cloth?.resetForces(true)
    if (this.cloth && this.settings.wind > 0 && !this.capeMotion) {
      const wind = air / 3
      const angle = (this.settings.windDirection * Math.PI) / 180
      const force = wind * 0.08 * Math.sin(this.elapsed * 2.8)
      this.cloth.addForce(vector(Math.cos(angle) * force, 0, Math.sin(angle) * force), true)
    }
    this.previousClothPositions.set(this.clothPositions)
    this.world.step()
    this.ragdoll.checkForImpact(destructiveContacts)
    this.city.destruction.afterPhysicsStep()
    for (const contact of this.destructionContacts)
      this.city.destruction.queueContact(
        contact.collider,
        contact.point,
        contact.normal,
        contact.speed,
        this.ragdoll.protectedFloor,
      )
    for (const contact of this.flightContacts)
      this.city.destruction.queueFlightPath(contact.collider, contact.from, contact.to, contact.normal)
    if (this.ragdoll.copyFlightSegment(this.flightFrom, this.flightTo))
      this.city.destruction.continueFlightPath(this.flightFrom, this.flightTo)
    else this.city.destruction.endFlightPath()
    this.updateCapeCollision()
    this.capeMotion?.afterStep(STEP)
    if (this.cloth) this.clothPositions.set(this.cloth.particlePositions())
    this.impactDust.step(STEP)
  }

  private updateMesh(alpha = 1) {
    this.scraps.render()
    if (!this.cloth || !this.clothMesh) return
    if (this.capeSurface) {
      const time = Math.max(0, this.elapsed - STEP + alpha * STEP)
      this.capeSurface.update(
        this.previousClothPositions,
        this.clothPositions,
        alpha,
        time,
        windAt(this.settings.wind, time),
      )
      return
    }
    const attribute = this.clothMesh.geometry.getAttribute('position') as THREE.BufferAttribute
    const positions = attribute.array as Float32Array
    for (let i = 0; i < positions.length; i++) {
      const previous = this.previousClothPositions[i]
      positions[i] = previous + (this.clothPositions[i] - previous) * alpha
    }
    attribute.needsUpdate = true
    this.clothMesh.geometry.computeVertexNormals()
  }

  private frame = (time: number) => {
    if (this.disposed || document.hidden || (!this.settings.playing && !this.renderDirty)) {
      this.raf = 0
      return
    }
    if (!this.previousTime) this.previousTime = time
    const frameDelta = (time - this.previousTime) / 1000
    const delta = Math.min(frameDelta, 0.05)
    const scale = this.settings.playing ? this.impactTime.advance(frameDelta) : 0
    const gameDelta = delta * scale
    this.previousTime = time
    if (this.settings.playing) {
      this.smoothLook(delta)
      // Meter the time the previous beam was visible, even on a slow frame.
      this.laserCharge.update(frameDelta * scale, this.heatVision.group.visible)
      // Bound catch-up work so a slow frame cannot start a growing physics backlog.
      this.accumulator = Math.min(this.accumulator + gameDelta, STEP * MAX_STEPS_PER_FRAME)
      let steps = 0
      // Timestamp rounding must not drop a whole tick at 30/60/120 Hz,
      // especially when the accumulator reaches the catch-up ceiling.
      while (this.accumulator >= STEP - 1e-9 && steps < MAX_STEPS_PER_FRAME) {
        this.step()
        this.accumulator = Math.max(0, this.accumulator - STEP)
        steps++
      }
      this.updateMesh(this.accumulator / STEP)
      this.ragdoll?.sync(this.accumulator / STEP)
      this.city.update(Math.max(0, this.elapsed - STEP + this.accumulator))
      this.ragdoll?.renderFocus(this.focus)
      this.city.destruction.updateDebris(gameDelta, this.ragdoll ? this.focus : undefined)
      this.adaptResolution(frameDelta, delta)
    } else {
      this.ragdoll?.renderFocus(this.focus)
    }
    this.updateTelemetry(time)
    this.updateCamera(delta)
    const windTime = Math.max(0, this.elapsed - STEP + this.accumulator)
    this.updateEffects(gameDelta, windTime)
    this.renderScene(delta, windTime)
    this.raf = this.settings.playing ? requestAnimationFrame(this.frame) : 0
  }

  private updateTelemetry(time: number) {
    if (this.settings.playing && this.ragdoll && time - this.telemetryTime > 100) {
      this.telemetryTime = time
      this.onTelemetry({
        state: this.ragdoll.flightState,
        altitude: this.ragdoll.altitude,
        speed: this.ragdoll.speed,
        x: this.focus.x,
        z: this.focus.z,
        heading: this.controls.getAzimuthalAngle() + Math.PI,
        laserCharge: this.laserCharge.level,
        laserCooling: this.laserCharge.isCooling,
        laserFiring: this.isFiringLaser,
      })
    }
  }

  private updateCamera(delta: number) {
    if (this.settings.playing && this.cameraView === 'player' && this.ragdoll) {
      const interior = this.city.buildingAt(this.focus)
      const grounded = this.settings.standing && this.ragdoll.flightState === 'grounded'
      const nextZoom = interior ? CAMERA_INTERIOR_ZOOM : grounded ? CAMERA_GROUNDED_ZOOM : 1
      const zoom = THREE.MathUtils.damp(this.cameraZoom, nextZoom, 6, delta)
      if (Math.abs(zoom - this.cameraZoom) > 1e-4) {
        this.camera.position
          .sub(this.controls.target)
          .multiplyScalar(this.cameraZoom / zoom)
          .add(this.controls.target)
        this.cameraZoom = zoom
      }
      // Translate both the camera and its orbit target to the right shoulder.
      // The center ray stays aligned with the reticle while the hero sits left of it.
      this.cameraRight.set(1, 0, 0).applyQuaternion(this.camera.quaternion)
      this.followOffset
        .copy(this.focus)
        .addScaledVector(this.cameraRight, this.shoulderOffset())
        .sub(this.controls.target)
        .multiplyScalar(1 - Math.exp(-6 * delta))
      this.camera.position.add(this.followOffset)
      this.controls.target.add(this.followOffset)
    }
    if (this.settings.playing && this.cameraView === 'player') {
      this.keyLight.target.position.copy(this.focus)
      this.keyLight.position.copy(this.focus).add(this.sunOffset)
    }
    if (this.settings.playing) this.controls.update(delta)
    this.keepCameraAboveGround()
    if (this.city.updateOcclusion(this.camera, this.focus, delta, this.cameraView === 'player')) this.invalidate()
  }

  private updateEffects(gameDelta: number, windTime: number) {
    const ambientWind = windAt(this.settings.wind, windTime)
    this.windEffect.update(windTime, this.focus, ambientWind, this.settings.windDirection, this.cameraView === 'player')
    this.city.destruction.setFireWind(ambientWind, this.settings.windDirection)
    this.city.setWaterWeather(windTime, ambientWind, this.settings.windDirection, this.focus)
    const head = this.ragdoll?.parts.get('head')?.mesh
    this.heatVision.update(gameDelta, this.isFiringLaser, head, this.camera, this.world, this.city.destruction)
    this.pendingMouseShot = false
    const blowing =
      this.settings.playing &&
      this.settings.standing &&
      !this.ragdoll?.isReleased &&
      !this.ragdoll?.isRecovering &&
      (this.keys.has('KeyG') || this.touchBlow)
    if (blowing && head) {
      this.camera.getWorldDirection(this.breath.direction).normalize()
      this.breath.origin.set(0, -0.045, 0.18)
      head.localToWorld(this.breath.origin)
      this.blowEffect.update(gameDelta, true, this.breath.origin, this.breath.direction)
      this.blowCooldown -= gameDelta
      if (this.blowCooldown <= 0) {
        this.city.destruction.blow(this.breath.origin, this.breath.direction, BLOW_RANGE, 80)
        this.blowCooldown = 0.18
      }
    } else {
      this.blowCooldown = 0
      this.blowEffect.update(0, false, this.breath.origin, this.breath.direction)
    }
    this.breath.update(gameDelta, !!(blowing && head))
    if (this.settings.playing) {
      const splash = this.city.updatePond(
        gameDelta,
        this.camera.position,
        this.ragdoll?.parts,
        this.touchDevice || this.renderScale < 0.85,
        this.ragdoll?.isSwimming,
      )
      this.ragdoll?.appearance.clothing.update(windTime, !!this.city.nearWater(this.focus), this.waterSurface)
      // Foot plants already cover wading. Slow arm swings shouldn't mask them.
      if (splash) {
        const wading = this.ragdoll?.flightState === 'grounded' && this.wet
        if (!wading || (splash.speed >= 1.8 && !/(Foot|Ankle|Shin)$/.test(splash.part))) {
          this.playSplash(splash.point, splash.speed)
        }
      }
    }
  }

  private renderScene(delta: number, windTime: number) {
    const collapse = this.settings.playing ? this.city.destruction.collapseLevel(this.camera.position) : 0
    this.audio.update(
      this.settings.playing && !document.hidden && document.hasFocus(),
      this.heatVision.group.visible,
      this.heatVision.isHittingSurface,
      !!this.ragdoll?.isAirborne,
      this.ragdoll?.speed ?? 0,
      collapse,
      this.city.fountainDistance(this.cameraView === 'player' ? this.focus : this.camera.position),
    )
    if (this.settings.playing && this.ragdoll) this.waterSounds(this.ragdoll)
    if (this.cameraView === 'player') this.impactShake.apply(this.camera, this.settings.playing ? delta : 0, collapse)
    else this.impactShake.clear()
    try {
      // Cull and shade using the same view that Three.js renders, including shake.
      this.camera.updateMatrixWorld()
      const dustExposure = this.impactDust.render(this.camera)
      this.impactFlash.update(
        this.cameraView === 'player' ? this.impactTime.scale : 1,
        this.impactTime.phase,
        this.camera.aspect,
        dustExposure,
        windTime,
      )
      this.renderer.render(this.scene, this.camera)
    } finally {
      this.impactShake.restore(this.camera)
    }
    this.renderDirty = false
  }

  private invalidate = () => {
    this.renderDirty = true
    if (!this.raf && !this.disposed && !document.hidden) this.raf = requestAnimationFrame(this.frame)
  }

  setMuted(muted: boolean) {
    this.audio.setMuted(muted)
  }

  private waterSounds(hero: Ragdoll) {
    // One entry per immersion, even if several limbs arrive in the same frame.
    let wet = false,
      speed = 0
    for (const [id, part] of hero.parts) {
      if (id !== 'pelvis' && id !== 'chest' && id !== 'head' && !id.endsWith('Foot') && !id.endsWith('Hand')) continue
      if (!this.city.inWater(part.mesh.position)) continue
      wet = true
      if (!this.wet) speed = Math.max(speed, part.previousVelocity.length())
    }
    let stepped = false
    let swinging = 0
    if (hero.flightState === 'grounded') {
      for (let i = 0; i < hero.feet.length; i++) {
        const foot = hero.feet[i]
        if (foot.swinging) swinging |= 1 << i
        if (this.swingingFeet & (1 << i) && foot.state === 'stance' && this.city.inWater(foot.position)) {
          this.audio.water(hero.speed, this.camera.position.distanceTo(foot.position), true, i ? 1 : -1)
          stepped = true
        }
      }
    }
    if (wet && !this.wet && !stepped) this.audio.water(speed, this.camera.position.distanceTo(this.focus))
    this.wet = wet
    this.swingingFeet = swinging
  }

  private playSplash(point: THREE.Vector3Like, speed: number) {
    this.cameraRight.set(1, 0, 0).applyQuaternion(this.camera.quaternion)
    const offset = new THREE.Vector3().subVectors(point, this.camera.position)
    const distance = offset.length()
    this.audio.water(speed, distance, false, offset.dot(this.cameraRight) / Math.max(distance, 1))
  }

  private playImpact(point: THREE.Vector3Like, speed: number, debris = false, width = 0) {
    if (this.city.inWater(point)) {
      if (speed >= 1.4) this.playSplash(point, speed)
      return
    }
    this.cameraRight.set(1, 0, 0).applyQuaternion(this.camera.quaternion)
    this.audio.impact(point, speed, this.camera.position, this.cameraRight, debris, width)
  }

  private reactToImpact(speed: number, point: THREE.Vector3Like) {
    if (!this.ragdoll || this.ragdoll.isRecovering) return
    if (this.impactTime.hit(speed)) this.impactShake.hit(speed)
    // Count one crash across all limb contacts, including a flight through a wall.
    if (speed < 8 || this.elapsed - this.lastWearTime < 0.38) return
    this.lastWearTime = this.elapsed
    if (this.suitWear < 100) {
      const previous = Math.ceil(this.suitWear / 20)
      this.suitWear = Math.min(100, this.suitWear + Math.min(20, 5 + speed * 0.42))
      const stage = Math.ceil(this.suitWear / 20)
      if (stage !== previous) this.ragdoll.appearance.setWear(stage)
    }
    if (!this.capeMotion || this.capeWear >= CapePattern.stages) return
    this.capeWear++
    const chest = this.ragdoll.parts.get('chest')!.body
    this.capeStrike =
      0.5 +
      new THREE.Vector3()
        .copy(point)
        .sub(chest.translation())
        .applyQuaternion(new THREE.Quaternion().copy(chest.rotation()).invert()).x
  }

  private onImpact = (point: THREE.Vector3Like, normal: THREE.Vector3Like, speed: number) => {
    this.reactToImpact(speed, point)
    this.impactDust.burst(point, normal, speed)
    this.playImpact(point, speed)
  }

  private onDebris = (
    point: THREE.Vector3Like,
    normal: THREE.Vector3Like,
    speed: number,
    width?: number,
    recoil = false,
  ) => {
    if (recoil) {
      this.impactDust.burst(point, normal, speed, true)
      return
    }
    if (width) {
      this.impactDust.collapse(point, width, speed)
      this.impactShake.collapseHit(speed, this.camera.position.distanceTo(point))
    } else this.impactDust.burst(point, normal, speed)
    this.playImpact(point, speed, !width, width)
  }

  private adaptResolution(frameDelta: number, delta: number) {
    // Ignore suspension/resize stalls; change resolution slowly to avoid oscillation.
    if (frameDelta <= 0 || frameDelta > 0.15) return
    this.frameAverage = THREE.MathUtils.damp(this.frameAverage, frameDelta, 2, delta)
    this.qualityTime += delta
    if (this.qualityTime < 2) return
    this.qualityTime = 0
    const next = THREE.MathUtils.clamp(
      this.renderScale + (this.frameAverage > 0.022 ? -0.1 : this.frameAverage < 0.018 ? 0.05 : 0),
      0.65,
      1,
    )
    if (Math.abs(next - this.renderScale) < 0.001) return
    this.renderScale = next
    // A resolution adjustment must preserve the player's zoom and orbit.
    this.setRenderResolution(Math.max(this.host.clientWidth, 1), Math.max(this.host.clientHeight, 1))
  }

  private setRenderResolution(width: number, height: number) {
    const maxPixels = this.touchDevice ? 1_300_000 : 3_000_000
    this.renderer.setPixelRatio(
      Math.min(window.devicePixelRatio, 1.5, Math.sqrt(maxPixels / (width * height))) * this.renderScale,
    )
  }

  private resize = () => {
    const width = Math.max(this.host.clientWidth, 1)
    const height = Math.max(this.host.clientHeight, 1)
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    // Fullscreen on a Retina display otherwise renders many millions of pixels.
    this.setRenderResolution(width, height)
    this.renderer.setSize(width, height)
    if (this.cameraView === 'city') this.setCameraView('city')
    this.invalidate()
  }

  private shoulderOffset() {
    return CAMERA_SHOULDER_OFFSET * Math.min(1, this.camera.aspect)
  }

  setCameraView(view: CameraView) {
    if (view !== this.cameraView) this.clearMovement()
    this.pendingLook.set(0, 0)
    this.cameraView = view
    this.cameraZoom = 1
    // Distant map surfaces need more depth precision than the close character view.
    this.camera.near = view === 'city' ? 3 : 0.1
    // Flush any remaining orbit damping before changing views.
    this.controls.enableDamping = false
    this.controls.update()
    const shadowExtent = view === 'city' ? CITY_WORLD_HALF * 1.15 : 24
    const shadow = this.keyLight.shadow
    shadow.camera.left = shadow.camera.bottom = -shadowExtent
    shadow.camera.right = shadow.camera.top = shadowExtent
    shadow.normalBias = view === 'city' ? 0.16 : 0.035
    shadow.camera.far = view === 'city' ? CITY_WORLD_HALF * 2.4 : 220
    shadow.camera.updateProjectionMatrix()
    if (view === 'city') {
      this.keyLight.position.copy(this.sunOffset)
      this.keyLight.target.position.set(0, 0, 0)
    }
    this.invalidate()
    this.controls.enableDamping = view === 'city'
    this.controls.rotateSpeed = CAMERA_ROTATE_SPEED
    this.controls.mouseButtons.LEFT = view === 'city' ? THREE.MOUSE.ROTATE : null
    this.controls.mouseButtons.RIGHT = null
    if (view === 'city') {
      this.unlockPointer()
      const distance =
        (CITY_WORLD_HALF * 1.16) /
        Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) /
        Math.min(1, this.camera.aspect)
      this.camera.far = distance + CITY_WORLD_HALF * 3
      this.fog.near = distance + CITY_WORLD_HALF * 0.5
      this.fog.far = this.camera.far
      this.controls.target.set(0, 0, 0)
      this.camera.position.set(0, distance * 0.94, distance * 0.342)
      this.controls.minDistance = 30
      this.controls.maxDistance = distance + CITY_WORLD_HALF * 0.4
    } else {
      this.camera.far = 1600
      this.fog.near = 450
      this.fog.far = 1100
      this.ragdoll?.controlFocus(this.focus)
      this.controls.target.copy(this.focus)
      const grounded = this.settings.standing && this.ragdoll?.flightState === 'grounded'
      if (grounded) this.cameraZoom = CAMERA_GROUNDED_ZOOM
      this.lookOffset
        .set(0, grounded ? 2.2 : 2.8, -9.5)
        .divideScalar(CAMERA_DEFAULT_ZOOM * this.cameraZoom)
        .applyAxisAngle(THREE.Object3D.DEFAULT_UP, this.ragdoll?.viewHeading ?? 0)
      this.camera.position.copy(this.focus).add(this.lookOffset)
      this.cameraRight.crossVectors(THREE.Object3D.DEFAULT_UP, this.lookOffset).normalize()
      this.camera.position.addScaledVector(this.cameraRight, this.shoulderOffset())
      this.controls.target.addScaledVector(this.cameraRight, this.shoulderOffset())
      this.controls.minDistance = 3.7
      this.controls.maxDistance = 80
    }
    this.camera.updateProjectionMatrix()
    this.camera.lookAt(this.controls.target)
    this.controls.update()
    this.keepCameraAboveGround()
  }

  private keepCameraAboveGround() {
    if (this.cameraView !== 'player') return
    const minimumHeight = this.city.groundHeightAt(this.camera.position) + CAMERA_GROUND_CLEARANCE
    const lift = minimumHeight - this.camera.position.y
    if (lift <= 0) return
    // Lift the entire orbit so aiming upward keeps its direction and zoom.
    this.camera.position.y += lift
    this.controls.target.y += lift
    this.invalidate()
  }

  setNight(night: boolean) {
    this.city.setNight(night)
    this.ambient.color.set(night ? '#8cadd6' : DAY_AMBIENT)
    this.ambient.intensity = night ? 0.85 : 1.6
    this.keyLight.color.set(night ? '#9cb7df' : DAY_SUN)
    this.keyLight.intensity = night ? 0.8 : 3
    const sky = night ? '#142b40' : DAY_SKY
    this.sky.set(sky)
    this.fog.color.set(sky)
    this.invalidate()
  }

  setTouchDirection(direction: MovementDirection, pressed: boolean) {
    if (
      pressed &&
      this.settings.playing &&
      this.settings.standing &&
      !this.ragdoll?.isReleased &&
      !this.ragdoll?.isRecovering
    ) {
      this.touchDirections.add(direction)
    } else this.touchDirections.delete(direction)
  }

  setTouchFlight(pressed: boolean) {
    this.touchFlight =
      pressed &&
      this.settings.playing &&
      this.settings.standing &&
      !this.ragdoll?.isReleased &&
      !this.ragdoll?.isRecovering
  }

  setTouchRunning(pressed: boolean) {
    this.touchRunning = pressed && this.settings.playing && !this.ragdoll?.isReleased && !this.ragdoll?.isRecovering
  }

  setTouchDescending(pressed: boolean) {
    this.touchDescending = pressed && this.settings.playing && !this.ragdoll?.isReleased && !this.ragdoll?.isRecovering
  }

  setTouchLaser(pressed: boolean) {
    this.touchLaser = pressed && this.settings.playing && !this.ragdoll?.isReleased && !this.ragdoll?.isRecovering
  }

  private get isFiringLaser() {
    return (
      this.settings.playing &&
      this.settings.standing &&
      !this.laserCharge.isCooling &&
      !this.ragdoll?.isReleased &&
      !this.ragdoll?.isRecovering &&
      (this.keys.has('KeyF') || this.touchLaser || this.mouseLaser || this.pendingMouseShot)
    )
  }

  setTouchBlow(pressed: boolean) {
    this.touchBlow =
      pressed &&
      this.settings.playing &&
      this.settings.standing &&
      !this.ragdoll?.isReleased &&
      !this.ragdoll?.isRecovering
  }

  toggleRelease() {
    if (!this.settings.playing || !this.settings.standing || this.ragdoll?.isRecovering) return
    this.clearMovement()
    if (this.ragdoll?.isReleased) {
      this.impactDestruction = true
      this.impactDestructionUntil = null
      this.impactDestructionRecovery = true
      this.ragdoll.regainControl(true, this.oceanSurface(this.ragdoll.parts.get('pelvis')!.body.translation()))
    } else if (this.ragdoll) {
      this.impactDestruction = false
      this.impactDestructionUntil = null
      this.impactDestructionRecovery = false
      this.ragdoll.release()
    }
  }

  private recordDestructiveContact = (
    collider: RAPIER.Collider,
    point: THREE.Vector3Like,
    normal: THREE.Vector3Like,
    speed: number,
  ) => {
    const owner = this.city.destruction.ownerOf(collider)
    if (!owner || !this.settings.standing) return
    const floor = this.ragdoll?.protectedFloor
    // Reject floor seams before a stronger boot hit can replace a wall hit.
    if (floor !== undefined && point.y <= floor + 0.001) return
    if (owner.kind === 'building') {
      if (this.ragdoll?.isBreakingFlight) return
      const clearing = this.impactDestruction && !this.ragdoll?.isReleased
      if (!clearing && speed < HARD_IMPACT) return
    } else if (owner.damaged || !breaksOnContact(owner, speed)) return
    this.reactToImpact(speed, point)
    // Keep the strongest limb on each contact patch. Never edit the Rapier
    // world from inside a query or contact callback.
    const existing = this.destructionContacts.find(
      contact =>
        this.city.destruction.ownerOf(contact.collider) === owner &&
        (speed >= HARD_IMPACT || contact.point.distanceToSquared(point) < 0.25),
    )
    if (existing) {
      if (speed > existing.speed) {
        existing.point.copy(point)
        existing.normal.copy(normal)
        existing.collider = collider
        existing.speed = speed
      }
      return
    }
    this.destructionContacts.push({
      collider,
      point: new THREE.Vector3().copy(point),
      normal: new THREE.Vector3().copy(normal),
      speed,
    })
  }

  private canBreakPropWithoutFalling = (collider: RAPIER.Collider, speed: number) => {
    const owner = this.city.destruction.ownerOf(collider)
    return !!owner && breaksOnContact(owner, speed)
  }

  private isDestructibleCollider = (collider: RAPIER.Collider) => {
    const owner = this.city.destruction.ownerOf(collider)
    return !!owner && (owner.kind === 'building' ? this.impactDestruction : !owner.damaged)
  }
  private flightBuilding = (collider: RAPIER.Collider) => {
    const owner = this.city.destruction.ownerOf(collider)
    return owner?.kind === 'building' ? owner : undefined
  }

  private recordFlightContact = (
    collider: RAPIER.Collider,
    from: THREE.Vector3Like,
    to: THREE.Vector3Like,
    normal: THREE.Vector3Like,
    speed: number,
  ) => {
    this.flightContacts.push({
      collider,
      from: new THREE.Vector3().copy(from),
      to: new THREE.Vector3().copy(to),
      normal: new THREE.Vector3().copy(normal),
    })
    this.reactToImpact(speed, from)
  }

  focusGame() {
    this.renderer.domElement.focus({ preventScroll: true })
  }

  private clearMovement = () => {
    this.audio.stop()
    this.pendingLook.set(0, 0)
    this.keys.clear()
    this.touchDirections.clear()
    this.touchFlight = false
    this.touchRunning = false
    this.touchDescending = false
    this.mouseLaser = false
    this.pendingMouseShot = false
    this.touchLaser = false
    this.touchBlow = false
    this.ragdoll?.setBlowing(false)
    this.heatVision?.stop()
  }

  private onBlur = () => {
    this.clearMovement()
    this.unlockPointer()
  }

  private onVisibilityChange = () => {
    if (document.hidden) {
      this.onBlur()
      cancelAnimationFrame(this.raf)
      this.raf = 0
    } else if (!this.disposed && !this.raf) {
      this.previousTime = 0
      this.invalidate()
    }
  }

  private onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented) return
    const target = event.target
    if (target instanceof HTMLElement && target.closest('input, textarea, select, button, a, [contenteditable="true"]'))
      return
    if (!this.settings.playing || !this.settings.standing) return
    if (event.code === 'Space' && event.repeat) {
      event.preventDefault()
      return
    }
    if (event.code === 'KeyX' || (event.code === 'Space' && this.ragdoll?.isReleased)) {
      event.preventDefault()
      if (event.repeat) return
      this.toggleRelease()
      return
    }
    if (this.ragdoll?.isReleased || this.ragdoll?.isRecovering) return
    if (
      MOVEMENT_KEYS.has(event.code) ||
      event.code === 'Space' ||
      event.code === 'KeyC' ||
      event.code === 'KeyF' ||
      event.code === 'KeyG' ||
      event.code === 'ShiftLeft' ||
      event.code === 'ShiftRight'
    ) {
      this.keys.add(event.code)
      event.preventDefault()
    }
  }

  private onKeyUp = (event: KeyboardEvent) => {
    if (this.keys.delete(event.code)) event.preventDefault()
  }

  private updateMovement() {
    const forward =
      Number(this.keys.has('KeyW') || this.keys.has('ArrowUp') || this.touchDirections.has('forward')) -
      Number(this.keys.has('KeyS') || this.keys.has('ArrowDown') || this.touchDirections.has('backward'))
    const right =
      Number(this.keys.has('KeyD') || this.keys.has('ArrowRight') || this.touchDirections.has('right')) -
      Number(this.keys.has('KeyA') || this.keys.has('ArrowLeft') || this.touchDirections.has('left'))
    this.camera.getWorldDirection(this.movementForward)
    this.ragdoll!.setFlightAim(
      this.movementForward,
      forward,
      this.isFiringLaser || this.keys.has('KeyG') || this.touchBlow,
    )
    this.ragdoll!.setBlowing(this.keys.has('KeyG') || this.touchBlow)
    const ascent = this.keys.has('Space') || this.touchFlight
    const airborne = this.ragdoll!.isAirborne || ascent
    if (!airborne) this.movementForward.y = 0
    this.movementForward.normalize()
    this.movementRight.crossVectors(this.movementForward, THREE.Object3D.DEFAULT_UP).normalize()
    this.movement
      .copy(this.movementForward)
      .multiplyScalar(forward)
      .addScaledVector(this.movementRight, right)
      .clampLength(0, 1)
    if (!this.settings.standing) this.movement.set(0, 0, 0)
    this.ragdoll!.controlFocus(this.focus)
    this.ragdoll!.setFlight(
      ascent,
      0,
      right,
      this.city.groundHeightAt(this.focus),
      this.keys.has('KeyC') || this.touchDescending,
    )
    this.ragdoll!.setMovement(
      this.movement.x,
      this.movement.z,
      this.settings.gait === 'run' || this.touchRunning || this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'),
      this.settings.sitting && !this.ragdoll!.isSwimming,
      this.movement.y,
    )
  }

  lockPointer = () => {
    const canvas = this.renderer.domElement
    if (this.cameraView !== 'player' || !this.settings.playing || document.pointerLockElement === canvas) return
    this.focusGame()
    // Pointer lock requires a user gesture; rejected requests can be retried by clicking the scene.
    try {
      canvas.requestPointerLock()?.catch(() => {})
    } catch {
      /* Unsupported or denied by the browser. */
    }
  }

  private unlockPointer() {
    if (document.pointerLockElement === this.renderer.domElement) document.exitPointerLock()
  }

  private onPointerLockChange = () => {
    const wasLocked = this.pointerLocked
    this.pointerLocked = document.pointerLockElement === this.renderer.domElement
    this.renderer.domElement.classList.toggle('pointer-locked', this.pointerLocked)
    if (this.pointerLocked && (!this.settings.playing || this.cameraView !== 'player')) {
      this.unlockPointer()
      return
    }
    if (wasLocked && !this.pointerLocked) {
      this.clearMovement()
      if (this.settings.playing && this.cameraView === 'player') this.onPointerUnlock()
    }
  }

  private onPointerDown = (event: PointerEvent) => {
    // OrbitControls uses pointer capture, which conflicts with pointer lock.
    // Keep its drag gestures for touch and the city view.
    if (event.pointerType === 'mouse' && this.cameraView === 'player') event.stopImmediatePropagation()
    if (!event.isPrimary || event.button !== 0) return
    this.focusGame()
    if (event.pointerType !== 'mouse' || this.cameraView !== 'player') return
    this.lockPointer()
    if (!this.settings.playing) return
    if (this.skipFirstMouseShot) {
      this.skipFirstMouseShot = false
      return
    }
    if (!this.settings.standing || this.ragdoll?.isReleased || this.ragdoll?.isRecovering) return
    this.mouseLaser = true
    // A quick click can start and end between rendered frames.
    this.pendingMouseShot = !this.laserCharge.isCooling
  }

  private onMouseUp = (event: MouseEvent) => {
    if (event.button === 0) this.mouseLaser = false
  }

  private onMouseMove = (event: MouseEvent) => {
    if (
      document.pointerLockElement !== this.renderer.domElement ||
      !this.settings.playing ||
      this.cameraView !== 'player'
    )
      return
    const sensitivity = (Math.PI * 2 * CAMERA_ROTATE_SPEED) / Math.max(this.renderer.domElement.clientHeight, 1)
    this.pendingLook.x -= event.movementX * sensitivity
    this.pendingLook.y -= event.movementY * sensitivity
  }

  private smoothLook(dt: number) {
    if (!this.pendingLook.lengthSq() || dt <= 0) return
    this.lookOffset.copy(this.camera.position).sub(this.controls.target)
    this.lookAngles.setFromVector3(this.lookOffset)
    // Discard overshoot at the poles so reversing direction responds immediately.
    this.pendingLook.y = THREE.MathUtils.clamp(
      this.pendingLook.y,
      this.controls.minPolarAngle - this.lookAngles.phi,
      this.controls.maxPolarAngle - this.lookAngles.phi,
    )
    const angle = this.pendingLook.length()
    if (!angle) return
    const fraction = angle < 1e-5 ? 1 : Math.min(1 - Math.exp(-36 * dt), (12 * dt) / angle)
    this.lookAngles.theta += this.pendingLook.x * fraction
    this.lookAngles.phi += this.pendingLook.y * fraction
    this.pendingLook.multiplyScalar(1 - fraction)
    this.lookOffset.setFromSpherical(this.lookAngles)
    this.camera.position.copy(this.controls.target).add(this.lookOffset)
    this.controls.update()
    this.keepCameraAboveGround()
  }

  dispose() {
    this.disposed = true
    cancelAnimationFrame(this.raf)
    this.sizeObserver.disconnect()
    this.unlockPointer()
    this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDown, true)
    document.removeEventListener('mousemove', this.onMouseMove)
    window.removeEventListener('mouseup', this.onMouseUp, true)
    document.removeEventListener('pointerlockchange', this.onPointerLockChange)
    window.removeEventListener('blur', this.onBlur)
    window.removeEventListener('keydown', this.onKeyDown)
    window.removeEventListener('keyup', this.onKeyUp)
    document.removeEventListener('visibilitychange', this.onVisibilityChange)
    this.clearMovement()
    this.controls.removeEventListener('change', this.invalidate)
    this.controls.dispose()
    this.heatVision.dispose()
    this.blowEffect.dispose()
    this.impactDust.dispose()
    this.impactFlash.dispose()
    this.windEffect.dispose()
    this.audio.dispose()
    this.ragdoll?.dispose()
    if (this.world) this.scraps.clear(this.world)
    this.world?.free()
    this.world = null
    this.cloth = null
    this.capeMotion = null
    this.ragdoll = null
    this.capeSurface?.dispose()
    this.capeSurface = null
    this.city.dispose()
    const geometries = new Set<THREE.BufferGeometry>()
    const materials = new Set<THREE.Material>()
    this.scene.traverse(object => {
      if (object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Points) {
        geometries.add(object.geometry)
        for (const material of Array.isArray(object.material) ? object.material : [object.material])
          materials.add(material)
      }
      if (object instanceof THREE.InstancedMesh) object.dispose()
      if (object instanceof THREE.DirectionalLight) object.shadow.dispose()
    })
    geometries.forEach(geometry => geometry.dispose())
    materials.forEach(material => material.dispose())
    this.scene.clear()
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}
