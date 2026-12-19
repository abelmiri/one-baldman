import * as THREE from 'three'
import { GROUND_HEIGHT } from '../world/cityLayout'
import type { WaterBodyPart } from '../hero/Ragdoll'

type Solver = {
  advance(dt: number, capsules: Float32Array, count: number, elapsed: number, scale: THREE.Vector3, hz: number): boolean
  reset(): void
  dispose(): void
}
type ComputeModule = {
  BANK_GRID: [number, number]
  MAX_WATER_BODIES: number
  fieldSize: [number, number, number]
  fieldOrigin: [number, number, number]
  fieldSpacing: number
  densityRange: number
  createPond(seed: Float32Array, bank: Float32Array, onDensity: (data: Uint8Array, points: Float32Array) => void,
    onLost: (error: unknown) => void, showParticles: boolean): Promise<Solver | null>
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
uniform vec3 densityOrigin, densityDimensions, normalScale;
uniform float voxel, densityRange, night, rippleTime;
uniform mat4 worldToPond, clipFromPond;
in vec3 pondPoint;
out vec4 outColor;
#define gl_FragColor outColor
const vec3 boxMin = vec3(-2.4,0.,-1.25);
const vec3 boxMax = vec3(2.4,2.85,1.25);
const float iso = 2.15;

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
  return liquid(p)*smoothstep(0.,.10,d);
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
  float stride=.081, t=entry, crossing=-1., path=0.;
  float before=sampleField(eye+t*ray);
  if(before>=iso) crossing=t;
  for(int i=0;i<80;i++){
    float dt=min(stride,exit-t);
    if(dt<.0001 || path>1.3) break;
    float next=sampleField(eye+(t+dt)*ray);
    float fraction=clamp((iso-min(before,next))/max(abs(before-next),.00001),0.,1.);
    if(crossing<0. && next>=iso) crossing=t+dt*fraction;
    if(min(before,next)>=iso) path+=dt;
    else if(max(before,next)>=iso) path+=dt*(1.-fraction);
    t+=dt; before=next;
  }
  if(crossing<0. || path<.013) discard;
  vec3 p=eye+crossing*ray;
  const vec3 dx=vec3(.11,0,0), dy=vec3(0,.11,0), dz=vec3(0,0,.11);
  vec3 g=vec3(sampleField(p-dx)-sampleField(p+dx),
    liquid(p-dy)-liquid(p+dy),sampleField(p-dz)-sampleField(p+dz));
  vec3 n=normalize(g*normalScale*vec3(3.3,1.,3.3)+vec3(0,.001,0));
  // Sub-voxel capillary detail; large waves and splashes still come from density.
  vec2 stretch=p.xz/normalScale.xz;
  vec2 capillary=vec2(
    .075*cos(dot(stretch,vec2(1.67,1.19))-rippleTime*3.1)+.028*cos(dot(stretch,vec2(-3.6,1.5))+rippleTime*2.2),
    .061*cos(dot(stretch,vec2(.57,2.22))+rippleTime*2.6)+.031*cos(dot(stretch,vec2(1.7,-3.4))-rippleTime*3.9)
  );
  n=normalize(n+vec3(capillary.x,0.,capillary.y)*max(0.,n.y)*0.36);
  vec3 v=normalize(-ray/normalScale);
  float facing=clamp(dot(v,n),0.,1.);
  float fresnel=.035+.61*pow(1.-facing,5.);
  vec3 reflection=reflect(-v,n);
  vec3 sky=mix(vec3(.026,.085,.12),vec3(.28,.49,.66),smoothstep(-.08,.65,reflection.y));
  float sun=pow(max(0.,dot(reflection,normalize(vec3(-.40,.76,.42)))),34.);
  float sheen=smoothstep(.37,.82,reflection.y)*(0.55+0.45*reflection.z);
  float optical=1.-exp(-path*2.9);
  vec3 body=mix(vec3(.031,.225,.208),vec3(.009,.098,.14),optical);
  float crest=smoothstep(.45,.80,p.y)*smoothstep(.09,.43,length(n.xz));
  float churn=smoothstep(.62,.94,p.y)*smoothstep(.25,.65,length(n.xz));
  vec3 color=(mix(body,sky,fresnel)+sun*vec3(.40,.48,.48)+crest*vec3(.09,.25,.24)+churn*vec3(.22,.28,.25)+sheen*vec3(.023,.042,.048))*mix(1.,.27,night);
  vec4 clip=clipFromPond*vec4(p,1.);
  gl_FragDepth=clip.z/clip.w*.5+.5;
  float alpha=(.48+.42*max(optical,fresnel))*smoothstep(.013,.082,path);
  gl_FragColor=vec4(color,alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`

const DOT_VERTEX = /* glsl */ `
uniform float viewHeight, dotSize;
void main() {
  vec4 eye=modelViewMatrix*vec4(position,1.);
  gl_Position=projectionMatrix*eye;
  gl_PointSize=clamp(dotSize*viewHeight/max(0.1,-eye.z),1.2,12.);
}
`
const DOT_FRAGMENT = /* glsl */ `
uniform vec3 waterColor;
void main() {
  vec2 p=gl_PointCoord*2.-1.;
  float r=dot(p,p);
  if(r>=1.)discard;
  vec3 n=vec3(p,sqrt(max(0.,1.-r)));
  float light=max(0.,dot(n,normalize(vec3(-.4,.55,.75))));
  gl_FragColor=vec4(waterColor*(.44+light*.8),1.-smoothstep(.63,1.,r));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`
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
  private readonly scale = new THREE.Vector3()
  private readonly localOutline: THREE.Vector2[]
  private readonly axis = new THREE.Vector3()
  private readonly rotation = new THREE.Quaternion()
  private readonly tracks = new Map<WaterBodyPart,CapsuleTrack>()
  private readonly bufferSize = new THREE.Vector2()
  private capsuleData = new Float32Array(0)
  private sampleDelta = 0
  private readonly inspectParticles = new URLSearchParams(window.location.search).get('pondParticles') === '1'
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
  private time = 0

  constructor(private parent: THREE.Group, outline: THREE.Vector2[], pondY: number,
    private fallback: THREE.Mesh, private invalidate: () => void) {
    const box=new THREE.Box2().setFromPoints(outline)
    const size=box.getSize(new THREE.Vector2())
    const mid=box.getCenter(new THREE.Vector2())
    this.center.set(mid.x, GROUND_HEIGHT - .20, mid.y)
    this.scale.set(size.x / 4.52, 1.6, size.y / 2.24)
    this.transform.makeScale(this.scale.x,this.scale.y,this.scale.z).setPosition(this.center)
    this.inverse.copy(this.transform).invert()
    this.localOutline=outline.map(p=>new THREE.Vector2((p.x-mid.x)/this.scale.x,(p.y-mid.y)/this.scale.z))
    const lake = new THREE.Shape(outline.map(p=>new THREE.Vector2(p.x,-p.y)))
    this.bed=new THREE.Mesh(new THREE.ShapeGeometry(lake,12),new THREE.MeshBasicMaterial({color:0x294c42}))
    this.bed.rotation.x=-Math.PI/2
    this.bed.position.y=Math.max(GROUND_HEIGHT+.008,pondY-.006)
    this.bed.name='Park pond bed'
    this.bed.userData.worldSpaceEffect=true
    this.bed.visible=false
    parent.add(this.bed)
  }

  get state() { return this.failed?'fallback':this.active&&this.hasSample?'volumetric':this.loading?'loading':'idle' }

  update(delta: number, camera: THREE.Vector3, parts: ReadonlyMap<string,WaterBodyPart> | undefined, reduced: boolean) {
    if(this.disposed||this.failed)return
    const pelvis=parts?.get('pelvis')?.body.translation()
    const near = pelvis && Math.hypot(pelvis.x-this.center.x,pelvis.z-this.center.z)<48
      && pelvis.y<this.center.y+25 && camera.distanceToSquared(this.center)<100**2
    this.active=Boolean(near)
    this.reduced=reduced
    if(this.active){
      this.time+=delta*1.25
      if(this.surface)this.surface.material.uniforms.rippleTime.value=this.time
    }
    this.syncVisibility()
    if(!near||!parts) { this.tracks.clear();this.sampleDelta=0;return }
    if(!this.solver){
      if(!this.loading)void this.connect()
      return
    }
    this.sampleDelta=Math.min(.10,this.sampleDelta+delta)
    this.bodyCount=this.packCapsules(parts)
    if(this.solver.advance(delta,this.capsuleData,this.bodyCount,this.sampleDelta,this.scale,this.reduced?15:24)){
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
      if(track.a.distanceToSquared(a0)+track.b.distanceToSquared(b0)>12){a0=track.a;b0=track.b}
      if(Math.min(track.a.y,track.b.y,a0.y,b0.y)>2.25
        || Math.min(track.a.x,track.b.x,a0.x,b0.x)>2.8 || Math.max(track.a.x,track.b.x,a0.x,b0.x)<-2.8
        || Math.min(track.a.z,track.b.z,a0.z,b0.z)>1.62 || Math.max(track.a.z,track.b.z,a0.z,b0.z)<-1.62)continue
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

  private syncVisibility() {
    const visible=Boolean(this.surface&&this.active&&this.hasSample&&!this.failed&&!this.disposed)
    if(this.surface)this.surface.visible=visible&&!this.inspectParticles
    if(this.points)this.points.visible=visible&&this.pointCount>0
    this.bed.visible=visible
    this.fallback.visible=!visible
  }

  setNight(night: boolean) {
    this.night=Number(night)
    this.bed.material.color.setHex(night?0x112820:0x294c42)
    if(this.surface)this.surface.material.uniforms.night.value=this.night
  }

  reset() {
    this.tracks.clear()
    this.sampleDelta=0
    this.time=0
    this.pointCount=0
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
      const [w,h]=module.BANK_GRID
      const boundary=new Float32Array(w*h*4)
      const mask=new Uint8Array(w*h)
      for(let z=0;z<h;z++)for(let x=0;x<w;x++){
        const a=shorelineAt(-2.4+x/(w-1)*4.8,-1.25+z/(h-1)*2.5,this.localOutline)
        const i=z*w+x
        boundary.set(a,i*4)
        mask[i]=Math.round(255*THREE.MathUtils.clamp(a[0]/.9+.5,0,1))
      }
      const particles: number[]=[]
      for(let y=0;y<3;y++)for(let z=-1.16;z<=1.17;z+=.119)for(let x=-2.31;x<=2.32;x+=.119){
        const a=x+(y%2)*.054, b=z+(y%2)*.047
        if(shorelineAt(a,b,this.localOutline)[0]>.090)particles.push(a,.10+y*.134,b,1)
      }
      this.capsuleData=new Float32Array(module.MAX_WATER_BODIES*16)
      const engine=await module.createPond(new Float32Array(particles),boundary,(data,points)=>{
        const texture=this.texture, payload=texture?.image.data
        if(this.disposed||!texture||!payload)return
        payload.set(data)
        texture.needsUpdate=true
        this.setPoints(points)
        this.hasSample=true
        this.syncVisibility()
        if(this.active)this.invalidate()
      },()=>this.useFallback(),this.inspectParticles)
      if(this.disposed){engine?.dispose();return}
      if(!engine){this.useFallback();return}
      this.solver=engine
      this.makeSurface(module,mask,w,h)
      this.makePoints(this.inspectParticles?particles.length/4:160)
    }catch {
      this.useFallback()
    }finally {this.loading=false}
  }

  private makeSurface(module: ComputeModule, mask: Uint8Array, w: number, h: number) {
    const [nx,ny,nz]=module.fieldSize
    const payload=new Uint8Array(nx*ny*nz)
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
      uniforms:{density:{value:this.texture},shoreline:{value:this.bankTexture},
        densityOrigin:{value:new THREE.Vector3(...module.fieldOrigin)},
        densityDimensions:{value:new THREE.Vector3(nx,ny,nz)},
        voxel:{value:module.fieldSpacing},densityRange:{value:module.densityRange},night:{value:this.night},rippleTime:{value:this.time},
        normalScale:{value:new THREE.Vector3(1/this.scale.x,1/this.scale.y,1/this.scale.z)},
        worldToPond:{value:this.inverse},clipFromPond:{value:clip}}
    })
    const geometry=new THREE.BoxGeometry(4.8,2.85,2.5).translate(0,2.85/2,0)
    this.surface=new THREE.Mesh(geometry,material)
    this.surface.name='Park pond volumetric water'
    this.surface.matrix.copy(this.transform)
    this.surface.matrixAutoUpdate=false
    this.surface.visible=false
    this.surface.onBeforeRender=(_renderer,_scene,camera)=>{clip.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).multiply(this.transform)}
    this.parent.add(this.surface)
  }

  private makePoints(capacity: number) {
    const geometry=new THREE.BufferGeometry()
    geometry.setAttribute('position',new THREE.BufferAttribute(new Float32Array(capacity*3),3).setUsage(THREE.DynamicDrawUsage))
    geometry.setDrawRange(0,0)
    const material=new THREE.ShaderMaterial({vertexShader:DOT_VERTEX,fragmentShader:DOT_FRAGMENT,
      transparent:true,depthWrite:false,
      uniforms:{viewHeight:{value:600},dotSize:{value:this.inspectParticles ? .31 : .18},waterColor:{value:new THREE.Color(this.inspectParticles?0x55d8e9:0xa8ebee)}}})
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
    const position=this.points.geometry.getAttribute('position')
    this.pointCount=Math.min(position.count,data.length/4)
    for(let i=0;i<this.pointCount;i++)position.setXYZ(i,data[i*4],data[i*4+1],data[i*4+2])
    position.needsUpdate=true
    this.points.geometry.setDrawRange(0,this.pointCount)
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
