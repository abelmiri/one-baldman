import * as THREE from 'three'
import { GROUND_HEIGHT } from '../world/cityLayout'
import type { WaterBodyPart } from '../hero/Ragdoll'

type Solver = {
  readonly ticks: number
  shift?(dx: number, dz: number): void
  advance(dt: number, capsules: Float32Array, count: number, elapsed: number, hz: number, renderDelta: number, sprayHz: number): boolean
  reset(): void
  dispose(): void
}
type PondLayout = {
  depth: number
  lo: [number,number,number]
  hi: [number,number,number]
  bank: [number,number]
  field: {size:[number,number,number], origin:[number,number,number], spacing:number}
}
type ComputeModule = {
  MAX_WATER_BODIES: number
  POND_SPEED: number
  POND_SURFACE_HZ: number
  densityRange: number
  pondLayout(halfX: number, halfZ: number, depth?: number): PondLayout
  seedPond(layout: PondLayout, inside: (x:number,z:number)=>boolean): Float32Array
  createPond(seed: Float32Array, bank: Float32Array, onDensity: (data: Uint8Array, points: Float32Array) => void,
    onLost: (error: unknown) => void, showParticles: boolean, layout: PondLayout, speed: number, ocean: boolean): Promise<Solver | null>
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
uniform float voxel, densityRange, night, ocean;
uniform mat4 worldToPond, clipFromPond;
in vec3 pondPoint;
out vec4 outColor;
#define gl_FragColor outColor
const float iso = 1.70;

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
  vec3 v=-ray;
  float facing=clamp(dot(v,n),0.,1.);
  float fresnel=.035+.61*pow(1.-facing,5.);
  vec3 reflection=reflect(-v,n);
  vec3 sky=mix(vec3(.026,.085,.12),vec3(.28,.49,.66),smoothstep(-.08,.65,reflection.y));
  float sun=pow(max(0.,dot(reflection,normalize(vec3(-.40,.76,.42)))),34.);
  float sheen=smoothstep(.37,.82,reflection.y)*(0.55+0.45*reflection.z);
  float optical=1.-exp(-path*2.9);
  vec3 body=mix(vec3(.031,.225,.208),vec3(.009,.098,.14),optical);
  float crest=smoothstep(.48,.85,p.y)*smoothstep(.12,.50,length(n.xz));
  float churn=smoothstep(.73,1.15,p.y)*smoothstep(.30,.73,length(n.xz));
  vec3 color=(mix(body,sky,fresnel)+sun*vec3(.24,.30,.32)+crest*vec3(.065,.15,.16)+churn*vec3(.085,.115,.13)+sheen*vec3(.023,.042,.048))*mix(1.,.27,night);
  vec4 clip=clipFromPond*vec4(p,1.);
  gl_FragDepth=clip.z/clip.w*.5+.5;
  float alpha=(.43+.46*max(optical,fresnel))*smoothstep(.013,.082,path);
  // Fade into the continuous far-water plane before reaching the simulation bank.
  if(ocean > .5) alpha *= 1. - smoothstep(.56,.93,length(p.xz/boxMax.xz));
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
const PARTICLE_VIEW_DIAMETER=.070
const SPRAY_VIEW_DIAMETER=.084
const SPLASH_CAPACITY=384
const STRIDE=10

type CapsuleTrack = { a: THREE.Vector3, b: THREE.Vector3, lastA: THREE.Vector3, lastB: THREE.Vector3, synced: boolean }

/** Signed distance and inward direction for both the MLS-MPM bank and the visible water. */
function shorelineAt(x: number, z: number, outline: THREE.Vector2[]) {
  let inside = false, best = Infinity, qx = x, qz = z
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const a = outline[j], b = outline[i]
    const dx = b.x - a.x, dz = b.y - a.y, len = dx * dx + dz * dz
    if (len < 1e-12) continue
    if ((a.y > z) !== (b.y > z) && x < a.x + (z - a.y) * dx / dz) inside = !inside
    const t = THREE.MathUtils.clamp(((x-a.x)*dx+(z-a.y)*dz)/len,0,1)
    const px = a.x+t*dx, pz = a.y+t*dz
    const d = (x-px)**2+(z-pz)**2
    if (d < best) { best=d; qx=px; qz=pz }
  }
  const dist=Math.sqrt(best)*(inside?1:-1)
  return [dist, (x-qx)/(dist||1), (z-qz)/(dist||1)]
}

