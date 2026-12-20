export const MPM_GRID = 28 * 18 * 17
const labGrid = {
  cell: 0.22,
  origin: [-2.84, -0.44, -1.69],
  lo: [-2.4, 0, -1.25],
  hi: [2.4, 2.85, 1.25],
  dims: [28, 18, 17],
}
const f3 = values => `vec3f(${values.map(x => x.toFixed(6)).join(',')})`
export const MAX_WATER_BODIES = 24
export const WATER_CONTACT_STRIDE = 32
export const PARAMS =
  'struct Params { sim: vec4f, ball: vec4f, ballVelocity: vec4f, view: vec4f, windOriginRange: vec4f, windAxisDepth: vec4f };'

// Game-only: sampled signed distance and inward normal for the irregular pond.
const bankShader = (bankSize, tuning, windGain) => /* wgsl */ `
@group(0) @binding(7) var<storage,read> banks: array<vec4f>;
const bankSize=vec2i(${bankSize.join(',')});
const contactGain=${tuning.gain.toFixed(5)};
fn bank(q: vec3f)->vec4f {
  let local=clamp((q.xz-lo.xz)/(hi.xz-lo.xz),vec2f(0),vec2f(1));
  let x=local*vec2f(bankSize-1);
  let a=vec2i(floor(x)); let b=min(a+1,bankSize-1); let f=fract(x);
  return mix(mix(banks[u32(a.x+bankSize.x*a.y)],banks[u32(b.x+bankSize.x*a.y)],f.x),
    mix(banks[u32(a.x+bankSize.x*b.y)],banks[u32(b.x+bankSize.x*b.y)],f.x),f.y);
}
fn keepInsideBank(q: vec3f)->vec3f {
  let b=bank(q); let limit=0.09;
  if(b.x>=limit){return q;}
  return q+vec3f(b.y,0,b.z)*min(0.65,limit-b.x);
}
fn bankVelocity(q:vec3f,v:vec3f)->vec3f {
  let b=bank(q);
  if(b.x>dx*0.55){return v;}
  let normal=vec3f(b.y,0,b.z);
  return v-min(0.0,dot(v,normal))*normal;
}
// First four vectors retain the capsule layout; nonzero box.w selects a rounded box.
struct BodyShape {
  a:vec4f, b:vec4f, previousA:vec4f, previousB:vec4f,
  rotation:vec4f, previousRotation:vec4f, box:vec4f, support:vec4f
};
@group(0) @binding(8) var<storage,read> bodies: array<BodyShape>;
struct BodyHit { normal:vec3f, velocity:vec3f, distance:f32 };
fn qrotate(q:vec4f,v:vec3f)->vec3f {
  let t=2.0*cross(q.xyz,v);
  return v+q.w*t+cross(q.xyz,t);
}
fn boxDistance(x:vec3f,b:vec3f)->f32 {
  let d=abs(x)-b;
  return length(max(d,vec3f(0)))+min(0.0,max(d.x,max(d.y,d.z)));
}
fn boxNormal(x:vec3f,b:vec3f)->vec3f {
  let d=abs(x)-b; let n=max(d,vec3f(0));
  let s=select(vec3f(-1),vec3f(1),x>=vec3f(0));
  if(dot(n,n)>1e-12){return normalize(n)*s;}
  if(d.x>=max(d.y,d.z)){return vec3f(s.x,0,0);}
  if(d.y>=d.z){return vec3f(0,s.y,0);}
  return vec3f(0,0,s.z);
}
fn boxHit(x:vec3f,body:BodyShape,best:BodyHit)->BodyHit {
  let base=body.previousA.xyz; let end=body.a.xyz;
  let q0=body.previousRotation; let q1=body.rotation;
  let travel=end-base;
  let f=segmentFraction(x,base,end);
  var local=vec3f(0); var q=q1;
  var gap=best.distance;
  var found=false;
  // Nearest translational pose plus end poses; sample intermediate rotation
  // for fast turning limbs whose corners sweep further than the body centre.
  let alignment=dot(q0,q1);
  let fastTurn=alignment<0.998;
  let unmoving=dot(travel,travel)<1e-8&&alignment>0.999999;
  let samples=select(select(3u,6u,fastTurn),1u,unmoving);
  for(var i=0u;i<samples;i++){
    var at=f;
    if(i>0u){at=select(f32(i-1u),f32(i-1u)*0.25,fastTurn);}
    let rot=normalize(mix(q0,q1,at));
    let pt=qrotate(vec4f(-rot.xyz,rot.w),x-mix(base,end,at));
    let d=boxDistance(pt,body.box.xyz)-body.a.w;
    if(d<gap){gap=d;local=pt;q=rot;found=true;}
  }
  if(!found){return best;}
  let n=boxNormal(local,body.box.xyz);
  let point=local-n*gap;
  let velocity=(end+qrotate(q1,point)-base-qrotate(q0,point))*p.sim.z;
  return BodyHit(qrotate(q,n),clamp(velocity,vec3f(-15),vec3f(15)),gap);
}
fn segmentFraction(x:vec3f,a:vec3f,b:vec3f)->f32 {
  let ab=b-a; return clamp(dot(x-a,ab)/max(dot(ab,ab),0.000001),0.0,1.0);
}
fn bodyHit(x:vec3f)->BodyHit {
  var hit=BodyHit(vec3f(0,1,0),vec3f(0),1e6);
  if(any(x<p.ballVelocity.xyz)||any(x>p.view.xyz)){return hit;}
  for(var i=0u;i<u32(p.sim.y);i++){
    let limb=bodies[i];
    let a=limb.a.xyz; let b=limb.b.xyz;
    let oldA=limb.previousA.xyz; let oldB=limb.previousB.xyz;
    let radius=limb.a.w;
    let band=max(radius,limb.box.w)+dx*(0.55+(contactGain-1.0)*0.24);
    let lower=min(min(a,b),min(oldA,oldB))-band;
    let upper=max(max(a,b),max(oldA,oldB))+band;
    if(any(x<lower)||any(x>upper)){continue;}
    if(limb.box.w>0.0){hit=boxHit(x,limb,hit);continue;}
    let u=segmentFraction(x,a,b);
    let limit=segmentFraction(x,oldA,oldB);
    let now=mix(a,b,u); let old=mix(oldA,oldB,u);
    let former=mix(oldA,oldB,limit); let current=mix(a,b,limit);
    let first=mix(old,now,segmentFraction(x,old,now));
    let second=mix(former,current,segmentFraction(x,former,current));
    let usePast=distance(x,second)<distance(x,first);
    let center=select(first,second,usePast);
    let velocity=select(now-old,current-former,usePast);
    let offset=x-center;
    let lengthToAxis=length(offset);
    let gap=lengthToAxis-radius;
    if(gap<hit.distance){
      let normal=select(vec3f(0,1,0),offset/max(1e-6,lengthToAxis),lengthToAxis>1e-6);
      hit=BodyHit(normal,clamp(velocity*p.sim.z,vec3f(-15),vec3f(15)),gap);
    }
  }
  return hit;
}
fn bounceBody(v:vec3f,n:vec3f,bodyVelocity:vec3f)->vec3f {
  let relative=v-bodyVelocity;
  return v-min(0.0,dot(relative,n))*n;
}
// Accelerate surface nodes along the stream and away from its axis.
fn windMomentum(x:vec3f,v:vec3f)->vec3f {
  let reach=p.windOriginRange.w;
  if(reach<=0.0){return v;}
  let axis=p.windAxisDepth.xyz;
  let offset=x-p.windOriginRange.xyz;
  let along=dot(offset,axis);
  if(along<0.0 || along>reach){return v;}
  let radial=offset-along*axis;
  let radius=1.2+along/9.0;
  let depth=p.windAxisDepth.w;
  let surface=smoothstep(depth-0.64,depth,x.y);
  let weight=surface*(1.0-smoothstep(0.12,1.0,length(radial)/radius));
  let flow=axis*4.5+vec3f(radial.x,0.0,radial.z)*(8.0/radius);
  return mix(v,flow,weight*min(1.0,${(24 * windGain).toFixed(4)}*p.sim.x));
}
fn bodyMomentum(x:vec3f,v:vec3f)->vec3f {
  let h=bodyHit(x);
  let moving=smoothstep(0.12,1.45,length(h.velocity));
  let extra=(contactGain-1.0)*moving;
  let reach=dx*(0.54+0.24*extra);
  if(h.distance>=reach){return v;}
  let n=h.normal;
  let w=1.0-smoothstep(0.0,reach,h.distance);
  let contact=bounceBody(v,n,h.velocity);
  let relative=h.velocity-v;
  let tangential=relative-n*dot(relative,n);
  // The extra pressure only exists while a moving limb advances into the
  // liquid. No acceleration when standing still and no imposed vertical jet.
  let approach=max(0.0,dot(h.velocity,n));
  let pressure=min(5.5,min(approach*1.30,max(0.0,dot(relative,n))))*extra*w;
  let drag=min(0.24,p.sim.x*(6.0+extra*4.0))*w;
  return mix(v,contact,w)+n*pressure+tangential*drag;
}
fn collideParticle(q:vec3f,v:vec3f)->mat2x3f {
  let h=bodyHit(q);
  if(h.distance>=0.0){return mat2x3f(q,v);}
  let n=h.normal;
  // A particle gets projected out of the actual swept solid, in metres.
  return mat2x3f(q+n*(0.008-h.distance),bounceBody(v,n,h.velocity));
}
`

