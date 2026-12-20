import { fountainShader } from './Fountain'
import { BLOW_RANGE, type BreathField } from '../effects/BlowEffect'
import * as THREE from 'three'
import { GROUND_HEIGHT } from '../world/cityLayout'
import type { WaterBodyPart } from '../hero/Ragdoll'
import { makeOceanMaterial, WATER_WIND_GAIN } from './OceanSurface'
import { waterWeatherShader, waterWeatherUniforms } from './WaterWeather'

type Solver = {
  readonly ticks: number
  shift?(dx: number, dz: number): void
  advance(
    dt: number,
    capsules: Float32Array,
    count: number,
    elapsed: number,
    hz: number,
    renderDelta: number,
    sprayHz: number,
    wind: Float32Array | undefined,
    stride: number,
  ): boolean
  reset(): void
  dispose(): void
}
type PondLayout = {
  depth: number
  lo: [number, number, number]
  hi: [number, number, number]
  bank: [number, number]
  field: { size: [number, number, number]; origin: [number, number, number]; spacing: number }
}
type ComputeModule = {
  MAX_WATER_BODIES: number
  WATER_CONTACT_STRIDE: number
  POND_SPEED: number
  POND_SURFACE_HZ: number
  densityRange: number
  pondLayout(
    halfX: number,
    halfZ: number,
    depth?: number,
    tuning?: undefined,
    wave?: undefined,
    windGain?: number,
  ): PondLayout
  seedPond(layout: PondLayout, inside: (x: number, z: number) => boolean): Float32Array
  createPond(
    seed: Float32Array,
    bank: Float32Array,
    onDensity: (data: Uint8Array, points: Float32Array) => void,
    onLost: (error: unknown) => void,
    showParticles: boolean,
    layout: PondLayout,
    speed: number,
    ocean: boolean,
    surfacePressure: boolean,
  ): Promise<Solver | null>
}

const VERTEX = /* glsl */ `
out vec3 pondPoint;
void main() {
  pondPoint = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
}
`

const FRAGMENT = /* glsl */ `
precision highp sampler3D;
uniform sampler3D density;
uniform sampler2D shoreline;
uniform vec3 densityOrigin, densityDimensions, boxMin, boxMax;
uniform float voxel, densityRange, night;
uniform mat4 worldToPond, clipFromPond, pondWorld;
in vec3 pondPoint;
out vec4 outColor;
#define gl_FragColor outColor
const float iso = 1.70;
${waterWeatherShader}
${fountainShader}

float bank(vec3 p) {
  vec2 dims = vec2(textureSize(shoreline,0));
  vec2 uv=(clamp((p.xz-boxMin.xz)/(boxMax.xz-boxMin.xz),0.,1.)*(dims-1.)+.5)/dims;
  return (texture(shoreline,uv).r-.5)*.9;
}

float liquid(vec3 p) {
  vec3 uv = ((p-densityOrigin)/voxel+.5)/densityDimensions;
  return texture(density,uv).r*densityRange;
}

float sampleField(vec3 p) {
  float d = bank(p);
  if(d<0.) return 0.;
  return liquid(p)*smoothstep(0.,.23,d);
}

void main() {
  vec3 eye=(worldToPond*vec4(cameraPosition,1.)).xyz;
  vec3 ray=normalize(pondPoint-eye);
  vec3 inv=1./mix(vec3(.00001),ray,greaterThan(abs(ray),vec3(.00001)));
  vec3 a=(boxMin-eye)*inv, b=(boxMax-eye)*inv;
  vec3 lo=min(a,b), hi=max(a,b);
  float entry=max(0.,max(lo.x,max(lo.y,lo.z)));
  float exit=min(hi.x,min(hi.y,hi.z));
  if(exit<=entry) discard;

  // Trace the same volume as the lab, but from the game camera with real scene depth.
  float stride=max(.17,(exit-entry)/92.), t=entry, crossing=-1., path=0.;
  float before=sampleField(eye+t*ray);
  if(before>=iso) crossing=t;
  for(int i=0;i<94;i++){
    float dt=min(stride,exit-t);
    if(dt<.0001 || path>1.3) break;
    float next=sampleField(eye+(t+dt)*ray);
    float fraction=clamp((iso-min(before,next))/max(abs(before-next),.00001),0.,1.);
    if(crossing<0. && next>=iso) {
      float a0=t, a1=t+dt;
      for(int refine=0;refine<4;refine++){
        float middle=(a0+a1)*.5;
        if(sampleField(eye+middle*ray)>=iso) a1=middle;
        else a0=middle;
      }
      crossing=(a0+a1)*.5;
    }
    if(min(before,next)>=iso) path+=dt;
    else if(max(before,next)>=iso) path+=dt*(1.-fraction);
    t+=dt; before=next;
  }
  if(crossing<0. || path<.013) discard;
  vec3 p=eye+crossing*ray;
  vec3 dx=vec3(voxel*.60,0,0), dy=vec3(0,voxel*.60,0), dz=vec3(0,0,voxel*.60);
  vec3 g=vec3(sampleField(p-dx)-sampleField(p+dx),
    liquid(p-dy)-liquid(p+dy),sampleField(p-dz)-sampleField(p+dz));
  vec3 n=normalize(g+vec3(0,.001,0));
  float impactSlope=length(n.xz);
  // Keep the shoreline pinned; waves change only the drawn surface.
  float windMask=smoothstep(.06,.39,bank(p))*smoothstep(.25,.75,n.y);
  vec3 wind=ambientWater((pondWorld*vec4(p,1.)).xz)*windMask;
  n=normalize(n-vec3(wind.y,0.,wind.z));
  vec3 foam=vec3(0.);
  #ifdef FOUNTAIN
    foam=cascade((pondWorld*vec4(p,1.)).xz,n);
  #endif
  vec3 v=-ray;
  float facing=clamp(dot(v,n),0.,1.);
  float fresnel=.035+.61*pow(1.-facing,5.);
  vec3 reflection=reflect(-v,n);
  vec3 sky=mix(vec3(.026,.085,.12),vec3(.28,.49,.66),smoothstep(-.08,.65,reflection.y));
  float sun=pow(max(0.,dot(reflection,normalize(vec3(-.40,.76,.42)))),34.);
  float sheen=smoothstep(.37,.82,reflection.y)*(0.55+0.45*reflection.z);
  float optical=1.-exp(-path*2.9);
  vec3 body=mix(vec3(.031,.225,.208),vec3(.009,.098,.14),optical);
  float crest=smoothstep(.48,.85,p.y)*smoothstep(.12,.50,impactSlope);
  float churn=smoothstep(.73,1.15,p.y)*smoothstep(.30,.73,impactSlope);
  vec3 color=(foam+mix(body,sky,fresnel)+sun*vec3(.24,.30,.32)+crest*vec3(.065,.15,.16)+churn*vec3(.085,.115,.13)+sheen*vec3(.023,.042,.048))*mix(1.,.27,night);
  vec4 clip=clipFromPond*vec4(p+vec3(0.,wind.x,0.),1.);
  gl_FragDepth=clip.z/clip.w*.5+.5;
  float alpha=(.43+.46*max(optical,fresnel))*smoothstep(.013,.082,path);
  gl_FragColor=vec4(color,alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`

