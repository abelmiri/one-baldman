// Camera and tank constants are shared by the scene and the density ray marcher.
export const camera = /* wgsl */ `
const right=vec3f(0.932,0.0,-0.362);
const up=vec3f(-0.157,0.901,-0.404);
const front=vec3f(0.326,0.433,0.840);
const pivot=vec3f(0.0,1.38,0.0);
const boxMin=vec3f(-2.4,0.0,-1.25);
const boxMax=vec3f(2.4,2.85,1.25);
fn zoom(aspect: f32)->f32 { return min(0.415,0.300*aspect); }
`

export const fieldSize = [55, 34, 31]
export const fieldOrigin = [-2.7, -0.3, -1.5]
export const fieldSpacing = 0.1
export const densityRange = 12
const labField = { size: fieldSize, origin: fieldOrigin, spacing: fieldSpacing, support: 0.42 }
const gridCode = ({ size, origin, spacing }) => /* wgsl */ `
const cells=vec3i(${size.join(',')});
const spacing=${spacing.toFixed(6)};
const origin=vec3f(${origin.map(x => x.toFixed(6)).join(',')});
const quantization=8192.0;
`
const grid = gridCode(labField)

// Splat a smooth compact kernel into a world-space density field. Convert
// integer atomics to a filterable texture in a separate compute pass.
export const makeFieldShader = (layout = labField) =>
  gridCode(layout) +
  /* wgsl */ `
@group(0) @binding(0) var<storage,read> position: array<vec4f>;
@group(0) @binding(1) var<storage,read_write> mass: array<atomic<u32>>;
@group(0) @binding(2) var volume: texture_storage_3d<rgba16float,write>;
fn index(q: vec3i)->u32 { return u32(q.x+cells.x*(q.y+cells.y*q.z)); }

@compute @workgroup_size(64) fn deposit(@builtin(global_invocation_id) gid: vec3u) {
  let i=gid.x;
  if(i>=arrayLength(&position)){return;}
  let p=(position[i].xyz-origin)/spacing;
  let support=${(layout.support / layout.spacing).toFixed(6)};
  let lo=max(vec3i(0),vec3i(ceil(p-support)));
  let hi=min(cells-1,vec3i(floor(p+support)));
  for(var z=lo.z;z<=hi.z;z++){
    for(var y=lo.y;y<=hi.y;y++){
      for(var x=lo.x;x<=hi.x;x++){
        let q=vec3i(x,y,z);
        let d=vec3f(q)-p;
        let k=1.0-dot(d,d)/(support*support);
        if(k>0.10){atomicAdd(&mass[index(q)],u32(k*k*k*quantization+0.5));}
      }
    }
  }
}
@compute @workgroup_size(4,4,4) fn pack(@builtin(global_invocation_id) gid: vec3u) {
  let q=vec3i(gid);
  if(any(q>=cells)){return;}
  textureStore(volume,q,vec4f(f32(atomicLoad(&mass[index(q)]))/quantization,0.0,0.0,1.0));
}
`

export const buildField = makeFieldShader()

