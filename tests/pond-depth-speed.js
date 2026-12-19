// Run with Playwright on the Vite game origin. Check exact preset configuration
// and real GPU tick advancement rather than the on-screen water shader.
async page => page.evaluate(async()=>{
 const m=await import('/water-shared/pond-compute.mjs');
 const old=m.pondLayout(2.5,2.5,m.SHALLOW_DEPTH), next=m.pondLayout(2.5,2.5);
 const inside=(x,z)=>x*x+z*z<2;
 const seedOld=m.seedPond(old,inside),seed=m.seedPond(next,inside);
 if(next.depth!==old.depth*2||seed.length!==seedOld.length*2)throw Error('depth/sample count did not double');
 const [w,h]=next.bank;
 const banks=new Float32Array(w*h*4);
 for(let i=0;i<w*h;i++)banks[i*4]=1;
 async function count(speed){
   let done,failed;
   const solver=await m.createPond(seed,banks,()=>done(),error=>failed(error),true,next,speed);
   if(!solver)throw Error('No WebGPU device');
   try {
     for(let i=0;i<10;i++)await new Promise((resolve,reject)=>{
       const timer=setTimeout(()=>reject(Error('GPU timed out')),4000);
       done=()=>{clearTimeout(timer);resolve()};
       failed=e=>{clearTimeout(timer);reject(e)};
       if(!solver.advance(1/30,new Float32Array(0),0,1/30,30))failed(Error('No fixed steps scheduled'));
     });
     return solver.ticks;
   }finally{solver.dispose()}
 }
 const reference=await count(1), faster=await count(m.POND_SPEED);
 if(faster!==reference*2)throw Error(JSON.stringify({reference,faster}));
 return {depth:[old.depth,next.depth],samples:[seedOld.length/4,seed.length/4],ticks:[reference,faster],speed:m.POND_SPEED};
})
