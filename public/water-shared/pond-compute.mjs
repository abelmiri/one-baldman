import {BANK_GRID, MPM_GRID, MAX_WATER_BODIES, PARAMS, makeMpmShader} from './mls-mpm.mjs'
import {fieldSize, fieldOrigin, fieldSpacing, densityRange, buildField, packFieldBytes} from './fluid-field.mjs'

export {BANK_GRID, MAX_WATER_BODIES, fieldSize, fieldOrigin, fieldSpacing, densityRange}
const STEP = 1 / 120
const WAVE_RATE = 1.25
const BYTES = fieldSize.reduce((a,b)=>a*b,1)
const PADDED_BYTES = Math.ceil(BYTES/4)*4

const SPRAY_MAX=160
const sprayCode=/* wgsl */ `
struct Splash { count:atomic<u32>, reserved:vec3u, entries:array<vec4f> };
@group(0) @binding(0) var<storage,read> positions:array<vec4f>;
@group(0) @binding(1) var<storage,read> velocities:array<vec4f>;
@group(0) @binding(2) var<storage,read_write> splash:Splash;
@compute @workgroup_size(64) fn activeDroplets(@builtin(global_invocation_id) gid:vec3u) {
  let i=gid.x;
  if(i>=arrayLength(&positions)){return;}
  let pt=positions[i]; let v=velocities[i];
  if(pt.y<0.255||(v.y<0.55&&pt.y<0.49)){return;}
  let slot=atomicAdd(&splash.count,1u);
  if(slot<${SPRAY_MAX}u){splash.entries[slot]=vec4f(pt.xyz,clamp(0.6+length(v.xyz)*0.2,0.6,1.8));}
}
`;

