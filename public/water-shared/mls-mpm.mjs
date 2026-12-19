export const MPM_GRID = 28*18*17
export const BANK_GRID = [48,26]
export const MAX_WATER_BODIES = 24
export const PARAMS = 'struct Params { sim: vec4f, ball: vec4f, ballVelocity: vec4f, view: vec4f };'

// Game-only: sampled signed distance and inward normal for the irregular pond.
const BANKS = /* wgsl */ `
@group(0) @binding(7) var<storage,read> banks: array<vec4f>;
const bankSize=vec2i(${BANK_GRID[0]},${BANK_GRID[1]});
fn bank(q: vec3f)->vec4f {
  let local=clamp((q.xz+vec2f(2.4,1.25))/vec2f(4.8,2.5),vec2f(0),vec2f(1));
  let x=local*vec2f(bankSize-1);
  let a=vec2i(floor(x)); let b=min(a+1,bankSize-1); let f=fract(x);
  return mix(mix(banks[u32(a.x+bankSize.x*a.y)],banks[u32(b.x+bankSize.x*a.y)],f.x),
    mix(banks[u32(a.x+bankSize.x*b.y)],banks[u32(b.x+bankSize.x*b.y)],f.x),f.y);
}
fn keepInsideBank(q: vec3f)->vec3f {
  let b=bank(q); let limit=0.055;
  if(b.x>=limit){return q;}
  return q+vec3f(b.y,0,b.z)*min(0.65,limit-b.x);
}
fn bankVelocity(q:vec3f,v:vec3f)->vec3f {
  let b=bank(q);
  if(b.x>0.14){return v;}
  let normal=vec3f(b.y,0,b.z);
  return v-min(0.0,dot(v,normal))*normal;
}
struct BodyCapsule { a:vec4f, b:vec4f, previousA:vec4f, previousB:vec4f };
@group(0) @binding(8) var<storage,read> bodies: array<BodyCapsule>;
struct BodyHit { center:vec3f, radii:vec3f, velocity:vec3f, distance:f32 };
fn segmentFraction(x:vec3f,a:vec3f,b:vec3f)->f32 {
  let ab=b-a; return clamp(dot(x-a,ab)/max(dot(ab,ab),0.000001),0.0,1.0);
}
fn bodyHit(x:vec3f)->BodyHit {
  var hit=BodyHit(vec3f(0),vec3f(1),vec3f(0),4.0);
  for(var i=0u;i<u32(p.sim.y);i++){
    let limb=bodies[i];
    let a=limb.a.xyz; let b=limb.b.xyz;
    let oldA=limb.previousA.xyz; let oldB=limb.previousB.xyz;
    // A sub-grid limb still couples to nearby particles and grid nodes.
    let radii=max(vec3f(limb.a.w)/p.ball.xyz,vec3f(0.108,0.072,0.096));
    let band=radii*3.8;
    let lower=min(min(a,b),min(oldA,oldB))-band;
    let upper=max(max(a,b),max(oldA,oldB))+band;
    if(any(x<lower)||any(x>upper)){continue;}
    let u=segmentFraction(x/radii,a/radii,b/radii);
    let now=mix(a,b,u); let old=mix(oldA,oldB,u);
    let f=segmentFraction(x/radii,old/radii,now/radii);
    var center=mix(old,now,f);
    let oldU=segmentFraction(x/radii,oldA/radii,oldB/radii);
    let past=mix(oldA,oldB,oldU);
    if(length((x-past)/radii)<length((x-center)/radii)){center=past;}
    let dist=length((x-center)/radii);
    if(dist<hit.distance){hit=BodyHit(center,radii,clamp((now-old)*p.sim.z,vec3f(-10),vec3f(10)),dist);}
  }
  return hit;
}
fn bodyNormal(x:vec3f,h:BodyHit)->vec3f {
  return normalize((x-h.center)/(h.radii*h.radii)+vec3f(0.00001,0.0001,0.0));
}
fn bounceBody(v:vec3f,n:vec3f,bodyVelocity:vec3f)->vec3f {
  let relative=v-bodyVelocity;
  return v-min(0.0,dot(relative,n))*n;
}
fn bodyMomentum(x:vec3f,v:vec3f)->vec3f {
  let h=bodyHit(x);
  if(h.distance>=3.55){return v;}
  let n=bodyNormal(x,h);
  var result=v;
  if(h.distance<1.2){result=bounceBody(v,n,h.velocity);}
  let bodySpeed=length(h.velocity*p.ball.xyz);
  let descent=max(0.0,-h.velocity.y*p.ball.y);
  let approach=max(0.0,dot(h.velocity,n));
  let envelope=(1.0-smoothstep(0.85,3.55,h.distance))*smoothstep(0.15,0.8,h.distance);
  let drive=clamp(bodySpeed*0.075+descent*0.12,0.0,2.25)*envelope;
  let sideways=normalize(vec3f(n.x,0,n.z)+vec3f(0.0001,0,0));
  // A limb displaces mass, carries fluid tangentially, and ejects it outward/up
  // at the side of fast contacts. This changes real fluid momentum, not shading.
  let push=sideways*(10.0+min(descent,18.0))*drive;
  let lift=vec3f(0,drive*(49.0+min(descent,24.0)*2.7),0);
  return result+p.sim.x*(push+lift+h.velocity*drive*(1.6+approach));
}
fn collideParticle(q:vec3f,v:vec3f)->mat2x3f {
  let h=bodyHit(q);
  if(h.distance>=1.0){return mat2x3f(q,v);}
  let n=bodyNormal(q,h);
  let d=(q-h.center)/h.radii;
  let direction=normalize(d+vec3f(0.00001,0.0001,0.0));
  return mat2x3f(h.center+direction*h.radii*1.05,bounceBody(v,n,h.velocity));
}
`