// Ray trace the density isosurface rather than the individual particle silhouettes.
// Output front depth, a world-space gradient in view coordinates, and path length.
export const traceField = uniforms =>
  uniforms +
  camera +
  grid +
  /* wgsl */ `
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var volume: texture_3d<f32>;
@group(0) @binding(2) var fieldSampler: sampler;

struct RayVertex { @builtin(position) clip: vec4f, @location(0) uv: vec2f };
@vertex fn triangle(@builtin(vertex_index) i: u32)->RayVertex {
  let xy=array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3))[i];
  return RayVertex(vec4f(xy,0,1),vec2f(xy.x,xy.y));
}
fn densityAt(x: vec3f)->f32 {
  let uv=((x-origin)/spacing+0.5)/vec3f(cells);
  return textureSampleLevel(volume,fieldSampler,uv,0).r;
}
fn normalAt(x: vec3f)->vec3f {
  let d=0.105;
  let dx=vec3f(d,0,0); let dy=vec3f(0,d,0); let dz=vec3f(0,0,d);
  let g=vec3f(densityAt(x-dx)-densityAt(x+dx),densityAt(x-dy)-densityAt(x+dy),densityAt(x-dz)-densityAt(x+dz));
  return normalize(g+vec3f(0,0.00001,0));
}
fn wallNormal(x: vec3f)->vec3f {
  let a=x-boxMin; let b=boxMax-x;
  let m=min(a,b);
  if(m.x<=min(m.y,m.z)){return vec3f(select(1.0,-1.0,a.x<b.x),0,0);}
  if(m.y<=m.z){return vec3f(0,select(1.0,-1.0,a.y<b.y),0);}
  return vec3f(0,0,select(1.0,-1.0,a.z<b.z));
}
struct WaterHit { @location(0) depth: f32, @location(1) optics: vec4f };
@fragment fn trace(v: RayVertex)->WaterHit {
  let mag=zoom(p.view.x);
  let ray=pivot+right*(v.uv.x*p.view.x/mag)+up*(v.uv.y/mag);
  let hi=(boxMax-ray)/front;
  let lo=(boxMin-ray)/front;
  let entry=min(hi.x,min(hi.y,hi.z));
  let exit=max(lo.x,max(lo.y,lo.z));
  if(entry<exit){return WaterHit(1.0,vec4f(0));}
  let iso=2.15;
  let step=0.075;
  var k=entry;
  var previous=densityAt(ray+k*front);
  var first=entry;
  var found=previous>=iso;
  var n=wallNormal(ray+entry*front);
  var path=0.0;
  for(var i=0;i<96;i++){
    let dk=min(step,k-exit);
    if(dk<0.0001){break;}
    let next=densityAt(ray+(k-dk)*front);
    let f=clamp((iso-min(previous,next))/max(abs(previous-next),0.00001),0.0,1.0);
    if(previous>=iso && next>=iso){path+=dk;}
    else if(max(previous,next)>=iso){path+=(1.0-f)*dk;}
    if(!found && next>=iso){
      first=k-dk*f;
      n=normalAt(ray+first*front);
      found=true;
    }
    previous=next;
    k-=dk;
  }
  if(!found){return WaterHit(1.0,vec4f(0));}
  let viewN=vec3f(dot(n,right),dot(n,up),max(0.01,dot(n,front)));
  return WaterHit(0.5-dot(ray-pivot,front)/15.0-first/15.0,vec4f(normalize(viewN),path));
}
`

// One state per surface column. Only changes in column mass excite waves,
// so a rearrangement of particles at rest cannot leave a permanent wake.
export const makeSurfaceShader = ({ field, depth, bank, lo, hi, wave }, ocean = false) =>
  gridCode(field) +
  /* wgsl */ `
@group(0) @binding(0) var<storage,read> mass: array<u32>;
@group(0) @binding(1) var<storage,read> previous: array<vec4f>;
@group(0) @binding(2) var<storage,read_write> next: array<vec4f>;
@group(0) @binding(3) var<storage,read> banks: array<vec4f>;
struct Timing { sim:vec4f, surface:vec4f }
@group(0) @binding(4) var<uniform> timing:Timing;
${
  ocean
    ? /* wgsl */ `
