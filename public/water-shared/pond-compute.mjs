import { MAX_WATER_BODIES, WATER_CONTACT_STRIDE, PARAMS, makeMpmShader } from './mls-mpm.mjs'
import { densityRange, makeFieldShader, makeSurfaceShader, makeFieldPackShader } from './fluid-field.mjs'

export { MAX_WATER_BODIES, WATER_CONTACT_STRIDE, densityRange }
export const SHALLOW_DEPTH = 0.56
export const POND_DEPTH = SHALLOW_DEPTH * 2
export const POND_SPEED = 2
export const POND_SURFACE_HZ = 120
export const CONTACT_TUNING = Object.freeze({ gain: 2.25, damping: 1.4, stiffness: 52 })
export const SURFACE_TUNING = Object.freeze({ speed: 4.55, damping: 4.02, spring: 4.8, gain: 12.4 })
// The physics clock and texture publication are independent. Keep the
// contact sweeps and the 2× wave clock at three MLS passes per 60 Hz frame instead of four.
export const POND_SIMULATION_HZ = 90
const STEP = 1 / POND_SIMULATION_HZ
const MAX_STEPS = 6
const MAX_IN_FLIGHT = 3
const WAVE_RATE = 1.12

// All solver and rendering coordinates are game metres. The rectangular grid
// encloses the pond; the sampled bank clips it to the irregular outline.
export function pondLayout(
  halfX,
  halfZ,
  depth = POND_DEPTH,
  tuning = CONTACT_TUNING,
  wave = SURFACE_TUNING,
  windGain = 1,
) {
  const lo = [-halfX, 0, -halfZ],
    hi = [halfX, Math.max(3, depth + 2.25), halfZ]
  const cell = 0.48,
    spacing = 0.34
  const span = hi.map((x, i) => x - lo[i])
  return {
    lo,
    hi,
    depth,
    cell,
    tuning,
    wave,
    windGain,
    origin: lo.map(x => x - cell * 2),
    dims: span.map(x => Math.ceil(x / cell) + 5),
    bank: [Math.ceil(span[0] / 0.32) + 1, Math.ceil(span[2] / 0.32) + 1],
    field: {
      size: span.map(x => Math.ceil(x / spacing) + 5),
      origin: lo.map(x => x - spacing * 2),
      spacing,
      support: 0.7,
    },
  }
}

// The same per-layer spacing is used at both depths; deeper water has more
// material samples, not larger particles or a vertically stretched mesh.
export function seedPond(layout, inside) {
  const particles = []
  const spacing = 0.39,
    layer = 0.28
  const columns = Math.round(layout.depth / layer)
  let row = 0
  for (let y = 0; y < columns; y++)
    for (let z = layout.lo[2]; z < layout.hi[2]; z += spacing * 0.9) {
      for (let x = layout.lo[0]; x < layout.hi[0]; x += spacing) {
        const a = x + ((row + y) % 2) * spacing * 0.5,
          b = z + (y % 2) * spacing * 0.23
        if (inside(a, b)) particles.push(a, 0.17 + y * layer, b, 1)
      }
      row++
    }
  return new Float32Array(particles)
}