const DOT_VERTEX = /* glsl */ `
uniform float viewHeight, dotSize;
attribute vec2 drop;
varying float opacity;
void main() {
  vec4 eye=modelViewMatrix*vec4(position,1.);
  gl_Position=projectionMatrix*eye;
  gl_PointSize=clamp(dotSize*drop.x*viewHeight/max(0.1,-eye.z),1.0,15.);
  opacity=drop.y;
}
`
const DOT_FRAGMENT = /* glsl */ `
uniform vec3 waterColor;
varying float opacity;
void main() {
  vec2 p=gl_PointCoord*2.-1.;
  float r=dot(p,p);
  if(r>=1.)discard;
  vec3 n=vec3(p,sqrt(max(0.,1.-r)));
  float light=max(0.,dot(n,normalize(vec3(-.4,.55,.75))));
  gl_FragColor=vec4(waterColor*(.44+light*.8),opacity*(1.-smoothstep(.53,1.,r)));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`
// Visual point diameters only. Keep the MLS-MPM particle mass and reconstruction kernel unchanged.
const PARTICLE_VIEW_DIAMETER = 0.07
const SPRAY_VIEW_DIAMETER = 0.105
const SPLASH_CAPACITY = 640
const ENTRY_CAPACITY = 256
const STRIDE = 10

type ContactTrack = {
  a: THREE.Vector3
  b: THREE.Vector3
  lastA: THREE.Vector3
  lastB: THREE.Vector3
  pose: THREE.Quaternion
  lastPose: THREE.Quaternion
  support: number
  lastSupport: number
  synced: boolean
  cooldown: number
}
const ENTRY_AXES = [-1, 0, 1] as const

/** Signed distance and inward direction for both the MLS-MPM bank and the visible water. */
export function shorelineAt(x: number, z: number, outline: THREE.Vector2[]) {
  let inside = false,
    best = Infinity,
    qx = x,
    qz = z
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const a = outline[j],
      b = outline[i]
    const dx = b.x - a.x,
      dz = b.y - a.y,
      len = dx * dx + dz * dz
    if (len < 1e-12) continue
    if (a.y > z !== b.y > z && x < a.x + ((z - a.y) * dx) / dz) inside = !inside
    const t = THREE.MathUtils.clamp(((x - a.x) * dx + (z - a.y) * dz) / len, 0, 1)
    const px = a.x + t * dx,
      pz = a.y + t * dz
    const d = (x - px) ** 2 + (z - pz) ** 2
    if (d < best) {
      best = d
      qx = px
      qz = pz
    }
  }
  const dist = Math.sqrt(best) * (inside ? 1 : -1)
  return [dist, (x - qx) / (dist || 1), (z - qz) / (dist || 1)]
}

export class ParkPond {
  readonly center = new THREE.Vector3()
  private readonly half = new THREE.Vector2()
  private readonly localOutline: THREE.Vector2[]
  private readonly axis = new THREE.Vector3()
  private readonly rotation = new THREE.Quaternion()
  private readonly tracks = new Map<WaterBodyPart, ContactTrack>()
  private readonly bufferSize = new THREE.Vector2()
  private capsuleData = new Float32Array(0)
  private contactStride = 32
  private sampleDelta = 0
  private readonly options = new URLSearchParams(window.location.search)
  private readonly inspectParticles = this.options.get('pondParticles') === '1'
  private readonly spray = new Float32Array((SPLASH_CAPACITY + ENTRY_CAPACITY) * STRIDE)
  private sprayCursor = 0
  private entryCursor = 0
  // Keep the strongest surface crossing for audio, even without GPU spray.
  readonly splash = { point: new THREE.Vector3(), speed: 0, part: '' }
  private readonly previousA = new THREE.Vector3()
  private readonly previousB = new THREE.Vector3()
  private readonly previousPose = new THREE.Quaternion()
  private readonly normal = new THREE.Vector3()
  private readonly corner = new THREE.Vector3()
  private readonly entryFrom = new THREE.Vector3()
  private readonly entryTo = new THREE.Vector3()
  private readonly basePosition = new THREE.Vector3()
  private readonly entry = new THREE.Vector3()
  private readonly previousCenter = new THREE.Vector3()
  private field?: PondLayout['field']
  private readonly oceanSampleOffset = new THREE.Vector2()
  private isoByte = 0
  private spawnVersion = 0
  private pondDepth = 0
  private seedCount = 0
  private waterSpeed = 2
  private surfaceHz = 120
  private lastDraw = 0
  private points?: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>
  private pointCount = 0
  private bodyCount = 0
  private wasSwimming = false
  private wind = new Float32Array(8)
  private readonly transform = new THREE.Matrix4()
  private readonly inverse = new THREE.Matrix4()
  private solver?: Solver
  private surface?: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
  private texture?: THREE.Data3DTexture
  private oceanHeights?: THREE.DataTexture
  private bankTexture?: THREE.DataTexture
  private readonly bed: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>
  private active = false
  private hasSample = false
  private loading = false
  private failed = false
  private disposed = false
  private night = 0
  private reduced = false
  private voxelCount = 0