export class ParkPond {
  readonly center = new THREE.Vector3()
  private readonly half = new THREE.Vector2()
  private readonly localOutline: THREE.Vector2[]
  private readonly axis = new THREE.Vector3()
  private readonly rotation = new THREE.Quaternion()
  private readonly tracks = new Map<WaterBodyPart,CapsuleTrack>()
  private readonly bufferSize = new THREE.Vector2()
  private capsuleData = new Float32Array(0)
  private sampleDelta = 0
  private readonly options = new URLSearchParams(window.location.search)
  private readonly inspectParticles = this.options.get('pondParticles') === '1'
  private readonly spray = new Float32Array(SPLASH_CAPACITY*STRIDE)
  private sprayCursor = 0
  private spawnVersion = 0
  private pondDepth = 0
  private seedCount = 0
  private waterSpeed = 2
  private surfaceHz = 60
  private lastDraw = 0
  private points?: THREE.Points<THREE.BufferGeometry,THREE.ShaderMaterial>
  private pointCount = 0
  private bodyCount = 0
  private readonly transform = new THREE.Matrix4()
  private readonly inverse = new THREE.Matrix4()
  private solver?: Solver
  private surface?: THREE.Mesh<THREE.BoxGeometry, THREE.ShaderMaterial>
  private texture?: THREE.Data3DTexture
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

  constructor(private parent: THREE.Group, outline: THREE.Vector2[], pondY: number,
    private fallback: THREE.Mesh, private invalidate: () => void,
    private kind: 'park' | 'ocean' | 'pool' | 'fountain' = 'park') {
    const box=new THREE.Box2().setFromPoints(outline)
    const size=box.getSize(new THREE.Vector2())
    const mid=box.getCenter(new THREE.Vector2())
    this.center.set(mid.x, kind==='park' ? GROUND_HEIGHT - .20 : pondY, mid.y)
    this.half.copy(size).multiplyScalar(.5).addScalar(.20)
    this.transform.makeTranslation(this.center.x,this.center.y,this.center.z)
    this.inverse.copy(this.transform).invert()
    this.localOutline=outline.map(p=>new THREE.Vector2(p.x-mid.x,p.y-mid.y))
    const lake = new THREE.Shape(outline.map(p=>new THREE.Vector2(p.x,-p.y)))
    this.bed=new THREE.Mesh(new THREE.ShapeGeometry(lake,12),new THREE.MeshBasicMaterial({color:this.inspectParticles?0x1b4c45:0x10536a}))
    this.bed.rotation.x=-Math.PI/2
    this.bed.position.y=Math.max(GROUND_HEIGHT+.16,pondY-.006)
    this.bed.name='Park pond bed'
    this.bed.userData.worldSpaceEffect=true
    this.bed.visible=false
    if(kind==='park')parent.add(this.bed)
  }

  // Reuse the ocean grid and compiled kernels across the entire map.
  recenter(x: number, z: number) {
    const dx=x-this.center.x, dz=z-this.center.z
    this.center.x=x
    this.center.z=z
    this.transform.setPosition(this.center)
    this.inverse.copy(this.transform).invert()
    for(const object of [this.surface,this.points]){
      if(!object)continue
      object.matrix.copy(this.transform)
      object.matrixWorldNeedsUpdate=true
    }
    if(!this.solver?.shift || Math.hypot(dx,dz)>this.half.x*1.5){
      this.reset()
      return
    }
    this.solver.shift(dx,dz)
    for(const {lastA,lastB} of this.tracks.values()){
      lastA.x-=dx;lastA.z-=dz
      lastB.x-=dx;lastB.z-=dz
    }
    for(let i=0;i<this.spray.length;i+=STRIDE){
      this.spray[i]-=dx
      this.spray[i+2]-=dz
    }
    // The previous texture belongs to the old coordinates.
    this.hasSample=false
    this.syncVisibility()
  }