export async function createPond(seed, bank, onDensity, onLost, showParticles=false) {
  const adapter=await navigator.gpu?.requestAdapter()
  if(!adapter) return null
  const device=await adapter.requestDevice()
  const u=GPUBufferUsage, count=seed.length/4
  const create=(size,usage)=>device.createBuffer({size,usage})
  const positions=[0,1].map(()=>create(seed.byteLength,u.STORAGE|u.COPY_DST|(showParticles?u.COPY_SRC:0)))
  const velocities=[0,1].map(()=>create(seed.byteLength,u.STORAGE|u.COPY_DST))
  const affine=create(count*48,u.STORAGE|u.COPY_DST)
  const mpmGrid=create(MPM_GRID*16,u.STORAGE|u.COPY_DST)
  const bankBuffer=create(bank.byteLength,u.STORAGE|u.COPY_DST)
  const densityGrid=create(BYTES*4,u.STORAGE|u.COPY_DST)
  const packed=create(PADDED_BYTES,u.STORAGE|u.COPY_SRC)
  // The first 32 bytes of Sprite data are header/padding (vec3u alignment).
  const HEADER=32
  const sprayBytes=HEADER+SPRAY_MAX*16
  const spray=showParticles?null:create(sprayBytes,u.STORAGE|u.COPY_DST|u.COPY_SRC)
  const staging=create(PADDED_BYTES+(showParticles?seed.byteLength:sprayBytes),u.COPY_DST|u.MAP_READ)
  const bodyBuffer=create(MAX_WATER_BODIES*64,u.STORAGE|u.COPY_DST)
  const uniform=create(64,u.UNIFORM|u.COPY_DST)
  const params=new Float32Array(16)
  const zeros=new Float32Array(seed.length)
  const zeroAffine=new Float32Array(count*12)
  let disposed=false, ready=false, busy=false, read=0, generation=0, debt=0, since=1
  const destroy=()=>{if(!disposed){disposed=true;device.destroy()}}
  function fault(error) {
    if(disposed)return
    destroy()
    onLost(error)
  }
  device.addEventListener('uncapturederror',event=>fault(event.error))
  device.lost.then(info=>{if(ready)fault(new Error(info.message||'WebGPU device lost'))})
  try {
    device.queue.writeBuffer(bankBuffer,0,bank)
    const mpm=device.createShaderModule({label:'Park pond MLS-MPM',code:makeMpmShader(PARAMS,count,true)})
    const field=device.createShaderModule({label:'Park pond density',code:buildField})
    const bytes=device.createShaderModule({label:'Park pond density bridge',code:packFieldBytes})
    const layout=device.createBindGroupLayout({entries:Array.from({length:9},(_,binding)=>({
      binding,visibility:GPUShaderStage.COMPUTE,
      buffer:{type:binding===6?'uniform':binding<2||binding>=7?'read-only-storage':'storage'}
    }))})
    const mpmLayout=device.createPipelineLayout({bindGroupLayouts:[layout]})
    const kernel=(module,entryPoint,layout='auto')=>device.createComputePipelineAsync({label:entryPoint,layout,compute:{module,entryPoint}})
    const sprayModule=spray?device.createShaderModule({label:"Pond droplets from real particles",code:sprayCode}):null
    const [scatter,gridStep,gather,deposit,pack,splash]=await Promise.all([
      ...['scatter','gridStep','gather'].map(name=>kernel(mpm,name,mpmLayout)),
      kernel(field,'deposit'),kernel(bytes,'packBytes'),sprayModule?kernel(sprayModule,'activeDroplets'):null
    ])
    if(disposed) throw new Error('Pond GPU initialization interrupted')
    const group=(layout,buffers)=>device.createBindGroup({layout,entries:buffers.map((buffer,binding)=>({binding,resource:{buffer}}))})
    const simGroups=[0,1].map(i=>group(layout,[positions[i],velocities[i],
      positions[1-i],velocities[1-i],mpmGrid,affine,uniform,bankBuffer,bodyBuffer]))
    const depositGroups=positions.map(p=>group(deposit.getBindGroupLayout(0),[p,densityGrid]))
    const packGroup=group(pack.getBindGroupLayout(0),[densityGrid,packed])
    const sprayGroups=splash?positions.map((pos,i)=>group(splash.getBindGroupLayout(0),[pos,velocities[i],spray])):null
    const groups=Math.ceil(count/64)
    function reset() {
      if(disposed)return
      generation++
      read=0;debt=0;since=1
      for(let i=0;i<2;i++){
        device.queue.writeBuffer(positions[i],0,seed)
        device.queue.writeBuffer(velocities[i],0,zeros)
      }
      device.queue.writeBuffer(affine,0,zeroAffine)
    }
    reset()
    function advance(delta, capsules, bodyCount, sampleDelta, worldScale, uploadHz) {
      if(disposed)return false
      debt=Math.min(debt+delta,STEP*4)
      since+=delta
      if(busy)return false
      const steps=Math.min(4,Math.floor((debt+1e-9)/STEP))
      const publish=since>=1/uploadHz-1e-6
      if(!steps&&!publish)return false
      debt=Math.max(0,debt-steps*STEP)
      params.set([STEP,bodyCount,1/Math.max(STEP,sampleDelta),WAVE_RATE,worldScale.x,worldScale.y,worldScale.z,0])
      device.queue.writeBuffer(uniform,0,params)
      if(bodyCount)device.queue.writeBuffer(bodyBuffer,0,capsules,0,bodyCount*16)
      const enc=device.createCommandEncoder()
      for(let step=0;step<steps;step++){
        enc.clearBuffer(mpmGrid)
        const pass=enc.beginComputePass()
        pass.setBindGroup(0,simGroups[read])
        pass.setPipeline(scatter);pass.dispatchWorkgroups(groups)
        pass.setPipeline(gridStep);pass.dispatchWorkgroups(Math.ceil(MPM_GRID/64))
        pass.setPipeline(gather);pass.dispatchWorkgroups(groups)
        pass.end()
        read=1-read
      }
      if(publish){
        since%=1/uploadHz
        enc.clearBuffer(densityGrid)
        const run=(pipeline,bind,n)=>{
          const pass=enc.beginComputePass()
          pass.setPipeline(pipeline);pass.setBindGroup(0,bind);pass.dispatchWorkgroups(n);pass.end()
        }
        run(deposit,depositGroups[read],groups)
        run(pack,packGroup,Math.ceil(PADDED_BYTES/256))
        enc.copyBufferToBuffer(packed,0,staging,0,PADDED_BYTES)
        if(showParticles){
          enc.copyBufferToBuffer(positions[read],0,staging,PADDED_BYTES,seed.byteLength)
        }else{
          enc.clearBuffer(spray)
          run(splash,sprayGroups[read],groups)
          enc.copyBufferToBuffer(spray,0,staging,PADDED_BYTES,sprayBytes)
        }
      }
      const version=generation
      busy=true
      device.queue.submit([enc.finish()])
      if(publish){
        staging.mapAsync(GPUMapMode.READ).then(()=>{
          try {
            if(!disposed&&version===generation){
              const mapped=staging.getMappedRange()
              const density=new Uint8Array(mapped,0,BYTES)
              const n=showParticles?count:Math.min(SPRAY_MAX,new Uint32Array(mapped,PADDED_BYTES,1)[0])
              const points=new Float32Array(mapped,PADDED_BYTES+(showParticles?0:HEADER),n*4)
              onDensity(density,points)
            }
          } finally {
            staging.unmap()
            busy=false
          }
        }).catch(fault)
      }else device.queue.onSubmittedWorkDone().then(()=>{busy=false},fault)
      return steps>0
    }
    ready=true
    return {advance,reset,dispose:destroy}
  } catch(error) {
    destroy()
    throw error
  }
}