  constructor(
    private parent: THREE.Group,
    outline: THREE.Vector2[],
    pondY: number,
    private fallback: THREE.Mesh,
    private invalidate: () => void,
    private kind: 'park' | 'ocean' | 'pool' | 'fountain' = 'park',
    private openWater?: (x: number, z: number, margin?: number) => boolean,
    private fillDepth?: number,
  ) {
    const box = new THREE.Box2().setFromPoints(outline)
    const size = box.getSize(new THREE.Vector2())
    const mid = box.getCenter(new THREE.Vector2())
    this.center.set(mid.x, kind === 'park' ? GROUND_HEIGHT - 0.2 : pondY, mid.y)
    this.half.copy(size).multiplyScalar(0.5).addScalar(0.2)
    this.transform.makeTranslation(this.center.x, this.center.y, this.center.z)
    this.inverse.copy(this.transform).invert()
    this.localOutline = outline.map(p => new THREE.Vector2(p.x - mid.x, p.y - mid.y))
    const lake = new THREE.Shape(outline.map(p => new THREE.Vector2(p.x, -p.y)))
    this.bed = new THREE.Mesh(
      new THREE.ShapeGeometry(lake, 12),
      new THREE.MeshBasicMaterial({ color: this.inspectParticles ? 0x1b4c45 : 0x10536a }),
    )
    this.bed.rotation.x = -Math.PI / 2
    this.bed.position.y = Math.max(GROUND_HEIGHT + 0.16, pondY - 0.006)
    this.bed.name = 'Park pond bed'
    this.bed.userData.worldSpaceEffect = true
    this.bed.visible = false
    if (kind === 'park') parent.add(this.bed)
  }

  // Reuse the ocean grid and compiled kernels across the entire map.
  recenter(x: number, z: number) {
    const dx = x - this.center.x,
      dz = z - this.center.z
    this.center.x = x
    this.center.z = z
    this.transform.setPosition(this.center)
    this.inverse.copy(this.transform).invert()
    for (const object of [this.surface, this.points]) {
      if (!object) continue
      object.matrix.copy(this.transform)
      object.matrixWorldNeedsUpdate = true
    }
    if (!this.solver?.shift || Math.hypot(dx, dz) > this.half.x * 1.5) {
      this.reset()
      return
    }
    this.solver.shift(dx, dz)
    for (const { a, b, lastA, lastB } of this.tracks.values()) {
      a.x -= dx
      a.z -= dz
      b.x -= dx
      b.z -= dz
      lastA.x -= dx
      lastA.z -= dz
      lastB.x -= dx
      lastB.z -= dz
    }
    for (let i = 0; i < this.spray.length; i += STRIDE) {
      this.spray[i] -= dx
      this.spray[i + 2] -= dz
    }
    // An old surface snapshot's overlapping region remains usable in world
    // coordinates until the asynchronous readback publishes the shifted field.
    if (this.inspectParticles) this.hasSample = false
    else {
      this.oceanSampleOffset.x += dx
      this.oceanSampleOffset.y += dz
    }
    this.syncVisibility()
  }

  near(point: THREE.Vector3Like) {
    return (
      Math.abs(point.x - this.center.x) <= this.half.x + 3 &&
      Math.abs(point.z - this.center.z) <= this.half.y + 3 &&
      Math.abs(point.y - this.center.y) < 6
    )
  }

  get nominalSurface() {
    return this.state === 'volumetric' ? this.center.y + (this.fillDepth ?? this.pondDepth) : this.fallback.position.y
  }

  contactHeight(point: THREE.Vector3Like) {
    const x = point.x - this.center.x,
      z = point.z - this.center.z
    if (point.y < this.center.y - 0.2 || !this.overWater(x, z)) return undefined
    return this.state === 'volumetric' ? this.center.y + this.surfaceY(x, z) : this.fallback.position.y
  }

  // Use the nominal fill for sound so small wave crests cannot retrigger an entry.
  contains(point: THREE.Vector3Like) {
    const x = point.x - this.center.x,
      z = point.z - this.center.z,
      y = point.y - this.center.y
    if (
      y < -0.15 ||
      y > (this.fillDepth ?? (this.kind === 'fountain' ? 0.56 : 1.12)) ||
      Math.abs(x) > this.half.x ||
      Math.abs(z) > this.half.y
    )
      return false
    return this.overWater(x, z)
  }

  get depth() {
    return this.pondDepth
  }

  get state() {
    return this.failed ? 'fallback' : this.active && this.hasSample ? 'volumetric' : this.loading ? 'loading' : 'idle'
  }

  update(
    delta: number,
    camera: THREE.Vector3,
    parts: ReadonlyMap<string, WaterBodyPart> | undefined,
    reduced: boolean,
    jets?: THREE.Vector4[],
    breath?: BreathField,
    swimming = false,
  ) {
    this.splash.speed = 0
    if (this.disposed) return
    const pelvis = parts?.get('pelvis')?.body.translation()
    const near =
      pelvis &&
      Math.hypot(pelvis.x - this.center.x, pelvis.z - this.center.z) < 48 &&
      pelvis.y < this.center.y + 25 &&
      camera.distanceToSquared(this.center) < 100 ** 2
    this.active = Boolean(near)
    this.reduced = reduced
    this.syncVisibility()
    if (!near || !parts) {
      this.tracks.clear()
      this.sampleDelta = 0
      this.lastDraw = 0
      this.wasSwimming = false
      return
    }
    if (!this.solver && !this.loading && !this.failed) void this.connect()
    this.sampleDelta = Math.min(0.1, this.sampleDelta + delta)
    const firstEntry = this.entryCursor
    this.bodyCount = this.packContacts(parts, delta, swimming && this.wasSwimming)
    this.wasSwimming = swimming
    if (!this.inspectParticles) this.animateSplash(delta * this.waterSpeed, firstEntry)
    if (!this.solver) return
    if (jets) this.packJets(jets)
    const now = performance.now()
    const renderDelta = this.lastDraw ? Math.min(0.067, (now - this.lastDraw) / 1000) : 1 / this.surfaceHz
    this.lastDraw = now
    if (breath?.active) {
      this.wind[0] = breath.origin.x - this.center.x
      this.wind[1] = breath.origin.y - this.center.y
      this.wind[2] = breath.origin.z - this.center.z
      this.wind[3] = BLOW_RANGE
      breath.direction.toArray(this.wind, 4)
      this.wind[7] = this.pondDepth
    }
    if (
      this.solver.advance(
        delta,
        this.capsuleData,
        this.bodyCount,
        this.sampleDelta,
        this.surfaceHz,
        renderDelta,
        this.reduced ? 30 : 45,
        breath?.active ? this.wind : undefined,
        this.contactStride,
      )
    ) {
      for (const track of this.tracks.values()) {
        track.lastA.copy(track.a)
        track.lastB.copy(track.b)
        track.lastPose.copy(track.pose)
        track.lastSupport = track.support
        track.synced = true
      }
      this.sampleDelta = 0
    }
  }