export const makeMpmShader = (uniforms, count, game) =>
  uniforms +
  '\n' +
  [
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
    `const dx=${(game?.cell ?? labGrid.cell).toFixed(6)}; const fixedScale=16384.0;`,
    `const origin=${f3(game?.origin ?? labGrid.origin)};`,
    `const lo=${f3(game?.lo ?? labGrid.lo)}; const hi=${f3(game?.hi ?? labGrid.hi)};`,
    `const dims=vec3i(${(game?.dims ?? labGrid.dims).join(',')});`,
    ...(game ? [bankShader(game.bank, game.tuning, game.windGain ?? 1)] : []),
    'const gridCount= u32(dims.x*dims.y*dims.z);',
    'fn idx(c:vec3i)->u32 {return u32(c.x+dims.x*(c.y+dims.y*c.z));}',
    'fn valid(c:vec3i)->bool {return all(c>=vec3i(0))&&all(c<dims);}',
    'fn weights(f:vec3f)->array<vec3f,3>{',
    '  let a=vec3f(1.5)-f; let b=f-vec3f(1.0); let c=f-vec3f(0.5);',
    '  return array<vec3f,3>(0.5*a*a,vec3f(0.75)-b*b,0.5*c*c);',
    '}',
    ...(!game
      ? [
          'fn hit(x:vec3f,v:vec3f,radius:f32)->vec3f {',
          '  let d=x-p.ball.xyz; let lengthD=length(d);',
          '  if(lengthD>=radius){return v;}',
          '  var n=vec3f(0,1,0); if(lengthD>0.0001){n=d/lengthD;}',
          '  return v-min(0.0,dot(v-p.ballVelocity.xyz,n))*n;',
          '}',
        ]
      : []),
    '@compute @workgroup_size(64) fn scatter(@builtin(global_invocation_id) gid:vec3u){',
    '  let i=gid.x; if(i>=count){return;}',
    '  let xp=(pos[i].xyz-origin)/dx; let base=vec3i(floor(xp-vec3f(0.5)));',
    '  let f=xp-vec3f(base); let w=weights(f); let a=affine[i];',
    '  let j=clamp(pos[i].w,0.60,1.18);',
    '  // Isotropic liquid stress, with no tensile pressure at a free surface.',
    `  let stress=-p.sim.x*4.0/(dx*dx)*${game ? (game.tuning.stiffness ?? 32).toFixed(5) : '18.0'}*p.sim.w*p.sim.w*min(j-1.0,0.0);`,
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
    ...(game ? [`  v*=exp(-p.sim.x*${game.tuning.damping.toFixed(5)});`] : []),
    '  v.y-=9.81*p.sim.w*p.sim.w*p.sim.x;',
    game ? '  v=bodyMomentum(x,windMomentum(x,v));' : '  v=hit(x,v,p.ball.w+dx*0.36);',
    '  for(var a=0u;a<3u;a++){',
    '    if(x[a]<lo[a]+0.11){v[a]=max(v[a],0.0);}',
    '    if(x[a]>hi[a]-0.11){v[a]=min(v[a],0.0);}',
    '  }',
    ...(game ? ['  v=bankVelocity(x,v); if(x.y<0.17){v*=vec3f(0.989,1.0,0.989);}'] : []),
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
    ...(game
      ? ['  let contact=collideParticle(q,nv); q=keepInsideBank(contact[0]); nv=bankVelocity(q,contact[1]);']
      : [
          '  let radius=p.ball.w+0.055;',
          '  let center=p.ball.xyz; let delta=q-center; let distanceBall=length(delta);',
          '  if(distanceBall<radius){',
          '    nv=hit(q,nv,radius); var n=vec3f(0,1,0); if(distanceBall>0.0001){n=delta/distanceBall;}',
          '    q=center+radius*n;',
          '  }',
        ]),
    '  let bounded=clamp(q,lo+vec3f(0.055),hi-vec3f(0.055));',
    '  for(var k=0u;k<3u;k++){ if(q[k]!=bounded[k]){nv[k]=0.0;} }',
    '  let j=clamp(pos[i].w*(1.0+dt*(a.x+b.y+c.z)),0.60,1.18);',
    '  outPos[i]=vec4f(bounded,j); outVel[i]=vec4f(nv,0.0);',
    '}',
  ].join('\n')
