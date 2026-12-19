const canvas = document.querySelector('#tank')
const $ = id => document.getElementById(id)
const status = $('status')
const [NX, NY, NZ] = [14, 12, 10]
const N = NX * NY * NZ
const H = .30, S = .145, STEP = 1 / 120
const GRID = 17 * 11 * 10
const WG = 64
const usage = () => GPUBufferUsage
const groups = Math.ceil(N / WG)
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

// Poly6 without the prefactor: calibrate density on the same interior lattice.
let restDensity = 0
for (let x = -3; x <= 3; x++) for (let y = -3; y <= 3; y++) for (let z = -3; z <= 3; z++) {
  restDensity += Math.max(0, 1 - (x*x+y*y+z*z)*(S/H)**2)**3
}
const seed = new Float32Array(N * 4)
for (let i = 0; i < N; i++) {
  const x = i % NX, y = Math.floor(i / NX) % NY, z = Math.floor(i / (NX * NY))
  seed.set([-2.22 + x*S, .18 + y*S, -.65 + z*S, 1], 4*i)
}

const uniforms = /* wgsl */
'struct Params { sim: vec4f, ball: vec4f, ballVelocity: vec4f, view: vec4f };'

const compute = /* wgsl */ (
uniforms + '\n' + [
'@group(0) @binding(0) var<storage,read> pos: array<vec4f>;',
'@group(0) @binding(1) var<storage,read> vel: array<vec4f>;',
'@group(0) @binding(2) var<storage,read_write> outPos: array<vec4f>;',
'@group(0) @binding(3) var<storage,read_write> head: array<atomic<u32>>;',
'@group(0) @binding(4) var<storage,read_write> link: array<u32>;',
'@group(0) @binding(5) var<storage,read_write> density: array<f32>;',
'@group(0) @binding(6) var<uniform> p: Params;',
'const count = ' + N + 'u;',
'const dims = vec3i(17, 11, 10);',
'const lo = vec3f(-2.4, 0.0, -1.25);',
'const hi = vec3f(2.4, 2.85, 1.25);',
'fn cell(x: vec3f) -> vec3i { return clamp(vec3i(floor((x-lo)/p.sim.y)), vec3i(0), dims-vec3i(1)); }',
'fn idx(c: vec3i) -> u32 { return u32(c.x + dims.x * (c.y + dims.y*c.z)); }',
'fn valid(c: vec3i) -> bool { return all(c >= vec3i(0)) && all(c < dims); }',
'@compute @workgroup_size(64) fn bin(@builtin(global_invocation_id) gid: vec3u) {',
'  let i=gid.x; if(i>=count){return;}',
'  link[i]=atomicExchange(&head[idx(cell(pos[i].xyz))],i+1u);',
'}',
'@compute @workgroup_size(64) fn measure(@builtin(global_invocation_id) gid: vec3u) {',
'  let i=gid.x; if(i>=count){return;}',
'  let x=pos[i].xyz; let home=cell(x); var rho=0.0;',
'  for(var z=-1;z<=1;z++){for(var y=-1;y<=1;y++){for(var a=-1;a<=1;a++){',
'    let c=home+vec3i(a,y,z); if(!valid(c)){continue;}',
'    var item=atomicLoad(&head[idx(c)]);',
'    while(item!=0u){ let j=item-1u; let d=(x-pos[j].xyz)/p.sim.y;',
'      let w=max(0.0,1.0-dot(d,d)); rho+=w*w*w; item=link[j]; }',
'  }}}',
'  density[i]=max(rho,1.0);',
'}',
].join('\n') + '\n' +
'@group(0) @binding(7) var<storage,read_write> outVel: array<vec4f>;\n' + [
'@compute @workgroup_size(64) fn advance(@builtin(global_invocation_id) gid: vec3u) {',
'  let i=gid.x; if(i>=count){return;}',
'  let x=pos[i].xyz; let v=vel[i].xyz; let home=cell(x);',
'  let rho=density[i]; let pi=max(0.0,rho/p.sim.z-1.0);',
'  var force=vec3f(0,-9.81,0);',
'  for(var z=-1;z<=1;z++){for(var y=-1;y<=1;y++){for(var a=-1;a<=1;a++){',
'    let c=home+vec3i(a,y,z); if(!valid(c)){continue;}',
'    var item=atomicLoad(&head[idx(c)]);',
'    while(item!=0u){ let j=item-1u; item=link[j]; if(j==i){continue;}',
'      let d=x-pos[j].xyz; let s2=dot(d,d)/(p.sim.y*p.sim.y); if(s2>=1.0){continue;}',
'      let w=1.0-s2; let rj=density[j]; let pj=max(0.0,rj/p.sim.z-1.0);',
'      force+= (18.0*(pi+pj)*w*w/(p.sim.y*p.sim.y*rj))*d;',
'      force+= (2.6*w/rj)*(vel[j].xyz-v);',
'    }',
'  }}}',
'  let dt=p.sim.x; let pad=0.060;',
'  var nv=(v+dt*force*min(1.0,180.0/max(length(force),0.001)))*0.999;',
'  var q=x+dt*nv;',
'  let separation=q-p.ball.xyz; let dist=length(separation); let radius=p.ball.w+pad;',
'  if(dist<radius){',
'    var normal=vec3f(0.,1.,0.); if(dist>0.0001){normal=separation/dist;}',
'    q=p.ball.xyz+normal*radius; let speed=dot(nv-p.ballVelocity.xyz,normal);',
'    if(speed<0.0){nv-=1.15*speed*normal;}',
'  }',
'  for(var k=0u;k<3u;k++){',
'    if(q[k]<lo[k]+pad){q[k]=lo[k]+pad; nv[k]=abs(nv[k])*0.18;}',
'    if(q[k]>hi[k]-pad){q[k]=hi[k]-pad; nv[k]=-abs(nv[k])*0.18;}',
'  }',
'  outPos[i]=vec4f(q,1.0); outVel[i]=vec4f(nv,0.0);',
'}'
].join('\n'))