const SPRAY_MAX = 160
const sprayCode = ({ depth, field }) =>
  PARAMS +
  '\n' +
  /* wgsl */ `
struct Droplet { position:vec4f, velocity:vec4f };
struct Splash { count:atomic<u32>, reserved:vec3u, entries:array<Droplet> };
@group(0) @binding(0) var<storage,read> positions:array<vec4f>;
@group(0) @binding(1) var<storage,read> velocities:array<vec4f>;
@group(0) @binding(2) var<storage,read_write> splash:Splash;
@group(0) @binding(3) var<uniform> p:Params;
@group(0) @binding(4) var<storage,read> density:array<u32>;
const fieldSize=vec3i(${field.size.join(',')});
const source=vec3f(${field.origin.map(x => x.toFixed(5)).join(',')});
const cell=${field.spacing.toFixed(5)};
fn mass(x:i32,y:i32,z:i32)->f32 {
  return f32(density[u32(x+fieldSize.x*(y+fieldSize.y*z))])/8192.0;
}
fn layerDensity(a:vec3i,b:vec3i,weight:vec3f,y:i32)->f32 {
  return mix(mix(mass(a.x,y,a.z),mass(b.x,y,a.z),weight.x),
    mix(mass(a.x,y,b.z),mass(b.x,y,b.z),weight.x),weight.z);
}
fn surfaceAt(x:vec3f)->f32 {
  let q=clamp((x-source)/cell,vec3f(0),vec3f(fieldSize-1));
  let a=vec3i(floor(q)); let b=min(a+1,fieldSize-1);
  let f=fract(q);
  var previous=layerDensity(a,b,f,a.y);
  for(var j=a.y+1;j<=min(a.y+4,fieldSize.y-1);j++){
    let next=layerDensity(a,b,f,j);
    if(previous>=1.70&&next<1.70){
      let k=clamp((previous-1.70)/max(0.0001,previous-next),0.0,1.0);
      return max(x.y,source.y+(f32(j-1)+k)*cell);
    }
    previous=next;
  }
  return x.y;
}
@compute @workgroup_size(64) fn activeDroplets(@builtin(global_invocation_id) gid:vec3u) {
  let i=gid.x;
  if(i>=arrayLength(&positions)||p.sim.y==0.0){return;}
  let pt=positions[i]; let v=velocities[i];
  if(pt.y<${(depth * 0.6).toFixed(4)}||v.y<0.47){return;}
  if(any(pt.xz<p.ballVelocity.xz-vec2f(0.80))||any(pt.xz>p.view.xz+vec2f(0.80))){return;}
  let top=surfaceAt(pt.xyz);
  // Only break off droplets from rising particles close to the water-air
  // interface, not from fluid churn below the visible surface.
  if(top-pt.y>0.52){return;}
  let slot=atomicAdd(&splash.count,1u);
  if(slot<${SPRAY_MAX}u){splash.entries[slot]=Droplet(vec4f(pt.x,top,pt.z,1.0),vec4f(v.xyz,p.ball.w));}
}
`