  get depth() { return this.pondDepth }

  get state() { return this.failed?'fallback':this.active&&this.hasSample?'volumetric':this.loading?'loading':'idle' }

  update(delta: number, camera: THREE.Vector3, parts: ReadonlyMap<string,WaterBodyPart> | undefined, reduced: boolean, jets?: THREE.BufferAttribute) {
    if(this.disposed||this.failed)return
    const pelvis=parts?.get('pelvis')?.body.translation()
    const near = pelvis && Math.hypot(pelvis.x-this.center.x,pelvis.z-this.center.z)<48
      && pelvis.y<this.center.y+25 && camera.distanceToSquared(this.center)<100**2
    this.active=Boolean(near)
    this.reduced=reduced
    this.syncVisibility()
    if(!near||!parts) { this.tracks.clear();this.sampleDelta=0;this.lastDraw=0;return }
    if(!this.solver){
      if(!this.loading)void this.connect()
      return
    }
    if(!this.inspectParticles)this.animateSplash(delta*this.waterSpeed)
    this.sampleDelta=Math.min(.10,this.sampleDelta+delta)
    this.bodyCount=this.packCapsules(parts)
    if(jets)this.packJets(jets)
    const now=performance.now()
    const renderDelta=this.lastDraw?Math.min(.067,(now-this.lastDraw)/1000):1/this.surfaceHz
    this.lastDraw=now
    if(this.solver.advance(delta,this.capsuleData,this.bodyCount,this.sampleDelta,this.kind==='ocean' ? (reduced?20:30) : this.surfaceHz,renderDelta,this.reduced?20:30)){
      for(const track of this.tracks.values()){
        track.lastA.copy(track.a);track.lastB.copy(track.b);track.synced=true
      }
      this.sampleDelta=0
    }
  }

  private packCapsules(parts: ReadonlyMap<string,WaterBodyPart>) {
    let count=0
    for(const part of parts.values()){
      let track=this.tracks.get(part)
      if(!track){
        track={a:new THREE.Vector3(),b:new THREE.Vector3(),lastA:new THREE.Vector3(),lastB:new THREE.Vector3(),synced:false}
        this.tracks.set(part,track)
      }
      const center=part.body.translation()
      this.axis.copy(part.waterAxis).applyQuaternion(this.rotation.copy(part.body.rotation()))
      track.a.set(center.x,center.y,center.z).sub(this.axis).applyMatrix4(this.inverse)
      track.b.set(center.x,center.y,center.z).add(this.axis).applyMatrix4(this.inverse)
      let a0=track.synced?track.lastA:track.a, b0=track.synced?track.lastB:track.b
      // Discard teleport history, but sweep between real frames for fast limbs.
      if(track.a.distanceToSquared(a0)+track.b.distanceToSquared(b0)>180){a0=track.a;b0=track.b}
      if(Math.min(track.a.y,track.b.y,a0.y,b0.y)>3.6
        || Math.min(track.a.x,track.b.x,a0.x,b0.x)>this.half.x+.7 || Math.max(track.a.x,track.b.x,a0.x,b0.x)<-this.half.x-.7
        || Math.min(track.a.z,track.b.z,a0.z,b0.z)>this.half.y+.7 || Math.max(track.a.z,track.b.z,a0.z,b0.z)<-this.half.y-.7)continue
      if(count*16>=this.capsuleData.length)continue
      const offset=count++*16
      track.a.toArray(this.capsuleData,offset)
      this.capsuleData[offset+3]=part.waterRadius
      track.b.toArray(this.capsuleData,offset+4)
      a0.toArray(this.capsuleData,offset+8)
      b0.toArray(this.capsuleData,offset+12)
    }
    return count
  }