const mpm = uniforms + '\n' + [
'struct Affine { a: vec4f, b: vec4f, c: vec4f };',
'struct Node { m: atomic<i32>, x: atomic<i32>, y: atomic<i32>, z: atomic<i32> };',
'@group(0) @binding(0) var<storage,read> pos: array<vec4f>;',
'@group(0) @binding(1) var<storage,read> vel: array<vec4f>;',
'@group(0) @binding(2) var<storage,read_write> outPos: array<vec4f>;',
'@group(0) @binding(3) var<storage,read_write> outVel: array<vec4f>;',
'@group(0) @binding(4) var<storage,read_write> grid: array<Node>;',
'@group(0) @binding(5) var<storage,read_write> affine: array<Affine>;',
'@group(0) @binding(6) var<uniform> p: Params;',
'const count = ' + N + 'u;',
'const dx = 0.22; const fixedScale = 16384.0;',
'const origin = vec3f(-2.84,-0.44,-1.69);',
'const lo = vec3f(-2.4,0.0,-1.25); const hi = vec3f(2.4,2.85,1.25);',
'const dims = vec3i(28,18,17);',
'const gridCount= u32(dims.x*dims.y*dims.z);',
'fn idx(c:vec3i)->u32 {return u32(c.x+dims.x*(c.y+dims.y*c.z));}',
'fn valid(c:vec3i)->bool {return all(c>=vec3i(0))&&all(c<dims);}',
'fn weights(f:vec3f)->array<vec3f,3>{',
'  let a=vec3f(1.5)-f; let b=f-vec3f(1.0); let c=f-vec3f(0.5);',
'  return array<vec3f,3>(0.5*a*a,vec3f(0.75)-b*b,0.5*c*c);',
'}',
'fn hit(x:vec3f,v:vec3f,radius:f32)->vec3f {',
'  let d=x-p.ball.xyz; let lengthD=length(d);',
'  if(lengthD>=radius){return v;}',
'  var n=vec3f(0,1,0); if(lengthD>0.0001){n=d/lengthD;}',
'  return v-min(0.0,dot(v-p.ballVelocity.xyz,n))*n;',
'}',
'@compute @workgroup_size(64) fn scatter(@builtin(global_invocation_id) gid:vec3u){',
'  let i=gid.x; if(i>=count){return;}',
'  let xp=(pos[i].xyz-origin)/dx; let base=vec3i(floor(xp-vec3f(0.5)));',
'  let f=xp-vec3f(base); let w=weights(f); let a=affine[i];',
'  let j=clamp(pos[i].w,0.60,1.18);',
'  // Isotropic liquid stress, with no tensile pressure at a free surface.',
'  let stress=-p.sim.x*4.0/(dx*dx)*18.0*min(j-1.0,0.0);',
'  let c=mat3x3f(a.a.xyz+vec3f(stress,0,0),a.b.xyz+vec3f(0,stress,0),a.c.xyz+vec3f(0,0,stress));',
'  for(var z=0;z<3;z++){for(var y=0;y<3;y++){for(var x=0;x<3;x++){',
'    let off=vec3i(x,y,z); let node=base+off; if(!valid(node)){continue;}',
'    let k=idx(node); let weight=w[x].x*w[y].y*w[z].z;',
'    let fixedMass=i32(round(fixedScale*weight)); if(fixedMass==0){continue;}',
'    let displacement=(vec3f(off)-f)*dx;',
'    let momentum=vec3i(round(f32(fixedMass)*clamp(vel[i].xyz+c*displacement,vec3f(-28),vec3f(28))));',
'    atomicAdd(&grid[k].m,fixedMass); atomicAdd(&grid[k].x,momentum.x);',
'    atomicAdd(&grid[k].y,momentum.y); atomicAdd(&grid[k].z,momentum.z);',
'  }}}',
'}',
'@compute @workgroup_size(64) fn gridStep(@builtin(global_invocation_id) gid:vec3u){',
'  let k=gid.x; if(k>=gridCount){return;}',
'  let mass=atomicLoad(&grid[k].m); if(mass<=0){return;}',
'  let node=vec3i(i32(k)%dims.x,(i32(k)/dims.x)%dims.y,i32(k)/(dims.x*dims.y));',
'  let x=origin+dx*vec3f(node);',
'  var v=vec3f(f32(atomicLoad(&grid[k].x)),f32(atomicLoad(&grid[k].y)),f32(atomicLoad(&grid[k].z)))/f32(mass);',
'  v.y-=9.81*p.sim.x; v=hit(x,v,p.ball.w+dx*0.36);',
'  for(var a=0u;a<3u;a++){',
'    if(x[a]<lo[a]+0.11){v[a]=max(v[a],0.0);}',
'    if(x[a]>hi[a]-0.11){v[a]=min(v[a],0.0);}',
'  }',
'  let packed=vec3i(round(clamp(v,vec3f(-12),vec3f(12))*fixedScale));',
'  atomicStore(&grid[k].x,packed.x); atomicStore(&grid[k].y,packed.y); atomicStore(&grid[k].z,packed.z);',
'}',
'@compute @workgroup_size(64) fn gather(@builtin(global_invocation_id) gid:vec3u){',
'  let i=gid.x; if(i>=count){return;}',
'  let xp=(pos[i].xyz-origin)/dx; let base=vec3i(floor(xp-vec3f(0.5)));',
'  let f=xp-vec3f(base); let w=weights(f);',
'  var nv=vec3f(0); var a=vec3f(0); var b=vec3f(0); var c=vec3f(0); var total=0.0;',
'  for(var z=0;z<3;z++){for(var y=0;y<3;y++){for(var x=0;x<3;x++){',
'    let off=vec3i(x,y,z); let node=base+off; if(!valid(node)){continue;}',
'    let k=idx(node); if(atomicLoad(&grid[k].m)<=0){continue;}',
'    let d=(vec3f(off)-f)*(4.0/dx); let weight=w[x].x*w[y].y*w[z].z;',
'    let g=vec3f(f32(atomicLoad(&grid[k].x)),f32(atomicLoad(&grid[k].y)),f32(atomicLoad(&grid[k].z)))/fixedScale;',
'    let wg=weight*g; nv+=wg; a+=wg*d.x; b+=wg*d.y; c+=wg*d.z; total+=weight;',
'  }}}',
'  if(total>0.001){nv/=total;}',
'  a=clamp(a,vec3f(-32),vec3f(32)); b=clamp(b,vec3f(-32),vec3f(32)); c=clamp(c,vec3f(-32),vec3f(32));',
'  affine[i]=Affine(vec4f(a,0),vec4f(b,0),vec4f(c,0));',
'  let dt=p.sim.x; var q=pos[i].xyz+nv*dt; let radius=p.ball.w+0.055;',
'  let delta=q-p.ball.xyz; let distanceBall=length(delta);',
'  if(distanceBall<radius){',
'    nv=hit(q,nv,radius); var n=vec3f(0,1,0); if(distanceBall>0.0001){n=delta/distanceBall;}',
'    q=p.ball.xyz+radius*n;',
'  }',
'  let bounded=clamp(q,lo+vec3f(0.055),hi-vec3f(0.055));',
'  for(var k=0u;k<3u;k++){ if(q[k]!=bounded[k]){nv[k]=0.0;} }',
'  let j=clamp(pos[i].w*(1.0+dt*(a.x+b.y+c.z)),0.60,1.18);',
'  outPos[i]=vec4f(bounded,j); outVel[i]=vec4f(nv,0.0);',
'}'
].join('\n')