export const makeMpmShader = (uniforms, count, banks = false) => uniforms + '\n' + [
'struct Affine { a: vec4f, b: vec4f, c: vec4f };',
'struct Node { m: atomic<i32>, x: atomic<i32>, y: atomic<i32>, z: atomic<i32> };',
'@group(0) @binding(0) var<storage,read> pos: array<vec4f>;',
'@group(0) @binding(1) var<storage,read> vel: array<vec4f>;',
'@group(0) @binding(2) var<storage,read_write> outPos: array<vec4f>;',
'@group(0) @binding(3) var<storage,read_write> outVel: array<vec4f>;',
'@group(0) @binding(4) var<storage,read_write> grid: array<Node>;',
'@group(0) @binding(5) var<storage,read_write> affine: array<Affine>;',
'@group(0) @binding(6) var<uniform> p: Params;',
'const count = ' + count + 'u;',
'const dx = 0.22; const fixedScale = 16384.0;',
'const origin = vec3f(-2.84,-0.44,-1.69);',
'const lo = vec3f(-2.4,0.0,-1.25); const hi = vec3f(2.4,2.85,1.25);',
'const dims = vec3i(28,18,17);',
...(banks?[BANKS]:[]),
'const gridCount= u32(dims.x*dims.y*dims.z);',
'fn idx(c:vec3i)->u32 {return u32(c.x+dims.x*(c.y+dims.y*c.z));}',
'fn valid(c:vec3i)->bool {return all(c>=vec3i(0))&&all(c<dims);}',
'fn weights(f:vec3f)->array<vec3f,3>{',
'  let a=vec3f(1.5)-f; let b=f-vec3f(1.0); let c=f-vec3f(0.5);',
'  return array<vec3f,3>(0.5*a*a,vec3f(0.75)-b*b,0.5*c*c);',
'}',
...(!banks?[
'fn hit(x:vec3f,v:vec3f,radius:f32)->vec3f {',
'  let d=x-p.ball.xyz; let lengthD=length(d);',
'  if(lengthD>=radius){return v;}',
'  var n=vec3f(0,1,0); if(lengthD>0.0001){n=d/lengthD;}',
'  return v-min(0.0,dot(v-p.ballVelocity.xyz,n))*n;',
'}'
]:[]),
'@compute @workgroup_size(64) fn scatter(@builtin(global_invocation_id) gid:vec3u){',
'  let i=gid.x; if(i>=count){return;}',
'  let xp=(pos[i].xyz-origin)/dx; let base=vec3i(floor(xp-vec3f(0.5)));',
'  let f=xp-vec3f(base); let w=weights(f); let a=affine[i];',
'  let j=clamp(pos[i].w,0.60,1.18);',
'  // Isotropic liquid stress, with no tensile pressure at a free surface.',
'  let stress=-p.sim.x*4.0/(dx*dx)*18.0*p.sim.w*p.sim.w*min(j-1.0,0.0);',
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
'  v.y-=9.81*p.sim.w*p.sim.w*p.sim.x;',
banks?'  v=bodyMomentum(x,v);':'  v=hit(x,v,p.ball.w+dx*0.36);',
'  for(var a=0u;a<3u;a++){',
'    if(x[a]<lo[a]+0.11){v[a]=max(v[a],0.0);}',
'    if(x[a]>hi[a]-0.11){v[a]=min(v[a],0.0);}',
'  }',
...(banks?['  v=bankVelocity(x,v);']:[]),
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
'  let dt=p.sim.x; var q=pos[i].xyz+nv*dt;',
...(banks?[
'  let contact=collideParticle(q,nv); q=keepInsideBank(contact[0]); nv=bankVelocity(q,contact[1]);'
]:[
'  let radius=p.ball.w+0.055;',
'  let center=p.ball.xyz; let delta=q-center; let distanceBall=length(delta);',
'  if(distanceBall<radius){',
'    nv=hit(q,nv,radius); var n=vec3f(0,1,0); if(distanceBall>0.0001){n=delta/distanceBall;}',
'    q=center+radius*n;',
'  }'
]),
'  let bounded=clamp(q,lo+vec3f(0.055),hi-vec3f(0.055));',
'  for(var k=0u;k<3u;k++){ if(q[k]!=bounded[k]){nv[k]=0.0;} }',
'  let j=clamp(pos[i].w*(1.0+dt*(a.x+b.y+c.z)),0.60,1.18);',
'  outPos[i]=vec4f(bounded,j); outVel[i]=vec4f(nv,0.0);',
'}'
].join('\n')