  // Use the descending ends of the visible fountain jets as swept contacts.
  private packJets(jets: THREE.BufferAttribute) {
    for(let i=0;i<jets.count && this.bodyCount*16<this.capsuleData.length;i++){
      const x=jets.getX(i)-this.center.x, y=jets.getY(i)-this.center.y, z=jets.getZ(i)-this.center.z
      if(y>1.15 || x*x+z*z<6)continue
      const at=this.bodyCount++*16
      for(const offset of [0,4,8,12]){
        this.capsuleData[at+offset]=x
        this.capsuleData[at+offset+1]=y+(offset>=8 ? this.sampleDelta*9 : 0)
        this.capsuleData[at+offset+2]=z
      }
      this.capsuleData[at+3]=.105
    }
  }

  private syncVisibility() {
    const visible=Boolean(this.surface&&this.active&&this.hasSample&&!this.failed&&!this.disposed)
    if(this.surface)this.surface.visible=visible&&!this.inspectParticles
    if(this.points)this.points.visible=visible&&this.pointCount>0
    this.bed.visible=visible
    this.fallback.visible=this.kind==='ocean'||!visible
  }

  setNight(night: boolean) {
    this.night=Number(night)
    this.bed.material.color.setHex(night?0x0a202c:this.inspectParticles?0x1b4c45:0x10536a)
    if(this.surface)this.surface.material.uniforms.night.value=this.night
  }

  reset() {
    this.tracks.clear()
    this.sampleDelta=0
    this.lastDraw=0
    this.pointCount=0
    this.spray.fill(0)
    this.sprayCursor=0;this.spawnVersion=0
    this.hasSample=false
    this.solver?.reset()
    this.syncVisibility()
  }

  private async connect() {
    const api = navigator as Navigator & {gpu?:unknown}
    if(!api.gpu){this.failed=true;return}
    this.loading=true
    try {
      const url = new URL(import.meta.env.BASE_URL+'water-shared/pond-compute.mjs',window.location.href).href
      const module: ComputeModule=await import(/* @vite-ignore */ url)
      if(this.disposed)return
      const layout=module.pondLayout(this.half.x,this.half.y,this.kind==='pool'||this.kind==='fountain' ? .56 : undefined)
      this.pondDepth=layout.depth
      this.surfaceHz=module.POND_SURFACE_HZ
      this.waterSpeed=this.options.get('pondSpeed')==='1'?1:module.POND_SPEED
      const [w,h]=layout.bank
      const boundary=new Float32Array(w*h*4)
      const mask=new Uint8Array(w*h)
      for(let z=0;z<h;z++)for(let x=0;x<w;x++){
        const a=shorelineAt(-this.half.x+x/(w-1)*this.half.x*2,-this.half.y+z/(h-1)*this.half.y*2,this.localOutline)
        const i=z*w+x
        boundary.set(a,i*4)
        mask[i]=Math.round(255*THREE.MathUtils.clamp(a[0]/.9+.5,0,1))
      }
      const particles=module.seedPond(layout,(x,z)=>shorelineAt(x,z,this.localOutline)[0]>.19)
      this.seedCount=particles.length/4
      this.capsuleData=new Float32Array(module.MAX_WATER_BODIES*16)
      const engine=await module.createPond(particles,boundary,(data,points)=>{
        const texture=this.texture, payload=texture?.image.data
        if(this.disposed||!texture||!payload)return
        payload.set(data)
        texture.needsUpdate=true
        if(this.inspectParticles)this.setPoints(points)
        else this.spawnSplash(points)
        this.hasSample=true
        this.syncVisibility()
        if(this.active)this.invalidate()
      },()=>this.useFallback(),this.inspectParticles,layout,this.waterSpeed,this.kind==='ocean')
      if(this.disposed){engine?.dispose();return}
      if(!engine){this.useFallback();return}
      this.solver=engine
      this.makeSurface(module,layout,mask,w,h)
      this.makePoints(this.inspectParticles?this.seedCount:SPLASH_CAPACITY)
    }catch {
      this.useFallback()
    }finally {this.loading=false}
  }