const render = uniforms + '\n' + [
'@group(0) @binding(0) var<storage,read> pos: array<vec4f>;',
'@group(0) @binding(1) var<uniform> p: Params;',
'const right=vec3f(0.932,0.0,-0.362);',
'const up=vec3f(-0.157,0.901,-0.404);',
'const front=vec3f(0.326,0.433,0.840);',
'const corners=array<vec2f,6>(vec2f(-1,-1),vec2f(1,-1),vec2f(-1,1),vec2f(-1,1),vec2f(1,-1),vec2f(1,1));',
'fn project(x: vec3f)->vec4f {',
'  let d=x-vec3f(0.0,1.38,0.0); let sy=min(0.415,0.300*p.view.x);',
'  return vec4f(dot(d,right)*sy/p.view.x,dot(d,up)*sy,0.5-dot(d,front)/15.0,1.0);',
'}',
'struct V { @builtin(position) clip: vec4f, @location(0) uv: vec2f, @location(1) @interpolate(flat) ball: f32, @location(2) @interpolate(flat) radius: f32 };',
'@vertex fn blob(@builtin(vertex_index) i: u32,@builtin(instance_index) j: u32)->V {',
'  let uv=corners[i]; var center=p.ball.xyz; var radius=p.ball.w; var ball=1.0;',
'  if(j<' + N + 'u){center=pos[j].xyz; radius=0.092; ball=0.0;}',
'  return V(project(center+(uv.x*right+uv.y*up)*radius),uv,ball,radius);',
'}',
'struct F { @location(0) rgba: vec4f, @builtin(frag_depth) depth: f32 };',
'@fragment fn shade(v: V)->F {',
'  let q=dot(v.uv,v.uv); if(q>1.0){discard;}',
'  let z=sqrt(max(0.0,1.0-q)); let n=vec3f(v.uv,z);',
'  let l=max(0.0,dot(n,normalize(vec3f(-0.38,0.72,0.65))));',
'  let spec=pow(max(0.0,dot(n,normalize(vec3f(-0.18,0.36,0.91)))),25.0);',
'  let water=mix(vec3f(0.019,0.23,0.47),vec3f(0.27,0.81,0.93),l);',
'  let orange=mix(vec3f(0.57,0.15,0.04),vec3f(1.0,0.67,0.25),l);',
'  return F(vec4f(mix(water,orange,v.ball)+vec3f(spec*0.31),1.0),v.clip.z-z*v.radius/15.0);',
'}',
'@vertex fn splat(@builtin(vertex_index) i: u32,@builtin(instance_index) j: u32)->V {',
'  let uv=corners[i]; let radius=0.181;',
'  return V(project(pos[j].xyz+(uv.x*right+uv.y*up)*radius),uv,0.0,radius);',
'}',
'struct FluidDepth { @location(0) value: f32, @builtin(frag_depth) depth: f32 };',
'@fragment fn frontDepth(v: V)->FluidDepth {',
'  let q=dot(v.uv,v.uv); if(q>=1.0){discard;}',
'  let d=v.clip.z-sqrt(1.0-q)*v.radius/15.0; return FluidDepth(d,d);',
'}',
'@fragment fn opticalDepth(v: V)->@location(0) vec4f {',
'  let q=dot(v.uv,v.uv); if(q>=1.0){discard;}',
'  return vec4f(pow(1.0-q,1.25)*v.radius*1.15,0.0,0.0,0.0);',
'}',
'struct BoxV { @builtin(position) clip: vec4f, @location(0) color: vec3f, @location(1) world: vec3f };',
'@vertex fn tank(@location(0) x: vec3f,@location(1) color: vec3f)->BoxV { return BoxV(project(x),color,x); }',
'@fragment fn tile(v: BoxV)->@location(0) vec4f {',
'  let q=vec2i(floor((v.world.xz+vec2f(2.4,1.25))*vec2f(2.5,4.0)));',
'  let light=exp(-dot(v.world.xz*vec2f(0.41,0.65),v.world.xz*vec2f(0.41,0.65)));',
'  return vec4f(v.color*(0.68+0.37*light+0.10*f32((q.x+q.y)&1)),1.0);',
'}',
'@fragment fn wall(v: BoxV)->@location(0) vec4f { return vec4f(v.color,1.0); }'
].join('\n')