  private packContacts(parts: ReadonlyMap<string, WaterBodyPart>, delta: number, swimming: boolean) {
    let count = 0
    const stride = this.contactStride
    for (const [id, part] of parts) {
      if (!part.waterAxis) continue
      let track = this.tracks.get(part)
      const previous = !!track
      if (!track) {
        track = {
          a: new THREE.Vector3(),
          b: new THREE.Vector3(),
          lastA: new THREE.Vector3(),
          lastB: new THREE.Vector3(),
          pose: new THREE.Quaternion(),
          lastPose: new THREE.Quaternion(),
          support: 0,
          lastSupport: 0,
          synced: false,
          cooldown: 0,
        }
        this.tracks.set(part, track)
      }
      this.previousA.copy(track.a)
      this.previousB.copy(track.b)
      this.previousPose.copy(track.pose)
      const core = part.waterBox,
        radius = part.waterRadius
      const center = part.body.translation()
      track.pose.copy(part.body.rotation())
      this.axis.copy(part.waterAxis).applyQuaternion(track.pose)
      track.a.set(center.x, center.y, center.z).sub(this.axis).applyMatrix4(this.inverse)
      track.b.set(center.x, center.y, center.z).add(this.axis).applyMatrix4(this.inverse)
      track.support = radius
      if (core) {
        this.normal.set(0, 1, 0).applyQuaternion(this.rotation.copy(track.pose).invert())
        track.support +=
          Math.abs(this.normal.x) * core.x + Math.abs(this.normal.y) * core.y + Math.abs(this.normal.z) * core.z
      }
      if (previous && delta > 0 && !this.inspectParticles) this.contactSplash(track, part, delta, id)
      const sweep =
        track.synced && track.a.distanceToSquared(track.lastA) + track.b.distanceToSquared(track.lastB) <= 180
      const a0 = sweep ? track.lastA : track.a,
        b0 = sweep ? track.lastB : track.b
      const extent = core ? core.length() + radius : radius
      const pad = extent + 0.52
      if (
        Math.min(track.a.y, track.b.y, a0.y, b0.y) - extent > (this.fillDepth ?? this.pondDepth) + 2.25 ||
        Math.min(track.a.x, track.b.x, a0.x, b0.x) > this.half.x + pad ||
        Math.max(track.a.x, track.b.x, a0.x, b0.x) < -this.half.x - pad ||
        Math.min(track.a.z, track.b.z, a0.z, b0.z) > this.half.y + pad ||
        Math.max(track.a.z, track.b.z, a0.z, b0.z) < -this.half.y - pad
      )
        continue
      if (
        this.openWater &&
        ![track.a, track.b, a0, b0].some(p => this.openWater!(p.x + this.center.x, p.z + this.center.z, -extent))
      )
        continue
      if (count * stride >= this.capsuleData.length) continue
      const offset = count++ * stride
      track.a.toArray(this.capsuleData, offset)
      this.capsuleData[offset + 3] = radius
      track.b.toArray(this.capsuleData, offset + 4)
      a0.toArray(this.capsuleData, offset + 8)
      b0.toArray(this.capsuleData, offset + 12)
      track.pose.toArray(this.capsuleData, offset + 16)
      this.rotation.copy(sweep ? track.lastPose : track.pose)
      if (this.rotation.dot(track.pose) < 0)
        this.rotation.set(-this.rotation.x, -this.rotation.y, -this.rotation.z, -this.rotation.w)
      this.rotation.toArray(this.capsuleData, offset + 20)
      if (core) core.toArray(this.capsuleData, offset + 24)
      this.capsuleData[offset + 27] = core ? extent : 0
      this.capsuleData[offset + 28] = track.support
      this.capsuleData[offset + 29] = sweep ? track.lastSupport : track.support
      // Use real, separately tracked wet limb movement. Ignore flight entry.
      this.capsuleData[offset + 30] =
        swimming && sweep
          ? id.endsWith('Hand')
            ? 1
            : id.endsWith('Foot')
              ? 0.86
              : id.endsWith('Forearm')
                ? 0.55
                : id === 'chest' || id === 'pelvis'
                  ? 0.46
                  : id.endsWith('Shin')
                    ? 0.3
                    : 0
          : 0
    }
    return count
  }

  // Sweep one water parcel per stream through the measured free surface.
  private packJets(jets: THREE.Vector4[]) {
    const stride = this.contactStride
    for (const hit of jets) {
      if (this.bodyCount * stride >= this.capsuleData.length) break
      const at = this.bodyCount++ * stride
      this.capsuleData.fill(0, at, at + stride)
      for (const offset of [0, 4, 8, 12]) {
        this.capsuleData[at + offset] = hit.x - this.center.x
        this.capsuleData[at + offset + 1] = hit.y - this.center.y - 0.08 + (offset >= 8 ? this.sampleDelta * 6 : 0)
        this.capsuleData[at + offset + 2] = hit.z - this.center.z
      }
      // Pulse the solver's pressure kernel with the same phase as the spray.
      this.capsuleData[at + 30] = 0.32 + 0.22 * Math.cos(hit.w * Math.PI * 2)
      this.capsuleData[at + 3] = 0.14
      this.capsuleData[at + 28] = this.capsuleData[at + 29] = 0.14
    }
  }