  private makeSurface(module: ComputeModule, layout: PondLayout, mask: Uint8Array, w: number, h: number) {
    const [nx,ny,nz]=layout.field.size
    this.voxelCount=nx*ny*nz
    const payload=new Uint8Array(this.voxelCount)
    this.texture=new THREE.Data3DTexture(payload,nx,ny,nz)
    this.texture.format=THREE.RedFormat
    this.texture.minFilter=this.texture.magFilter=THREE.LinearFilter
    this.texture.unpackAlignment=1
    this.bankTexture=new THREE.DataTexture(mask,w,h,THREE.RedFormat)
    this.bankTexture.minFilter=this.bankTexture.magFilter=THREE.LinearFilter
    this.bankTexture.needsUpdate=true
    const clip=new THREE.Matrix4()
    const material=new THREE.ShaderMaterial({
      glslVersion:THREE.GLSL3,vertexShader:VERTEX,fragmentShader:FRAGMENT,
      side:THREE.BackSide,transparent:true,depthWrite:true,
      uniforms:{ocean:{value:Number(this.kind==='ocean')},density:{value:this.texture},shoreline:{value:this.bankTexture},
        densityOrigin:{value:new THREE.Vector3(...layout.field.origin)},
        densityDimensions:{value:new THREE.Vector3(nx,ny,nz)},
        voxel:{value:layout.field.spacing},densityRange:{value:module.densityRange},night:{value:this.night},
        boxMin:{value:new THREE.Vector3(...layout.lo)},boxMax:{value:new THREE.Vector3(...layout.hi)},
        worldToPond:{value:this.inverse},clipFromPond:{value:clip}}
    })
    const geometry=new THREE.BoxGeometry(this.half.x*2,layout.hi[1],this.half.y*2).translate(0,layout.hi[1]*.5,0)
    this.surface=new THREE.Mesh(geometry,material)
    this.surface.name=this.kind==='park'?'Park pond volumetric water':this.kind+' volumetric water'
    this.surface.matrix.copy(this.transform)
    this.surface.matrixAutoUpdate=false
    this.surface.visible=false
    this.surface.onBeforeRender=(_renderer,_scene,camera)=>{clip.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).multiply(this.transform)}
    this.parent.add(this.surface)
  }

  private makePoints(capacity: number) {
    const geometry=new THREE.BufferGeometry()
    geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array(capacity*3),3).setUsage(THREE.DynamicDrawUsage))
    geometry.setAttribute('drop',new THREE.BufferAttribute(new Float32Array(capacity*2),2).setUsage(THREE.DynamicDrawUsage))
    geometry.setDrawRange(0,0)
    const material=new THREE.ShaderMaterial({vertexShader:DOT_VERTEX,fragmentShader:DOT_FRAGMENT,
      transparent:true,depthWrite:false,
      uniforms:{viewHeight:{value:600},dotSize:{value:this.inspectParticles ? PARTICLE_VIEW_DIAMETER : SPRAY_VIEW_DIAMETER},waterColor:{value:new THREE.Color(this.inspectParticles?0x55d8e9:0xa8ebee)}}})
    this.points=new THREE.Points(geometry,material)
    this.points.name=this.inspectParticles?'Pond particle inspection':'Pond airborne water particles'
    this.points.matrix.copy(this.transform)
    this.points.matrixAutoUpdate=false
    this.points.frustumCulled=false
    this.points.visible=false
    this.points.renderOrder=2
    this.points.onBeforeRender=renderer=>{
      material.uniforms.viewHeight.value=renderer.getDrawingBufferSize(this.bufferSize).y
    }
    this.parent.add(this.points)
  }

  private setPoints(data: Float32Array) {
    if(!this.points)return
    const geometry=this.points.geometry
    const position=geometry.getAttribute('position'), drop=geometry.getAttribute('drop')
    this.pointCount=Math.min(position.count,data.length/4)
    for(let i=0;i<this.pointCount;i++){
      position.setXYZ(i,data[i*4],data[i*4+1],data[i*4+2]);drop.setXY(i,1,1)
    }
    position.needsUpdate=true;drop.needsUpdate=true
    geometry.setDrawRange(0,this.pointCount)
  }

  private spawnSplash(samples: Float32Array) {
    const count=samples.length/8
    if(!count)return
    // Spread the render-only droplets across the actual rising source samples.
    // No splash is emitted outside the physical contact region.
    const stride=Math.max(1,Math.ceil(count/30))
    const turn=this.spawnVersion++
    for(let i=turn%stride;i<count;i+=stride){
      const j=i*8
      const impact=samples[j+7]
      // One rising source can break into a few smaller droplets at a hard hit.
      const split=impact>.72?3:impact>.36?2:1
      for(let child=0;child<split;child++){
        const p=(this.sprayCursor++%SPLASH_CAPACITY)*STRIDE
        const hash=((i+1)*1987+(turn+7)*7919+(child+1)*181)%101/101
        const angle=(hash+turn*.381966)*Math.PI*2
        const naturalSpeed=Math.hypot(samples[j+4],samples[j+5],samples[j+6])
        const scatter=Math.min(1.0,.11+naturalSpeed*.075+impact*.53)
        this.spray[p]=samples[j]+Math.cos(angle)*.055
        this.spray[p+1]=samples[j+1]+.06
        this.spray[p+2]=samples[j+2]+Math.sin(angle)*.055
        this.spray[p+3]=samples[j+4]+Math.cos(angle)*scatter
        this.spray[p+4]=Math.min(6,samples[j+5]*(1.25+.40*hash)+.42+impact*.62)
        this.spray[p+5]=samples[j+6]+Math.sin(angle)*scatter
        this.spray[p+6]=.43+hash*.34
        this.spray[p+7]=.52+hash*.91
        this.spray[p+8]=this.spray[p+6]
        this.spray[p+9]=samples[j+1]
      }
    }
  }

  private animateSplash(dt: number) {
    if(!this.points||dt<=0)return
    const geometry=this.points.geometry
    const position=geometry.getAttribute('position'), drop=geometry.getAttribute('drop')
    let count=0
    for(let p=0;p<this.spray.length;p+=STRIDE){
      if(this.spray[p+6]<=0)continue
      this.spray[p+6]-=dt
      this.spray[p+4]-=9.81*dt
      this.spray[p]+=this.spray[p+3]*dt
      this.spray[p+1]+=this.spray[p+4]*dt
      this.spray[p+2]+=this.spray[p+5]*dt
      if(this.spray[p+1]<this.spray[p+9]-.045&&this.spray[p+4]<0){
        this.spray[p+6]=0;continue
      }
      if(this.spray[p+6]<=0)continue
      const fade=Math.min(1,this.spray[p+6]/Math.min(.16,this.spray[p+8]))
      position.setXYZ(count,this.spray[p],this.spray[p+1],this.spray[p+2])
      drop.setXY(count++,this.spray[p+7],fade)
    }
    this.pointCount=count
    position.needsUpdate=true;drop.needsUpdate=true
    geometry.setDrawRange(0,count)
    if(this.active&&this.hasSample)this.points.visible=count>0
  }

  private useFallback() {
    this.failed=true
    this.solver?.dispose()
    this.solver=undefined
    this.syncVisibility()
    if(!this.disposed)this.invalidate()
  }

  dispose() {
    this.disposed=true
    this.solver?.dispose()
    this.texture?.dispose()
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
