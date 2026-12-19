import {BANK_GRID, MPM_GRID, PARAMS, makeMpmShader} from './mls-mpm.mjs'
import {fieldSize, fieldOrigin, fieldSpacing, densityRange, buildField, packFieldBytes} from './fluid-field.mjs'

export {BANK_GRID, fieldSize, fieldOrigin, fieldSpacing, densityRange}
const STEP = 1 / 120
const WAVE_RATE = 1.25
const BYTES = fieldSize.reduce((a,b)=>a*b,1)
const PADDED_BYTES = Math.ceil(BYTES/4)*4

export async function createPond(seed, bank, onDensity, onLost) {
  const adapter=await navigator.gpu?.requestAdapter()
  if(!adapter) return null
  const device=await adapter.requestDevice()
  const u=GPUBufferUsage, count=seed.length/4
  const create=(size,usage)=>device.createBuffer({size,usage})
  const positions=[0,1].map(()=>create(seed.byteLength,u.STORAGE|u.COPY_DST))
  const velocities=[0,1].map(()=>create(seed.byteLength,u.STORAGE|u.COPY_DST))
  const affine=create(count*48,u.STORAGE|u.COPY_DST)
  const mpmGrid=create(MPM_GRID*16,u.STORAGE|u.COPY_DST)
  const bankBuffer=create(bank.byteLength,u.STORAGE|u.COPY_DST)
  const densityGrid=create(BYTES*4,u.STORAGE|u.COPY_DST)
  const packed=create(PADDED_BYTES,u.STORAGE|u.COPY_SRC)
  const staging=create(PADDED_BYTES,u.COPY_DST|u.MAP_READ)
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
    const layout=device.createBindGroupLayout({entries:Array.from({length:8},(_,binding)=>({
      binding,visibility:GPUShaderStage.COMPUTE,
      buffer:{type:binding===6?'uniform':binding<2||binding===7?'read-only-storage':'storage'}
    }))})
    const mpmLayout=device.createPipelineLayout({bindGroupLayouts:[layout]})
    const kernel=(module,entryPoint,layout='auto')=>device.createComputePipelineAsync({label:entryPoint,layout,compute:{module,entryPoint}})
    const [scatter,gridStep,gather,deposit,pack]=await Promise.all([
      ...['scatter','gridStep','gather'].map(name=>kernel(mpm,name,mpmLayout)),
      kernel(field,'deposit'),kernel(bytes,'packBytes')
    ])
    if(disposed) throw new Error('Pond GPU initialization interrupted')
    const group=(layout,buffers)=>device.createBindGroup({layout,entries:buffers.map((buffer,binding)=>({binding,resource:{buffer}}))})
    const simGroups=[0,1].map(i=>group(layout,[positions[i],velocities[i],
      positions[1-i],velocities[1-i],mpmGrid,affine,uniform,bankBuffer]))
    const depositGroups=positions.map(p=>group(deposit.getBindGroupLayout(0),[p,densityGrid]))
    const packGroup=group(pack.getBindGroupLayout(0),[densityGrid,packed])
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
    function advance(delta, current, previous, velocity, radius, capsuleHeight, uploadHz) {
      if(disposed)return
      debt=Math.min(debt+delta,STEP*4)
      since+=delta
      if(busy)return
      const steps=Math.min(4,Math.floor((debt+1e-9)/STEP))
      const publish=since>=1/uploadHz-1e-6
      if(!steps&&!publish)return
      debt=Math.max(0,debt-steps*STEP)
      params.set([STEP,0,0,WAVE_RATE,current.x,current.y,current.z,radius,
        velocity.x,velocity.y,velocity.z,capsuleHeight,previous.x,previous.y,previous.z,0])
      device.queue.writeBuffer(uniform,0,params)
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
      }
      const version=generation
      busy=true
      device.queue.submit([enc.finish()])
      if(publish){
        staging.mapAsync(GPUMapMode.READ).then(()=>{
          try {
            if(!disposed&&version===generation)onDensity(new Uint8Array(staging.getMappedRange(),0,BYTES))
          } finally {
            staging.unmap()
            busy=false
          }
        }).catch(fault)
      }else device.queue.onSubmittedWorkDone().then(()=>{busy=false},fault)
    }
    ready=true
    return {advance,reset,dispose:destroy}
  } catch(error) {
    destroy()
    throw error
  }
}