  private syncVisibility() {
    const visible = Boolean(this.surface && this.active && this.hasSample && !this.failed && !this.disposed)
    if (this.surface) this.surface.visible = visible && !this.inspectParticles
    if (this.points) this.points.visible = this.active && this.pointCount > 0 && (!this.inspectParticles || visible)
    this.bed.visible = visible
    this.fallback.visible = this.kind === 'ocean' || !visible
    if (this.kind === 'ocean') {
      const uniforms = (this.fallback.material as THREE.ShaderMaterial).uniforms
      if (uniforms?.replaceSeaPatch) {
        uniforms.replaceSeaPatch.value = visible && !this.inspectParticles
        if (uniforms.replaceSeaPatch.value)
          uniforms.waterPatch.value.set(this.center.x, this.center.z, this.half.x, this.half.y)
      }
    }
  }

  setNight(night: boolean) {
    this.night = Number(night)
    this.bed.material.color.setHex(night ? 0x0a202c : this.inspectParticles ? 0x1b4c45 : 0x10536a)
    if (this.surface) this.surface.material.uniforms.night.value = this.night
  }

  reset() {
    this.wasSwimming = false
    this.tracks.clear()
    this.sampleDelta = 0
    this.lastDraw = 0
    this.pointCount = 0
    this.spray.fill(0)
    this.sprayCursor = 0
    this.entryCursor = 0
    this.spawnVersion = 0
    this.hasSample = false
    this.oceanSampleOffset.set(0, 0)
    this.solver?.reset()
    this.syncVisibility()
  }

  private async connect() {
    const api = navigator as Navigator & { gpu?: unknown }
    if (!api.gpu) {
      this.failed = true
      return
    }
    this.loading = true
    try {
      const url = new URL(import.meta.env.BASE_URL + 'water-shared/pond-compute.mjs', window.location.href).href
      const module: ComputeModule = await import(/* @vite-ignore */ url)
      if (this.disposed) return
      const layout = module.pondLayout(
        this.half.x,
        this.half.y,
        this.fillDepth ?? (this.kind === 'fountain' ? 0.56 : undefined),
        undefined,
        undefined,
        WATER_WIND_GAIN,
      )
      this.pondDepth = layout.depth
      this.surfaceHz = module.POND_SURFACE_HZ
      this.waterSpeed = this.options.get('pondSpeed') === '1' ? 1 : module.POND_SPEED
      const [w, h] = layout.bank
      const boundary = new Float32Array(w * h * 4)
      const mask = new Uint8Array(w * h)
      for (let z = 0; z < h; z++)
        for (let x = 0; x < w; x++) {
          const a = shorelineAt(
            -this.half.x + (x / (w - 1)) * this.half.x * 2,
            -this.half.y + (z / (h - 1)) * this.half.y * 2,
            this.localOutline,
          )
          const i = z * w + x
          boundary.set(a, i * 4)
          mask[i] = Math.round(255 * THREE.MathUtils.clamp(a[0] / 0.9 + 0.5, 0, 1))
        }
      const particles = module.seedPond(layout, (x, z) => shorelineAt(x, z, this.localOutline)[0] > 0.19)
      this.seedCount = particles.length / 4
      this.contactStride = module.WATER_CONTACT_STRIDE
      this.capsuleData = new Float32Array(module.MAX_WATER_BODIES * this.contactStride)
      const engine = await module.createPond(
        particles,
        boundary,
        (data, points) => {
          const texture = this.texture,
            payload = texture?.image.data
          if (this.disposed || !texture || !payload) return
          payload.set(data)
          this.updateOceanHeights()
          this.oceanSampleOffset.set(0, 0)
          texture.needsUpdate = true
          if (this.inspectParticles) this.setPoints(points)
          else this.spawnSplash(points)
          this.hasSample = true
          this.syncVisibility()
          if (this.active) this.invalidate()
        },
        () => this.useFallback(),
        this.inspectParticles,
        layout,
        this.waterSpeed,
        this.kind === 'ocean',
        this.kind === 'ocean' || this.kind === 'fountain',
      )
      if (this.disposed) {
        engine?.dispose()
        return
      }
      if (!engine) {
        this.useFallback()
        return
      }
      this.solver = engine
      this.makeSurface(module, layout, mask, w, h)
      if (!this.points) this.makePoints(this.inspectParticles ? this.seedCount : SPLASH_CAPACITY + ENTRY_CAPACITY)
    } catch {
      this.useFallback()
    } finally {
      this.loading = false
    }
  }