// Renderer only: projected particle depth and optical thickness, then a water composite.
// Both solvers supply their live position buffer, without a GPU-to-CPU readback.
const surface = /* wgsl */ `
${uniforms}
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var a: texture_2d<f32>;
@group(0) @binding(2) var b: texture_2d<f32>;
@group(0) @binding(3) var sceneDepth: texture_depth_2d;
@group(0) @binding(4) var thickness: texture_2d<f32>;
@group(0) @binding(5) var linearFilter: sampler;

@vertex fn screen(@builtin(vertex_index) i: u32)->@builtin(position) vec4f {
  return vec4f(array<vec2f,3>(vec2f(-1,-1),vec2f(3,-1),vec2f(-1,3))[i],0,1);
}

fn blur(x: vec2i, axis: vec2i)->f32 {
  let size=vec2i(textureDimensions(a));
  let center=textureLoad(a,x,0).x;
  if(center>=0.999){return 1.0;}
  var value=center;
  var weight=1.0;
  // Preserve separate surfaces at large depth jumps while removing sphere scalloping.
  let stride=max(1,i32(round(f32(size.y)/230.0)));
  for(var i=-6;i<=6;i++) {
    if(i==0){continue;}
    let d=textureLoad(a,clamp(x+axis*i*stride,vec2i(0),size-1),0).x;
    let spatial=exp(-f32(i*i)*0.043);
    let w=spatial*exp(-abs(center-d)*48.0)*select(0.0,1.0,d<0.999);
    value+=d*w; weight+=w;
  }
  return value/weight;
}
@fragment fn smoothX(@builtin(position) f: vec4f)->@location(0) f32 {
  return blur(vec2i(f.xy),vec2i(1,0));
}
@fragment fn smoothY(@builtin(position) f: vec4f)->@location(0) f32 {
  return blur(vec2i(f.xy),vec2i(0,1));
}
fn derivative(a0: f32, c: f32, a1: f32)->f32 {
  if(a0>=0.999 && a1>=0.999){return 0.0;}
  if(a0>=0.999){return a1-c;}
  if(a1>=0.999){return c-a0;}
  return (a1-a0)*0.5;
}
@fragment fn water(@builtin(position) f: vec4f)->@location(0) vec4f {
  let wh=vec2f(textureDimensions(b));
  let xy=vec2i(f.xy);
  let uv=f.xy/wh;
  let original=textureLoad(b,xy,0).rgb;
  let dim=vec2i(textureDimensions(a));
  let q=clamp(vec2i(uv*vec2f(dim)),vec2i(0),dim-1);
  // An orthographic ray through the same tank used by the simulation.
  let mag=min(0.415,0.300*p.view.x);
  let ray=(2.0*uv.x-1.0)*p.view.x/mag*vec3f(0.932,0.0,-0.362)
    +(1.0-2.0*uv.y)/mag*vec3f(-0.157,0.901,-0.404)+vec3f(0.0,1.38,0.0);
  let front=vec3f(0.326,0.433,0.840);
  let hi=(vec3f(2.4,2.85,1.25)-ray)/front;
  let lo=(vec3f(-2.4,0.0,-1.25)-ray)/front;
  let entry=min(hi.x,min(hi.y,hi.z));
  let exit=max(lo.x,max(lo.y,lo.z));
  if(entry<exit){return vec4f(original,1.0);}
  let fluid=textureLoad(a,q,0).x;
  let d=max(fluid,0.5-entry/15.0);
  let solid=textureLoad(sceneDepth,xy,0);
  if(fluid>=0.999 || d>min(solid+0.00025,0.5-exit/15.0)){return vec4f(original,1.0);}
  let dx=vec2i(2,0);
  let dy=vec2i(0,2);
  let sx=derivative(textureLoad(a,max(vec2i(0),q-dx),0).x,d,textureLoad(a,min(dim-1,q+dx),0).x);
  let sy=derivative(textureLoad(a,max(vec2i(0),q-dy),0).x,d,textureLoad(a,min(dim-1,q+dy),0).x);
  let scale=min(0.415,0.300*p.view.x)*f32(dim.y)*15.0/4.0;
  let n=normalize(vec3f(sx*scale,-sy*scale,1.0));
  let t=textureSampleLevel(thickness,linearFilter,uv,0).r;
  let coverage=smoothstep(0.006,0.072,t);
  let shift=n.xy*vec2f(1.0/p.view.x,-1.0)*min(0.038,0.012+t*0.010);
  let refractedUV=clamp(uv-shift,vec2f(0.0),vec2f(1.0));
  let refPixel=clamp(vec2i(refractedUV*wh),vec2i(0),vec2i(wh)-1);
  let bent=textureSampleLevel(b,linearFilter,refractedUV,0).rgb;
  let transmitted=select(bent,original,textureLoad(sceneDepth,refPixel,0)+0.001<d);
  let transmittance=exp(-min(t,3.2)*vec3f(0.96,0.39,0.24));
  let body=transmitted*transmittance+vec3f(0.012,0.40,0.47)*(1.0-transmittance);
  let fresnel=0.025+0.54*pow(1.0-n.z,4.0);
  let refl=reflect(vec3f(0.0,0.0,-1.0),n);
  let sky=mix(vec3f(0.06,0.17,0.23),vec3f(0.55,0.81,0.91),smoothstep(-0.5,0.8,refl.y));
  let strip=exp(-pow((refl.y-0.54)*9.0,2.0))*smoothstep(-0.72,-0.45,refl.x)*(1.0-smoothstep(0.32,0.67,refl.x));
  let glint=pow(max(0.0,dot(n,normalize(vec3f(-0.27,0.52,0.81)))),55.0);
  let waterColor=mix(body,sky,fresnel)+vec3f(0.68,0.91,0.96)*(strip*0.25+glint*0.16);
  return vec4f(mix(original,waterColor,coverage),1.0);
}
`