struct Limb {
  a:vec4f, b:vec4f, previousA:vec4f, previousB:vec4f,
  pose:vec4f, previousPose:vec4f, box:vec4f, support:vec4f
}
@group(0) @binding(5) var<storage,read> swimmers:array<Limb>;
fn swimPressure(x:vec2f, waterY:f32)->f32 {
  var force=0.0;
  for(var i=0u;i<u32(timing.sim.y);i++){
    let limb=swimmers[i]; let coupling=limb.support.z;
    if(coupling<=0.0){continue;}
    let end=(limb.a.xyz+limb.b.xyz)*.5;
    let start=(limb.previousA.xyz+limb.previousB.xyz)*.5;
    let lowest=min(limb.a.y,limb.b.y)-limb.support.x;
    let previousLow=min(limb.previousA.y,limb.previousB.y)-limb.support.y;
    let wet=1.0-smoothstep(-.12,.075,min(lowest,previousLow)-waterY);
    let nearSurface=1.0-smoothstep(.28,1.25,waterY-end.y);
    if(wet*nearSurface<.01){continue;}
    let radius=.57+min(.19,limb.support.x*.55);
    let r=(x-(end.xz+start.xz)*.5)/radius;
    let d=dot(r,r);
    if(d>=3.24){continue;}
    let velocity=clamp((end-start)*timing.sim.z,vec3f(-3.5),vec3f(3.5));
    let core=max(0.0,1.0-d);
    let outer=1.0-d/3.24;
    // The local pressure has a leading crest and a trailing trough.
    // Both kernels are zero-sum before masking, so the swimmer adds no water.
    let along=28.0*dot(velocity.xz,r)*outer*outer;
    let entry=20.0*velocity.y*(core*core-outer*outer/3.24);
    let travel=length(velocity.xz);
    let tangent=vec2f(-velocity.z,velocity.x)/max(.01,travel);
    let side=dot(r,tangent);
    // Water displaced to either side of a moving limb raises two flanks
    // and leaves a lower center. The .405 term balances their mean volume.
    let flanks=44.0*travel*(side*side-.405)*outer*outer;
    force+=coupling*wet*nearSurface*(along+entry+flanks);
  }
  return clamp(force,-35.0,35.0);
}
`
    : ''
}
const dims=vec2i(${bank.join(',')});
fn state(q:vec2i)->vec4f {
  if(any(q<vec2i(0))||any(q>=cells.xz)){return vec4f(0);}
  return previous[q.x+cells.x*q.y];
}
@compute @workgroup_size(64) fn propagate(@builtin(global_invocation_id) id:vec3u){
  let i=i32(id.x);
  if(i>=cells.x*cells.z){return;}
  let q=vec2i(i%cells.x,i/cells.x);
  let x=origin.xz+vec2f(q)*spacing;
  let uv=(x-vec2f(${lo[0]},${lo[2]}))/vec2f(${hi[0] - lo[0]},${hi[2] - lo[2]});
  let b=vec2i(round(clamp(uv,vec2f(0),vec2f(1))*vec2f(dims-1)));
  if(banks[b.x+b.y*dims.x].x<0.0||any(uv<vec2f(0))||any(uv>vec2f(1))){
    next[i]=vec4f(0);return;
  }
  var column=0.0;
  for(var y=0;y<cells.y;y++){
    column+=f32(mass[q.x+cells.x*(y+cells.y*q.y)]);
  }
  // Normalize by bulk density. Offset by one to distinguish dry/new columns.
  let level=1.0+column*spacing/(quantization*5.2);
  // Bound the Courant number even after a slow display frame.
  let dt=min(timing.surface.x,spacing*0.67/${wave.speed.toFixed(4)});
  let src=q+vec2i(round(timing.surface.yz/spacing));
  let old=state(src);
  if(dt<0.0 || old.z==0.0){next[i]=vec4f(0,0,level,0);return;}
  let dx=vec2i(1,0);let dz=vec2i(0,1);
  let cardinal=state(src+dx).x+state(src-dx).x+state(src+dz).x+state(src-dz).x;
  let diagonal=state(src+dx+dz).x+state(src+dx-dz).x+state(src-dx+dz).x+state(src-dx-dz).x;
  // A rotationally balanced stencil doesn't prefer avenues aligned with the grid.
  let lap=(4.0*cardinal+diagonal-20.0*old.x)/6.0;
  // Semi-implicit shallow waves. c*dt/spacing stays below 1/sqrt(2).
  // A sub-cell ocean scroll changes the sampled mass without moving water.
  let shifted=any(timing.surface.yz!=vec2f(0));
  let change=select(clamp(level-old.z,-0.35,0.35),0.0,shifted);
  let stroke=${ocean ? `swimPressure(x,${depth.toFixed(4)}+clamp(old.x,-.12,.12))` : '0.0'};
  let v=(old.y+dt*(stroke+${(wave.speed ** 2).toFixed(5)}*lap/(spacing*spacing)-${wave.spring.toFixed(4)}*old.x)+change*${wave.gain.toFixed(4)})*exp(-${wave.damping.toFixed(4)}*dt);
  let h=clamp(old.x+dt*v,-${(depth * 0.74).toFixed(4)},0.85);
  let agitation=max(old.w*exp(-4.5*dt),smoothstep(0.15,2.5,abs(change)/max(dt,0.008)));
  next[i]=vec4f(h,v,level,agitation);
}
`

// Cross-API bridge: only a byte per density voxel, not particle or velocity buffers.
export const makeFieldPackShader = ({ field, depth }, ocean = false) =>
  gridCode(field) +
  /* wgsl */ `
@group(0) @binding(0) var<storage,read> mass: array<u32>;
@group(0) @binding(1) var<storage,read_write> packed: array<u32>;
@group(0) @binding(2) var<storage,read> surface: array<vec4f>;
@compute @workgroup_size(64) fn packBytes(@builtin(global_invocation_id) id: vec3u) {
  let i=id.x;
  if(i>=arrayLength(&packed)){return;}
  let q=i*4u;
  var values=vec4f(0);
  for(var c=0u;c<4u;c++){
    let k=i32(q+c);
    if(k>=i32(arrayLength(&mass))){break;}
    let wave=surface[k%cells.x+cells.x*(k/(cells.x*cells.y))];
    let y=origin.y+spacing*f32((k/cells.x)%cells.y);
    let hydro=clamp(1.70+(${depth.toFixed(5)}+wave.x-y)*5.0,0.0,5.0);
    // Keep the volumetric detail of breaking crests during active impacts.
    let raw=f32(mass[k])/quantization;
    values[c]=mix(hydro,raw,wave.w*${ocean ? '0.15' : '0.65'})/${densityRange}.0;
  }
  packed[i]=pack4x8unorm(values);
}
`