  private makeSurface(module: ComputeModule, layout: PondLayout, mask: Uint8Array, w: number, h: number) {
    const [nx, ny, nz] = layout.field.size
    this.field = layout.field
    this.isoByte = (1.7 * 255) / module.densityRange
    this.voxelCount = nx * ny * nz
    const payload = new Uint8Array(this.voxelCount)
    this.texture = new THREE.Data3DTexture(payload, nx, ny, nz)
    this.texture.format = THREE.RedFormat
    this.texture.minFilter = this.texture.magFilter = THREE.LinearFilter
    this.texture.unpackAlignment = 1
    if (this.kind === 'ocean') {
      const heights = new Uint8Array(nx * nz).fill(127)
      this.oceanHeights = new THREE.DataTexture(heights, nx, nz, THREE.RedFormat)
      this.oceanHeights.minFilter = this.oceanHeights.magFilter = THREE.LinearFilter
      this.oceanHeights.needsUpdate = true
      const material = makeOceanMaterial(this.fallback.material as THREE.ShaderMaterial, true, {
        seaHeights: { value: this.oceanHeights },
        heightOrigin: { value: new THREE.Vector2(layout.field.origin[0], layout.field.origin[2]) },
        heightDimensions: { value: new THREE.Vector2(nx, nz) },
        depth: { value: layout.depth },
        sampleOffset: { value: this.oceanSampleOffset },
        voxel: { value: layout.field.spacing },
      })
      const geometry = new THREE.PlaneGeometry(
        this.half.x * 2,
        this.half.y * 2,
        Math.min(96, (nx - 4) * 2),
        Math.min(96, (nz - 4) * 2),
      ).rotateX(-Math.PI / 2)
      this.surface = new THREE.Mesh(geometry, material)
      this.surface.name = 'ocean simulated surface'
      this.surface.matrix.copy(this.transform)
      this.surface.matrixAutoUpdate = false
      // The geometry is at local y=0, but its vertices render at the free surface.
      this.surface.frustumCulled = false
      this.surface.visible = false
      this.parent.add(this.surface)
      return
    }
    this.bankTexture = new THREE.DataTexture(mask, w, h, THREE.RedFormat)
    this.bankTexture.minFilter = this.bankTexture.magFilter = THREE.LinearFilter
    this.bankTexture.needsUpdate = true
    const clip = new THREE.Matrix4()
    const material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      defines: this.kind === 'fountain' ? { FOUNTAIN: 1 } : {},
      side: THREE.BackSide,
      transparent: true,
      depthWrite: true,
      uniforms: {
        ...waterWeatherUniforms((this.fallback.material as THREE.ShaderMaterial).uniforms),
        ...(this.kind === 'fountain' && { hits: (this.fallback.material as THREE.ShaderMaterial).uniforms.hits }),
        density: { value: this.texture },
        shoreline: { value: this.bankTexture },
        densityOrigin: { value: new THREE.Vector3(...layout.field.origin) },
        densityDimensions: { value: new THREE.Vector3(nx, ny, nz) },
        voxel: { value: layout.field.spacing },
        densityRange: { value: module.densityRange },
        night: { value: this.night },
        boxMin: { value: new THREE.Vector3(...layout.lo) },
        boxMax: { value: new THREE.Vector3(...layout.hi) },
        worldToPond: { value: this.inverse },
        clipFromPond: { value: clip },
        pondWorld: { value: this.transform },
      },
    })
    const geometry = new THREE.BoxGeometry(this.half.x * 2, layout.hi[1], this.half.y * 2).translate(
      0,
      layout.hi[1] * 0.5,
      0,
    )
    this.surface = new THREE.Mesh(geometry, material)
    this.surface.name = this.kind === 'park' ? 'Park pond volumetric water' : this.kind + ' volumetric water'
    this.surface.matrix.copy(this.transform)
    this.surface.matrixAutoUpdate = false
    this.surface.visible = false
    this.surface.onBeforeRender = (_renderer, _scene, camera) => {
      clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(this.transform)
    }
    this.parent.add(this.surface)
  }

  private makePoints(capacity: number) {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(THREE.DynamicDrawUsage),
    )
    geometry.setAttribute(
      'drop',
      new THREE.BufferAttribute(new Float32Array(capacity * 2), 2).setUsage(THREE.DynamicDrawUsage),
    )
    geometry.setDrawRange(0, 0)
    const material = new THREE.ShaderMaterial({
      vertexShader: DOT_VERTEX,
      fragmentShader: DOT_FRAGMENT,
      transparent: true,
      depthWrite: false,
      uniforms: {
        viewHeight: { value: 600 },
        dotSize: { value: this.inspectParticles ? PARTICLE_VIEW_DIAMETER : SPRAY_VIEW_DIAMETER },
        waterColor: { value: new THREE.Color(this.inspectParticles ? 0x55d8e9 : 0xa8ebee) },
      },
    })
    this.points = new THREE.Points(geometry, material)
    this.points.name = this.inspectParticles ? 'Pond particle inspection' : 'Pond airborne water particles'
    this.points.matrix.copy(this.transform)
    this.points.matrixAutoUpdate = false
    this.points.frustumCulled = false
    this.points.visible = false
    this.points.renderOrder = 2
    this.points.onBeforeRender = renderer => {
      material.uniforms.viewHeight.value = renderer.getDrawingBufferSize(this.bufferSize).y
    }
    this.parent.add(this.points)
  }

  private setPoints(data: Float32Array) {
    if (!this.points) return
    const geometry = this.points.geometry
    const position = geometry.getAttribute('position'),
      drop = geometry.getAttribute('drop')
    this.pointCount = Math.min(position.count, data.length / 4)
    for (let i = 0; i < this.pointCount; i++) {
      position.setXYZ(i, data[i * 4], data[i * 4 + 1], data[i * 4 + 2])
      drop.setXY(i, 1, 1)
    }
    position.needsUpdate = true
    drop.needsUpdate = true
    geometry.setDrawRange(0, this.pointCount)
  }

  // Project the top iso crossing into a byte per column, in centimetres
  // relative to nominal sea level. No extra GPU readback or solver pass.
  private updateOceanHeights() {
    const heights = this.oceanHeights,
      field = this.field,
      density = this.texture?.image.data
    if (!heights || !field || !density) return
    const [nx, ny, nz] = field.size
    const out = heights.image.data as Uint8Array
    const start = Math.min(ny - 2, Math.floor((this.pondDepth + 1.26 - field.origin[1]) / field.spacing))
    const stop = Math.max(0, Math.floor((this.pondDepth - 1.26 - field.origin[1]) / field.spacing))
    for (let z = 0; z < nz; z++)
      for (let x = 0; x < nx; x++) {
        let encoded = 127
        for (let j = start; j >= stop; j--) {
          const k = x + nx * (j + ny * z),
            a = density[k],
            b = density[k + nx]
          if (a < this.isoByte || b >= this.isoByte) continue
          const y = field.origin[1] + (j + (a - this.isoByte) / (a - b)) * field.spacing
          encoded = Math.round(THREE.MathUtils.clamp(127 + (y - this.pondDepth) * 100, 0, 254))
          break
        }
        out[x + nx * z] = encoded
      }
    heights.needsUpdate = true
  }

  oceanSurfaceHeight(point: THREE.Vector3Like) {
    if (this.kind !== 'ocean' || this.state !== 'volumetric') return undefined
    return this.center.y + this.surfaceY(point.x - this.center.x, point.z - this.center.z)
  }

  // Reuse the exact displayed sea height texture, including its smooth
  // patch edge and the world-space overlap retained during grid scrolling.
  private renderedOceanY(x: number, z: number) {
    const field = this.field,
      image = this.oceanHeights?.image
    if (!field || !image) return undefined
    const [nx, , nz] = field.size
    const data = image.data as Uint8Array
    const sx = x + this.oceanSampleOffset.x,
      sz = z + this.oceanSampleOffset.y
    const gx = THREE.MathUtils.clamp((sx - field.origin[0]) / field.spacing, 0, nx - 1)
    const gz = THREE.MathUtils.clamp((sz - field.origin[2]) / field.spacing, 0, nz - 1)
    const ix = Math.min(nx - 2, Math.floor(gx)),
      iz = Math.min(nz - 2, Math.floor(gz))
    const tx = gx - ix,
      tz = gz - iz,
      off = ix + iz * nx
    const a = THREE.MathUtils.lerp(data[off], data[off + 1], tx)
    const b = THREE.MathUtils.lerp(data[off + nx], data[off + nx + 1], tx)
    const radial = Math.max(
      Math.max(Math.abs(x), Math.abs(sx)) / this.half.x,
      Math.max(Math.abs(z), Math.abs(sz)) / this.half.y,
    )
    return (
      this.pondDepth +
      (THREE.MathUtils.lerp(a, b, tz) - 127) * 0.01 * (1 - THREE.MathUtils.smoothstep(radial, 0.61, 0.96))
    )
  }

  // Sample the latest density column already transferred for rendering.
  // No additional GPU readback is needed for an individual limb.
  private surfaceY(x: number, z: number) {
    const field = this.field,
      data = this.texture?.image.data
    if (!this.hasSample || this.failed || !field || !data)
      return this.fillDepth ?? this.fallback.position.y - this.center.y
    const oceanY = this.renderedOceanY(x, z)
    if (oceanY !== undefined) return oceanY
    const [nx, ny, nz] = field.size
    const gx = (x - field.origin[0]) / field.spacing,
      gz = (z - field.origin[2]) / field.spacing
    const ix = Math.floor(gx),
      iz = Math.floor(gz)
    if (ix < 0 || ix >= nx - 1 || iz < 0 || iz >= nz - 1) return this.pondDepth
    const tx = gx - ix,
      tz = gz - iz
    const row = nx * ny,
      base = ix + row * iz
    const sample = (y: number) => {
      const k = base + y * nx
      const low = data[k] + (data[k + 1] - data[k]) * tx
      const high = data[k + row] + (data[k + row + 1] - data[k + row]) * tx
      return low + (high - low) * tz
    }
    let above = sample(ny - 1)
    for (let j = ny - 2; j >= 0; j--) {
      const here = sample(j)
      if (here >= this.isoByte && above < this.isoByte) {
        const fraction = (here - this.isoByte) / (here - above)
        return field.origin[1] + (j + fraction) * field.spacing
      }
      above = here
    }
    return this.pondDepth
  }

  private overWater(x: number, z: number) {
    return (
      Math.abs(x) <= this.half.x &&
      Math.abs(z) <= this.half.y &&
      (this.openWater?.(x + this.center.x, z + this.center.z) ?? shorelineAt(x, z, this.localOutline)[0] >= 0)
    )
  }

  private contactSplash(track: ContactTrack, part: WaterBodyPart, dt: number, id: string) {
    track.cooldown = Math.max(0, track.cooldown - dt)
    if (track.cooldown > 0) return
    const { a, b, pose } = track,
      { waterBox: core, waterRadius: round } = part
    if (Math.min(a.y, b.y) - track.support > (this.fillDepth ?? this.pondDepth) + 0.65 && this.hasSample) return
    if (a.distanceToSquared(this.previousA) + b.distanceToSquared(this.previousB) > 180) return
    const radius = core ? Math.min(core.x, core.z) + round : round
    let first = Infinity,
      fall = 0,
      dx = 0,
      dz = 0
    const sample = (from: THREE.Vector3, to: THREE.Vector3) => {
      const drop = from.y - to.y
      if (drop < 0.45 * dt) return
      const x = to.x - from.x,
        z = to.z - from.z
      const gap = from.y - round - this.surfaceY(from.x, from.z)
      if (gap < 0 || to.y - round > this.surfaceY(to.x, to.z)) return
      // Find the surface crossing along the actual moving part, not at the
      // center of the whole limb. A bank or the sea shoreline can reject it.
      let lo = 0,
        hi = 1
      for (let i = 0; i < 7; i++) {
        const t = (lo + hi) * 0.5
        if (from.y - round - drop * t > this.surfaceY(from.x + x * t, from.z + z * t)) lo = t
        else hi = t
      }
      if (hi >= first) return
      const px = from.x + x * hi,
        pz = from.z + z * hi
      if (!this.overWater(px, pz)) return
      first = hi
      fall = drop
      dx = x
      dz = z
      this.entry.set(px, this.surfaceY(px, pz), pz)
    }
    if (core) {
      // Sweep rounded corners and face centers. As the limb rotates, the
      // leading toe/heel or the edge of the hand can enter ahead of its body.
      for (const n of [1, 3])
        for (const x of ENTRY_AXES)
          for (const y of ENTRY_AXES)
            for (const z of ENTRY_AXES) {
              const axes = Number(x !== 0) + Number(y !== 0) + Number(z !== 0)
              if (axes !== n) continue
              this.corner.set(x * core.x, y * core.y, z * core.z)
              this.entryFrom.copy(this.corner).applyQuaternion(this.previousPose).add(this.previousA)
              this.entryTo.copy(this.corner).applyQuaternion(pose).add(a)
              sample(this.entryFrom, this.entryTo)
            }
    } else {
      sample(this.previousA, a)
      if (!a.equals(b)) {
        sample(this.previousB, b)
        sample(
          this.previousCenter.copy(this.previousA).lerp(this.previousB, 0.5),
          this.basePosition.copy(a).lerp(b, 0.5),
        )
      }
    }
    if (!Number.isFinite(first)) return
    const { x, y: height, z } = this.entry
    if (fall / dt > this.splash.speed) {
      this.splash.speed = fall / dt
      this.splash.part = id
      this.splash.point.copy(this.entry).applyMatrix4(this.transform)
    }
    track.cooldown = 0.12
    if (!this.points) this.makePoints(SPLASH_CAPACITY + ENTRY_CAPACITY)
    const power = Math.min(1, Math.sqrt(fall / dt / 18))
    const count = Math.round((7 + power * 22 + radius * 30) * (this.reduced ? 0.65 : 1))
    const drift = Math.min(0.32 / dt, 3 / Math.max(0.001, Math.hypot(dx, dz)))
    // Reserve a section of the existing point buffer for the initial crown.
    // Later spray samples from the fluid must not overwrite the first hit.
    for (let i = 0; i < count; i++) {
      const p = (SPLASH_CAPACITY + (this.entryCursor++ % ENTRY_CAPACITY)) * STRIDE
      const angle = ((i + Math.random() * 0.6) * Math.PI * 2) / count
      const vx = Math.cos(angle),
        vz = Math.sin(angle)
      const outward = (0.6 + 2.8 * power) * (0.45 + Math.random() * 0.7)
      this.spray[p] = x + vx * radius * 0.4
      this.spray[p + 1] = height + 0.04
      this.spray[p + 2] = z + vz * radius * 0.4
      this.spray[p + 3] = vx * outward + dx * drift
      this.spray[p + 4] = (0.65 + power * 5.4) * (0.45 + Math.random() * 0.7)
      this.spray[p + 5] = vz * outward + dz * drift
      this.spray[p + 6] = this.spray[p + 8] = 0.34 + power * 0.43 + Math.random() * 0.18
      this.spray[p + 7] = 0.58 + Math.random() * 0.88
      this.spray[p + 9] = height
    }
  }

  private spawnSplash(samples: Float32Array) {
    const count = samples.length / 8
    if (!count) return
    // Spread the render-only droplets across the actual rising source samples.
    // No splash is emitted outside the physical contact region.
    const stride = Math.max(1, Math.ceil(count / 42))
    const turn = this.spawnVersion++
    for (let i = turn % stride; i < count; i += stride) {
      const j = i * 8
      const impact = samples[j + 7]
      // One rising source can break into a few smaller droplets at a hard hit.
      const split = impact > 0.72 ? 5 : impact > 0.36 ? 3 : 2
      for (let child = 0; child < split; child++) {
        const p = (this.sprayCursor++ % SPLASH_CAPACITY) * STRIDE
        const hash = (((i + 1) * 1987 + (turn + 7) * 7919 + (child + 1) * 181) % 101) / 101
        const angle = (hash + turn * 0.381966) * Math.PI * 2
        const naturalSpeed = Math.hypot(samples[j + 4], samples[j + 5], samples[j + 6])
        const scatter = Math.min(1.3, 0.17 + naturalSpeed * 0.09 + impact * 0.65)
        this.spray[p] = samples[j] + Math.cos(angle) * 0.055
        this.spray[p + 1] = samples[j + 1] + 0.06
        this.spray[p + 2] = samples[j + 2] + Math.sin(angle) * 0.055
        this.spray[p + 3] = samples[j + 4] + Math.cos(angle) * scatter
        this.spray[p + 4] = Math.min(7, samples[j + 5] * (1.38 + 0.46 * hash) + 0.48 + impact * 0.72)
        this.spray[p + 5] = samples[j + 6] + Math.sin(angle) * scatter
        this.spray[p + 6] = 0.43 + hash * 0.34
        this.spray[p + 7] = 0.52 + hash * 0.91
        this.spray[p + 8] = this.spray[p + 6]
        this.spray[p + 9] = samples[j + 1]
      }
    }
  }

  private animateSplash(dt: number, firstEntry: number) {
    if (!this.points || dt <= 0) return
    const geometry = this.points.geometry
    const position = geometry.getAttribute('position'),
      drop = geometry.getAttribute('drop')
    let count = 0
    for (let p = 0; p < this.spray.length; p += STRIDE) {
      if (this.spray[p + 6] <= 0) continue
      // Show the actual crossing before integrating the first ballistic step.
      const slot = p / STRIDE - SPLASH_CAPACITY
      const age = (this.entryCursor - 1 - slot + ENTRY_CAPACITY) % ENTRY_CAPACITY
      if (slot < 0 || age >= this.entryCursor - firstEntry) {
        this.spray[p + 6] -= dt
        this.spray[p + 4] -= 9.81 * dt
        this.spray[p] += this.spray[p + 3] * dt
        this.spray[p + 1] += this.spray[p + 4] * dt
        this.spray[p + 2] += this.spray[p + 5] * dt
      }
      if (this.spray[p + 1] < this.spray[p + 9] - 0.045 && this.spray[p + 4] < 0) {
        this.spray[p + 6] = 0
        continue
      }
      if (this.spray[p + 6] <= 0) continue
      const fade = Math.min(1, this.spray[p + 6] / Math.min(0.16, this.spray[p + 8]))
      position.setXYZ(count, this.spray[p], this.spray[p + 1], this.spray[p + 2])
      drop.setXY(count++, this.spray[p + 7], fade)
    }
    this.pointCount = count
    position.needsUpdate = true
    drop.needsUpdate = true
    geometry.setDrawRange(0, count)
    this.points.visible = this.active && count > 0
  }

  private useFallback() {
    this.failed = true
    this.solver?.dispose()
    this.solver = undefined
    this.syncVisibility()
    if (!this.disposed) this.invalidate()
  }

  dispose() {
    this.disposed = true
    this.syncVisibility()
    this.solver?.dispose()
    this.texture?.dispose()
    this.oceanHeights?.dispose()
    this.bankTexture?.dispose()
    this.surface?.removeFromParent()
    this.surface?.geometry.dispose()
    this.surface?.material.dispose()
    this.points?.removeFromParent()
    this.points?.geometry.dispose()
    this.points?.material.dispose()
    this.bed.removeFromParent()
    this.bed.geometry.dispose()
    this.bed.material.dispose()
  }
}