export async function createPond(
  seed,
  bank,
  onDensity,
  onLost,
  showParticles,
  layout,
  speed = POND_SPEED,
  ocean = false,
  surfacePressure = ocean,
) {
  const BYTES = layout.field.size.reduce((a, b) => a * b, 1)
  const PADDED_BYTES = Math.ceil(BYTES / 4) * 4
  const nodes = layout.dims.reduce((a, b) => a * b, 1)
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter) return null
  const device = await adapter.requestDevice()
  const u = GPUBufferUsage,
    count = seed.length / 4
  const create = (size, usage) => device.createBuffer({ size, usage })
  const positions = [0, 1].map(() => create(seed.byteLength, u.STORAGE | u.COPY_DST | (showParticles ? u.COPY_SRC : 0)))
  const velocities = [0, 1].map(() => create(seed.byteLength, u.STORAGE | u.COPY_DST))
  const affine = create(count * 48, u.STORAGE | u.COPY_DST)
  const mpmGrid = create(nodes * 16, u.STORAGE | u.COPY_DST)
  const bankBuffer = create(bank.byteLength, u.STORAGE | u.COPY_DST)
  const densityGrid = create(BYTES * 4, u.STORAGE | u.COPY_DST)
  const columns = layout.field.size[0] * layout.field.size[2]
  const waves = [0, 1].map(() => create(columns * 16, u.STORAGE))
  let surfaceRead = 0,
    surfaceTick = -1,
    shiftX = 0,
    shiftZ = 0
  const packed = create(PADDED_BYTES, u.STORAGE | u.COPY_SRC)
  // The first 32 bytes of Sprite data are header/padding (vec3u alignment).
  const HEADER = 32
  const sprayBytes = HEADER + SPRAY_MAX * 32
  const spray = showParticles ? null : create(sprayBytes, u.STORAGE | u.COPY_DST | u.COPY_SRC)
  const staging = Array.from({ length: MAX_IN_FLIGHT + 1 }, () => ({
    buffer: create(PADDED_BYTES + (showParticles ? seed.byteLength : sprayBytes), u.COPY_DST | u.MAP_READ),
    busy: false,
  }))
  const bodyBuffer = create(MAX_WATER_BODIES * WATER_CONTACT_STRIDE * 4, u.STORAGE | u.COPY_DST)
  const legacyContacts = new Float32Array(MAX_WATER_BODIES * WATER_CONTACT_STRIDE)
  const uniform = create(96, u.UNIFORM | u.COPY_DST)
  const params = new Float32Array(24)
  const zeros = new Float32Array(seed.length)
  const zeroAffine = new Float32Array(count * 12)
  let disposed = false,
    ready = false,
    inFlight = 0,
    read = 0,
    generation = 0,
    debt = 0,
    since = 1,
    sinceSpray = 1,
    ticks = 0
  let nextSerial = 0,
    delivered = 0
  const destroy = () => {
    if (!disposed) {
      disposed = true
      device.destroy()
    }
  }
  function fault(error) {
    if (disposed) return
    destroy()
    onLost(error)
  }
  device.addEventListener('uncapturederror', event => fault(event.error))
  device.lost.then(info => {
    if (ready) fault(new Error(info.message || 'WebGPU device lost'))
  })
  try {
    device.queue.writeBuffer(bankBuffer, 0, bank)
    const mpm = device.createShaderModule({ label: 'Park pond MLS-MPM', code: makeMpmShader(PARAMS, count, layout) })
    const field = device.createShaderModule({ label: 'Park pond density', code: makeFieldShader(layout.field) })
    const surface = device.createShaderModule({
      label: 'Free surface waves',
      code: makeSurfaceShader(layout, surfacePressure),
    })
    const bytes = device.createShaderModule({
      label: 'Park pond density bridge',
      code: makeFieldPackShader(layout, ocean),
    })
    const simLayout = device.createBindGroupLayout({
      entries: Array.from({ length: 9 }, (_, binding) => ({
        binding,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type: binding === 6 ? 'uniform' : binding < 2 || binding >= 7 ? 'read-only-storage' : 'storage' },
      })),
    })
    const mpmLayout = device.createPipelineLayout({ bindGroupLayouts: [simLayout] })
    const kernel = (module, entryPoint, layout = 'auto') =>
      device.createComputePipelineAsync({ label: entryPoint, layout, compute: { module, entryPoint } })
    const sprayModule = spray
      ? device.createShaderModule({ label: 'Pond droplets from real particles', code: sprayCode(layout) })
      : null
    const [scatter, gridStep, gather, deposit, propagate, pack, splash] = await Promise.all([
      ...['scatter', 'gridStep', 'gather'].map(name => kernel(mpm, name, mpmLayout)),
      kernel(field, 'deposit'),
      kernel(surface, 'propagate'),
      kernel(bytes, 'packBytes'),
      sprayModule ? kernel(sprayModule, 'activeDroplets') : null,
    ])
    if (disposed) throw new Error('Pond GPU initialization interrupted')
    const group = (layout, buffers) =>
      device.createBindGroup({ layout, entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) })
    const simGroups = [0, 1].map(i =>
      group(simLayout, [
        positions[i],
        velocities[i],
        positions[1 - i],
        velocities[1 - i],
        mpmGrid,
        affine,
        uniform,
        bankBuffer,
        bodyBuffer,
      ]),
    )
    const depositGroups = positions.map(p => group(deposit.getBindGroupLayout(0), [p, densityGrid]))
    const surfaceGroups = waves.map((src, i) =>
      group(propagate.getBindGroupLayout(0), [
        densityGrid,
        src,
        waves[1 - i],
        bankBuffer,
        uniform,
        ...(surfacePressure ? [bodyBuffer] : []),
      ]),
    )
    const packGroups = waves.map(w => group(pack.getBindGroupLayout(0), [densityGrid, packed, w]))
    const sprayGroups = splash
      ? positions.map((pos, i) =>
          group(splash.getBindGroupLayout(0), [pos, velocities[i], spray, uniform, densityGrid]),
        )
      : null
    const groups = Math.ceil(count / 64)
    // A moving ocean window retains waves in the overlap. Recycle only the
    // particles leaving the patch into calm water along the incoming edge.
    let shift
    if (ocean) {
      const scroll = device.createShaderModule({
        label: 'Ocean window',
        code: /* wgsl */ `
        @group(0) @binding(0) var<storage,read_write> positions:array<vec4f>;
        @group(0) @binding(1) var<storage,read_write> velocity:array<vec4f>;
        @group(0) @binding(2) var<storage,read_write> affine:array<vec4f>;
        @group(0) @binding(3) var<uniform> delta:vec4f;
        @compute @workgroup_size(64) fn moveWindow(@builtin(global_invocation_id) id:vec3u){
          let i=id.x;
          if(i>=arrayLength(&positions)){return;}
          let old=positions[i];
          let p=old.xz-delta.xy;
          let span=delta.zw;
          let wrap=floor(p/span+.5);
          let next=p-wrap*span;
          positions[i]=vec4f(next.x,old.y,next.y,old.w);
          if(any(wrap!=vec2f(0.))){
            positions[i].y=min(old.y,${(layout.depth - 0.11).toFixed(4)});
            positions[i].w=1.;
            velocity[i]=vec4f(0.);
            for(var j=0u;j<3u;j++){affine[i*3u+j]=vec4f(0.);}
          }
        }`,
      })
      const slide = await kernel(scroll, 'moveWindow')
      const motion = create(16, u.UNIFORM | u.COPY_DST)
      const offset = new Float32Array([0, 0, layout.hi[0] - layout.lo[0] - 0.58, layout.hi[2] - layout.lo[2] - 0.58])
      const windows = positions.map((pos, i) =>
        group(slide.getBindGroupLayout(0), [pos, velocities[i], affine, motion]),
      )
      shift = (dx, dz) => {
        if (disposed) return
        generation++
        since = 1
        shiftX += dx
        shiftZ += dz
        offset[0] = dx
        offset[1] = dz
        device.queue.writeBuffer(motion, 0, offset)
        const encoder = device.createCommandEncoder()
        const pass = encoder.beginComputePass()
        pass.setPipeline(slide)
        pass.setBindGroup(0, windows[read])
        pass.dispatchWorkgroups(groups)
        pass.end()
        device.queue.submit([encoder.finish()])
      }
    }
    function reset() {
      if (disposed) return
      generation++
      surfaceTick = -1
      shiftX = shiftZ = 0
      read = 0
      debt = 0
      since = 1
      sinceSpray = 1
      ticks = 0
      for (let i = 0; i < 2; i++) {
        device.queue.writeBuffer(positions[i], 0, seed)
        device.queue.writeBuffer(velocities[i], 0, zeros)
      }
      device.queue.writeBuffer(affine, 0, zeroAffine)
    }
    reset()
    function advance(
      delta,
      capsules,
      bodyCount,
      sampleDelta,
      uploadHz,
      renderDelta = delta,
      sprayHz = uploadHz,
      wind,
      stride = 16,
    ) {
      if (disposed) return false
      debt = Math.min(debt + delta * speed, STEP * MAX_STEPS)
      since += renderDelta
      sinceSpray += renderDelta
      if (inFlight >= MAX_IN_FLIGHT) return false
      const steps = Math.min(MAX_STEPS, Math.floor((debt + 1e-9) / STEP))
      // Publish on the display clock (also during slow-motion effects).
      // The tolerance absorbs refresh jitter without doubling the upload rate.
      const slot = since >= 1 / uploadHz - 0.0005 ? staging.find(entry => !entry.busy) : undefined
      const publishSpray = Boolean(slot && spray) && sinceSpray >= 1 / sprayHz - 0.00042
      if (!steps && !slot) return false
      debt = Math.max(0, debt - steps * STEP)
      params[0] = STEP
      params[1] = bodyCount
      params[2] = 1 / Math.max(STEP, sampleDelta * speed)
      params[3] = WAVE_RATE
      params[4] = surfaceTick < 0 ? -1 : Math.min(ticks + steps - surfaceTick, MAX_STEPS) * STEP
      params[5] = shiftX
      params[6] = shiftZ
      if (wind) params.set(wind, 16)
      else params[19] = 0
      params[7] = 0
      if (bodyCount) {
        for (let j = 0; j < bodyCount * stride; j += stride) {
          const low = Math.min(capsules[j + 1], capsules[j + 5]) - (stride === 16 ? capsules[j + 3] : capsules[j + 28])
          const high =
            Math.min(capsules[j + 9], capsules[j + 13]) - (stride === 16 ? capsules[j + 3] : capsules[j + 29])
          if (low < layout.depth + 0.42 && high > layout.depth - 0.4)
            params[7] = Math.max(params[7], Math.min(1, (high - low) * params[2] * 0.23))
        }
        for (let i = 0; i < 3; i++) {
          let min = Infinity,
            max = -Infinity
          for (let c = i; c < bodyCount * stride; c += stride) {
            min = Math.min(min, capsules[c], capsules[c + 4], capsules[c + 8], capsules[c + 12])
            max = Math.max(max, capsules[c], capsules[c + 4], capsules[c + 8], capsules[c + 12])
          }
          params[8 + i] = min - 0.82
          params[12 + i] = max + 0.82
        }
      }
      device.queue.writeBuffer(uniform, 0, params)
      if (bodyCount) {
        if (stride === 16) {
          for (let i = 0; i < bodyCount; i++)
            legacyContacts.set(capsules.subarray(i * 16, i * 16 + 16), i * WATER_CONTACT_STRIDE)
        }
        device.queue.writeBuffer(
          bodyBuffer,
          0,
          stride === 16 ? legacyContacts : capsules,
          0,
          bodyCount * WATER_CONTACT_STRIDE,
        )
      }
      const enc = device.createCommandEncoder()
      for (let step = 0; step < steps; step++) {
        enc.clearBuffer(mpmGrid)
        const pass = enc.beginComputePass()
        pass.setBindGroup(0, simGroups[read])
        pass.setPipeline(scatter)
        pass.dispatchWorkgroups(groups)
        pass.setPipeline(gridStep)
        pass.dispatchWorkgroups(Math.ceil(nodes / 64))
        pass.setPipeline(gather)
        pass.dispatchWorkgroups(groups)
        pass.end()
        read = 1 - read
        ticks++
      }
      if (slot) {
        since = Math.max(0, since - 1 / uploadHz) % (1 / uploadHz)
        enc.clearBuffer(densityGrid)
        const run = (pipeline, bind, n) => {
          const pass = enc.beginComputePass()
          pass.setPipeline(pipeline)
          pass.setBindGroup(0, bind)
          pass.dispatchWorkgroups(n)
          pass.end()
        }
        run(deposit, depositGroups[read], groups)
        run(propagate, surfaceGroups[surfaceRead], Math.ceil(columns / 64))
        surfaceRead = 1 - surfaceRead
        surfaceTick = ticks
        shiftX = shiftZ = 0
        run(pack, packGroups[surfaceRead], Math.ceil(PADDED_BYTES / 256))
        enc.copyBufferToBuffer(packed, 0, slot.buffer, 0, PADDED_BYTES)
        if (showParticles) {
          enc.copyBufferToBuffer(positions[read], 0, slot.buffer, PADDED_BYTES, seed.byteLength)
        } else if (publishSpray) {
          sinceSpray = Math.max(0, sinceSpray - 1 / sprayHz) % (1 / sprayHz)
          enc.clearBuffer(spray)
          run(splash, sprayGroups[read], groups)
          enc.copyBufferToBuffer(spray, 0, slot.buffer, PADDED_BYTES, sprayBytes)
        }
      }
      const version = generation
      const serial = ++nextSerial
      inFlight++
      if (slot) slot.busy = true
      device.queue.submit([enc.finish()])
      if (slot) {
        slot.buffer
          .mapAsync(GPUMapMode.READ)
          .then(() => {
            try {
              if (!disposed && version === generation && serial > delivered) {
                delivered = serial
                const mapped = slot.buffer.getMappedRange()
                const density = new Uint8Array(mapped, 0, BYTES)
                const n = showParticles
                  ? count
                  : publishSpray
                    ? Math.min(SPRAY_MAX, new Uint32Array(mapped, PADDED_BYTES, 1)[0])
                    : 0
                const points = new Float32Array(
                  mapped,
                  PADDED_BYTES + (showParticles ? 0 : HEADER),
                  n * (showParticles ? 4 : 8),
                )
                onDensity(density, points)
              }
            } finally {
              slot.buffer.unmap()
            }
          })
          .catch(fault)
          .finally(() => {
            slot.busy = false
            inFlight--
          })
      } else
        device.queue
          .onSubmittedWorkDone()
          .catch(fault)
          .finally(() => {
            inFlight--
          })
      return steps > 0
    }
    ready = true
    return {
      advance,
      reset,
      shift,
      dispose: destroy,
      get ticks() {
        return ticks
      },
    }
  } catch (error) {
    destroy()
    throw error
  }
}
