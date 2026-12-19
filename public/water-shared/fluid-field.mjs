// Camera and tank constants are shared by the scene and the density ray marcher.
export const camera = /* wgsl */ `
const right=vec3f(0.932,0.0,-0.362);
const up=vec3f(-0.157,0.901,-0.404);
const front=vec3f(0.326,0.433,0.840);
const pivot=vec3f(0.0,1.38,0.0);
const boxMin=vec3f(-2.4,0.0,-1.25);
const boxMax=vec3f(2.4,2.85,1.25);
fn zoom(aspect: f32)->f32 { return min(0.415,0.300*aspect); }
`;

export const fieldSize = [55,34,31];
export const fieldOrigin = [-2.7,-0.3,-1.5];
export const fieldSpacing = 0.1;
export const densityRange = 12;
const labField={size:fieldSize,origin:fieldOrigin,spacing:fieldSpacing,support:0.42};
const gridCode = ({size,origin,spacing}) => /* wgsl */ `
const cells=vec3i(${size.join(",")});
const spacing=${spacing.toFixed(6)};
const origin=vec3f(${origin.map(x=>x.toFixed(6)).join(",")});
const quantization=8192.0;
`;
const grid=gridCode(labField);

// Splat a smooth compact kernel into a world-space density field. Convert
// integer atomics to a filterable texture in a separate compute pass.
export const makeFieldShader = (layout=labField) => gridCode(layout) + /* wgsl */ `
@group(0) @binding(0) var<storage,read> position: array<vec4f>;
@group(0) @binding(1) var<storage,read_write> mass: array<atomic<u32>>;
@group(0) @binding(2) var volume: texture_storage_3d<rgba16float,write>;
fn index(q: vec3i)->u32 { return u32(q.x+cells.x*(q.y+cells.y*q.z)); }

@compute @workgroup_size(64) fn deposit(@builtin(global_invocation_id) gid: vec3u) {
  let i=gid.x;
  if(i>=arrayLength(&position)){return;}
  let p=(position[i].xyz-origin)/spacing;
  let support=${(layout.support/layout.spacing).toFixed(6)};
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
`;

export const buildField=makeFieldShader();

// Ray trace the density isosurface rather than the individual particle silhouettes.
// Output front depth, a world-space gradient in view coordinates, and path length.
export const traceField = uniforms=>uniforms + camera + grid + /* wgsl */ `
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
`;

// Cross-API bridge: only a byte per density voxel, not particle or velocity buffers.
export const makeFieldPackShader = (layout=labField) => gridCode(layout) + /* wgsl */ `
@group(0) @binding(0) var<storage,read> mass: array<u32>;
@group(0) @binding(1) var<storage,read_write> packed: array<u32>;
@compute @workgroup_size(64) fn packBytes(@builtin(global_invocation_id) id: vec3u) {
  let i=id.x;
  if(i>=arrayLength(&packed)){return;}
  let q=i*4u;
  var values=vec4f(0);
  for(var c=0u;c<4u;c++){
    if(q+c<arrayLength(&mass)){values[c]=f32(mass[q+c])/(quantization*${densityRange}.0);}
  }
  packed[i]=pack4x8unorm(values);
}
`;