async function start() {
  if (!navigator.gpu) throw new Error('این مرورگر WebGPU در دسترس ندارد. صفحه را با مرورگر سازگار روی localhost یا HTTPS باز کن.')
  const adapter = await navigator.gpu.requestAdapter()
  if (!adapter) throw new Error('مرورگر هیچ GPU سازگار با WebGPU پیدا نکرد.')
  const device = await adapter.requestDevice()
  const context = canvas.getContext('webgpu')
  if (!context) throw new Error('ساخت بوم WebGPU ممکن نشد.')
  const format = navigator.gpu.getPreferredCanvasFormat()
  context.configure({ device, format, alphaMode: 'opaque' })
  const u = usage(), positions = [], velocities = []
  const buffer = (size, flags) => device.createBuffer({ size, usage: flags })
  for (let i = 0; i < 2; i++) {
    positions.push(buffer(seed.byteLength, u.STORAGE | u.COPY_DST))
    velocities.push(buffer(seed.byteLength, u.STORAGE | u.COPY_DST))
  }
  const heads = buffer(GRID*4,u.STORAGE | u.COPY_DST)
  const next = buffer(N*4,u.STORAGE)
  const density = buffer(N*4,u.STORAGE)
  const uniform = buffer(64,u.UNIFORM | u.COPY_DST)
  const cs = device.createShaderModule({label:'SPH',code:compute})
  const mc = device.createShaderModule({label:'MLS-MPM',code:mpm})
  const rs = device.createShaderModule({label:'Tank',code:render})
  const fs = device.createShaderModule({label:'Water surface',code:surface})
  for (const module of [cs, mc, rs, fs]) {
    const diagnostics = (await module.getCompilationInfo()).messages.filter(m=>m.type==='error')
    if (diagnostics.length) throw new Error(diagnostics.map(m=>m.lineNum+': '+m.message).join('\n'))
  }
  const cl = device.createBindGroupLayout({entries:Array.from({length:8},(_,binding)=>({
    binding,visibility:GPUShaderStage.COMPUTE,buffer:{type:binding===6?'uniform':binding<2?'read-only-storage':'storage'}
  }))})
  const cpl=device.createPipelineLayout({bindGroupLayouts:[cl]})
  const kernel=entryPoint=>device.createComputePipelineAsync({layout:cpl,compute:{module:cs,entryPoint}})
  const [bin,measure,advance]=await Promise.all(['bin','measure','advance'].map(kernel))
  const makeGroup = (layout, buffers) => device.createBindGroup({
    layout,entries:buffers.map((buffer,binding)=>({binding,resource:{buffer}}))
  })
  const cg=[0,1].map(i=>makeGroup(cl,[positions[i],velocities[i],positions[1-i],heads,next,density,uniform,velocities[1-i]]))
  const gridNodes=28*18*17
  const mpmGrid=buffer(gridNodes*16,u.STORAGE | u.COPY_DST)
  const mpmAffine=buffer(N*48,u.STORAGE | u.COPY_DST)
  const ml=device.createBindGroupLayout({entries:Array.from({length:7},(_,binding)=>({
    binding,visibility:GPUShaderStage.COMPUTE,buffer:{type:binding===6?'uniform':binding<2?'read-only-storage':'storage'}
  }))})
  const mpl=device.createPipelineLayout({bindGroupLayouts:[ml]})
  const [scatter,gridStep,gather]=await Promise.all(['scatter','gridStep','gather'].map(entryPoint=>
    device.createComputePipelineAsync({layout:mpl,compute:{module:mc,entryPoint}})))
  const mg=[0,1].map(i=>makeGroup(ml,[positions[i],velocities[i],positions[1-i],velocities[1-i],mpmGrid,mpmAffine,uniform]))
  const rl=device.createBindGroupLayout({entries:[
    {binding:0,visibility:GPUShaderStage.VERTEX,buffer:{type:'read-only-storage'}},
    {binding:1,visibility:GPUShaderStage.VERTEX,buffer:{type:'uniform'}}
  ]})
  const rpl=device.createPipelineLayout({bindGroupLayouts:[rl]})
  const rg=positions.map(x=>makeGroup(rl,[x,uniform]))
  const depthStencil={format:'depth32float',depthWriteEnabled:true,depthCompare:'less'}
  const roomLayout={arrayStride:24,attributes:[{shaderLocation:0,offset:0,format:'float32x3'},{shaderLocation:1,offset:12,format:'float32x3'}]}
  const makeRender=(entryPoint,frag,topology,buffers=[])=>device.createRenderPipelineAsync({
    layout:rpl,vertex:{module:rs,entryPoint,buffers},fragment:{module:rs,entryPoint:frag,targets:[{format}]},
    primitive:{topology},depthStencil
  })
  const [particles,floor,lines]=await Promise.all([
    makeRender('blob','shade','triangle-list'),
    makeRender('tank','tile','triangle-list',[roomLayout]),
    makeRender('tank','wall','line-list',[roomLayout])
  ])
  const add={srcFactor:'one',dstFactor:'one',operation:'add'}
  const makeSplat=(entryPoint,target,hasDepth)=>device.createRenderPipelineAsync({
    label:entryPoint,layout:rpl,vertex:{module:rs,entryPoint:'splat'},
    fragment:{module:rs,entryPoint,targets:[target]},
    primitive:{topology:'triangle-list'},...(hasDepth?{depthStencil}:{})
  })
  const screenPass=(entryPoint,target)=>device.createRenderPipelineAsync({
    label:entryPoint,layout:'auto',vertex:{module:fs,entryPoint:'screen'},
    fragment:{module:fs,entryPoint,targets:[{format:target}]}
  })
  const [splatDepth,splatThickness,smoothX,smoothY,composite]=await Promise.all([
    makeSplat('frontDepth',{format:'r32float'},true),
    makeSplat('opticalDepth',{format:'rgba16float',blend:{color:add,alpha:add}},false),
    screenPass('smoothX','r32float'),screenPass('smoothY','r32float'),screenPass('water',format)
  ])
  const filter=device.createSampler({minFilter:'linear',magFilter:'linear'})
  const lx=-2.4,rx=2.4,z0=-1.25,z1=1.25,top=2.85
  const floorPoints=[[lx,0,z0],[rx,0,z0],[rx,0,z1],[lx,0,z0],[rx,0,z1],[lx,0,z1]]
  const room = floorPoints.flatMap(point=>[...point,.10,.21,.30])
  function line(a,b,color){room.push(...a,...color,...b,...color)}
  for (let x=lx;x<=rx+.001;x+=.4) line([x,.003,z0],[x,.003,z1],[.136,.275,.36])
  for (let z=z0;z<=z1+.001;z+=.25) line([lx,.003,z],[rx,.003,z],[.136,.275,.36])
  for (const y of [.007,top]) {
    const ring=[[lx,y,z0],[rx,y,z0],[rx,y,z1],[lx,y,z1]]
    for(let i=0;i<4;i++) line(ring[i],ring[(i+1)%4],[.32,.56,.68])
  }
  for(const x of [lx,rx]) for(const z of [z0,z1]) line([x,0,z],[x,top,z],[.32,.56,.68])
  const roomData=new Float32Array(room)
  const roomBuffer=buffer(roomData.byteLength,u.VERTEX | u.COPY_DST)
  device.queue.writeBuffer(roomBuffer,0,roomData)

  let targets, read=0, solver='mpm', paused=false, failed=false, animate=true, drag=false, resetRequested=false
  let prev=0, debt=0, elapsed=0, countFrames=0, tick=0, draws=0, statsTime=0
  let bx=.65, bz=0, bxGoal=bx, bzGoal=bz, raf=0, settling=false
  const by=.55, radius=.37, keys=new Set(), params=new Float32Array(16)
  const zero=new Float32Array(seed.length)
  const zeroAffine=new Float32Array(N*12)
  const solverControl=$('solver')
  solverControl.value=solver
  canvas.dataset.solver=solver
  solverControl.onchange=()=>{
    solver=solverControl.value==='mpm'?'mpm':'sph'
    canvas.dataset.solver=solver
    resetRequested=true
    status.textContent=solver==='sph'?'فعال: SPH روی GPU':'فعال: MLS-MPM روی GPU'
  }
  const mode=$('view')
  mode.value='surface'
  canvas.dataset.view='surface'
  mode.onchange=()=>{canvas.dataset.view=mode.value}
  for (const id of ['pause','reset','auto','solver','view']) $(id).disabled=false
  function reset() {
    for(let i=0;i<2;i++){
      device.queue.writeBuffer(positions[i],0,seed)
      device.queue.writeBuffer(velocities[i],0,zero)
    }
    device.queue.writeBuffer(mpmAffine,0,zeroAffine)
    bx=bxGoal=.65; bz=bzGoal=0; read=0; debt=0; elapsed=0; tick=0
    canvas.dataset.steps='0'
  }
  reset()
  function fail(message) {
    if (failed) return
    failed=true; cancelAnimationFrame(raf)
    canvas.dataset.state='error'; status.textContent=message
    for (const id of ['pause','reset','auto','solver','view']) $(id).disabled=true
  }
  device.addEventListener('uncapturederror',e=>fail('خطای WebGPU: '+e.error.message))
  device.lost.then(info=>fail('اتصال GPU قطع شد: '+info.message))
  const autoButton=$('auto')
  const setAuto = on => {animate=on; autoButton.setAttribute('aria-pressed',String(on))}
  setAuto(true)
  autoButton.onclick=()=>setAuto(!animate)
  $('reset').onclick=()=>{resetRequested=true}
  $('pause').onclick=()=>{
    paused=!paused; $('pause').textContent=paused?'ادامه':'مکث'
    $('pause').setAttribute('aria-pressed',String(paused)); canvas.dataset.paused=String(paused)
  }
  function aim(e) {
    const r=canvas.getBoundingClientRect()
    const aspect=canvas.width/canvas.height, sy=Math.min(.415,.300*aspect)
    const horizontal=((e.clientX-r.left)/r.width*2-1)*aspect/sy
    const vertical=(1-(e.clientY-r.top)/r.height*2)/sy- .901*(by-1.38)
    const determinant=.932*(-.404)-(-.362)*(-.157)
    bxGoal=clamp((-.404*horizontal+.362*vertical)/determinant,-1.92,1.92)
    bzGoal=clamp((.157*horizontal+.932*vertical)/determinant,-.80,.80)
  }
  canvas.onpointerdown=e=>{if(e.button!==0)return;drag=true;setAuto(false);canvas.setPointerCapture(e.pointerId);aim(e)}
  canvas.onpointermove=e=>{if(drag)aim(e)}
  canvas.onlostpointercapture=()=>{drag=false}
  canvas.onkeydown=e=>{if(!e.key.startsWith('Arrow'))return;e.preventDefault();setAuto(false);keys.add(e.key)}
  canvas.onkeyup=e=>keys.delete(e.key)
  canvas.onblur=()=>keys.clear()
  function resize() {
    const px=Math.min(1.6,devicePixelRatio||1)
    const w=Math.max(1, Math.min(2048,Math.round(canvas.clientWidth*px)))
    const h=Math.max(1, Math.min(1300,Math.round(canvas.clientHeight*px)))
    if(targets && w===canvas.width && h===canvas.height) return
    targets?.destroy()
    canvas.width=w; canvas.height=h
    const textures=[]
    const make=(label,format,size,sample=true)=>{
      const texture=device.createTexture({label,format,size,usage:GPUTextureUsage.RENDER_ATTACHMENT
        | (sample?GPUTextureUsage.TEXTURE_BINDING:0)})
      textures.push(texture)
      return texture.createView()
    }
    const fluidScale=Math.min(0.75,560/h)
    const half=[Math.max(1,Math.round(w*fluidScale)),Math.max(1,Math.round(h*fluidScale))]
    const color=make('Tank color',format,[w,h])
    const depth=make('Tank depth','depth32float',[w,h])
    const fluidDepth=make('Nearest particle','depth32float',half,false)
    const raw=make('Fluid depth','r32float',half)
    const tmp=make('Horizontal depth','r32float',half)
    const smooth=make('Smooth fluid depth','r32float',half)
    const thick=make('Fluid thickness','rgba16float',half)
    const group=(pipeline,entries)=>device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries})
    targets={color,depth,fluidDepth,raw,tmp,smooth,thick,
      destroy:()=>textures.forEach(texture=>texture.destroy()),
      horizontal:group(smoothX,[{binding:1,resource:raw}]),
      horizontalRefine:group(smoothX,[{binding:1,resource:smooth}]),
      vertical:group(smoothY,[{binding:1,resource:tmp}]),
      final:group(composite,[{binding:0,resource:{buffer:uniform}},{binding:1,resource:smooth},
        {binding:2,resource:color},{binding:3,resource:depth},{binding:4,resource:thick},{binding:5,resource:filter}])
    }
  }
  const background={r:.033,g:.072,b:.108,a:1}
  const empty={r:0,g:0,b:0,a:0}
  const far={r:1,g:1,b:1,a:1}
  function drawScene(enc,view,withParticles) {
    const pass=enc.beginRenderPass({
      colorAttachments:[{view,loadOp:'clear',storeOp:'store',clearValue:background}],
      depthStencilAttachment:{view:targets.depth,depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'store'}
    })
    pass.setBindGroup(0,rg[read]);pass.setVertexBuffer(0,roomBuffer)
    pass.setPipeline(floor);pass.draw(6)
    pass.setPipeline(lines);pass.draw(room.length/6-6,1,6)
    pass.setPipeline(particles)
    if(withParticles) pass.draw(6,N+1)
    else pass.draw(6,1,0,N)
    pass.end()
  }
  function renderPass(enc,view,clearValue,pipeline,group,count=0,depth) {
    const pass=enc.beginRenderPass({
      colorAttachments:[{view,loadOp:'clear',storeOp:'store',clearValue}],
      ...(depth?{depthStencilAttachment:{view:depth,depthLoadOp:'clear',depthClearValue:1,depthStoreOp:'discard'}}:{})
    })
    pass.setPipeline(pipeline);pass.setBindGroup(0,group)
    if(count)pass.draw(6,count)
    else pass.draw(3)
    pass.end()
  }
  function frame(time) {
    if(failed)return
    raf=requestAnimationFrame(frame)
    if(document.hidden){prev=0;debt=0;return}
    if(settling)return
    // Keep the queue bounded on a slow GPU rather than sending stale work.
    resize()
    const dt=prev?Math.min(.05,(time-prev)/1000):0; prev=time
    if(resetRequested){reset();resetRequested=false}
    const oldX=bx, oldZ=bz
    if(!paused) {
      elapsed+=dt
      if(animate){bxGoal=.10-1.65*Math.sin(elapsed*.92);bzGoal=.30*Math.sin(elapsed*1.6)}
      const axis=(a,b)=>Number(keys.has(a))-Number(keys.has(b))
      bxGoal=clamp(bxGoal+axis('ArrowRight','ArrowLeft')*2*dt,-1.92,1.92)
      bzGoal=clamp(bzGoal+axis('ArrowDown','ArrowUp')*2*dt,-.80,.80)
      bx+=clamp(bxGoal-bx,-3*dt,3*dt); bz+=clamp(bzGoal-bz,-3*dt,3*dt)
      debt=Math.min(debt+dt,STEP*4)
    }
    params.set([STEP,H,restDensity,0,bx,by,bz,radius,
      dt?(bx-oldX)/dt:0,0,dt?(bz-oldZ)/dt:0,0,canvas.width/canvas.height,0,0,0])
    device.queue.writeBuffer(uniform,0,params)
    const enc=device.createCommandEncoder()
    let steps=0
    while(!paused && debt>=STEP-1e-9 && steps<4) {
      const useMpm=solver==='mpm'
      enc.clearBuffer(useMpm?mpmGrid:heads)
      const pass=enc.beginComputePass()
      pass.setBindGroup(0,(useMpm?mg:cg)[read])
      for(const pipeline of useMpm?[scatter,gridStep,gather]:[bin,measure,advance]){
        pass.setPipeline(pipeline)
        pass.dispatchWorkgroups(pipeline===gridStep?Math.ceil(gridNodes/WG):groups)
      }
      pass.end();read=1-read;debt-=STEP;steps++;tick++
    }
    const output=context.getCurrentTexture().createView()
    if(mode.value==='particles') {
      drawScene(enc,output,true)
    } else {
      drawScene(enc,targets.color,false)
      renderPass(enc,targets.raw,far,splatDepth,rg[read],N,targets.fluidDepth)
      renderPass(enc,targets.thick,empty,splatThickness,rg[read],N)
      renderPass(enc,targets.tmp,far,smoothX,targets.horizontal)
      renderPass(enc,targets.smooth,far,smoothY,targets.vertical)
      renderPass(enc,targets.tmp,far,smoothX,targets.horizontalRefine)
      renderPass(enc,targets.smooth,far,smoothY,targets.vertical)
      renderPass(enc,output,background,composite,targets.final)
    }
    device.queue.submit([enc.finish()])
    canvas.dataset.steps=String(tick)
    draws++;countFrames++
    if(draws===1) {
      settling=true
      device.queue.onSubmittedWorkDone().then(()=>{
        settling=false
        if(failed)return
        canvas.dataset.state='ready';status.textContent=solver==='sph'?'فعال: SPH روی GPU':'فعال: MLS-MPM روی GPU'
      })
    } else if(draws % 3===0) {
      settling=true
      device.queue.onSubmittedWorkDone().then(()=>{settling=false},()=>fail('پردازش GPU کامل نشد.'))
    }
    if(!statsTime)statsTime=time
    if(time-statsTime>=600){
      $('stats').textContent=(solver==='sph'?'SPH':'MLS-MPM')+' · '+N+' particles · '+Math.round(countFrames*1000/(time-statsTime))+' FPS · '+tick+' simulation steps'
      statsTime=time;countFrames=0
    }
  }
  window.addEventListener('pagehide',e=>{
    if(e.persisted)return
    cancelAnimationFrame(raf);targets?.destroy();device.destroy()
  },{once:true})
  raf=requestAnimationFrame(frame)
}

start().catch(error=>{
  canvas.dataset.state='error'
  status.textContent=error instanceof Error?error.message:String(error)
  console.error(error)
})
