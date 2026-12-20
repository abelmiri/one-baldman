import type { Vector3Like } from 'three'

type Loop = { gain: GainNode; filter: BiquadFilterNode; tone: OscillatorNode }
type Voice = { sources: AudioScheduledSourceNode[]; nodes: AudioNode[] }
const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value))

// Three two-second recordings, bundled for offline use. See public/water-audio-credits.txt.
const waterUrl = new URL('./water.wav', import.meta.url)
const stepOffsets = [0.06, 0.62, 1.15, 2.04, 2.69, 3.01, 4.08, 4.77]

// Five half-second chips, five 1.5s crashes and a seamless six-second rumble.
// See public/destruction-audio-credits.txt.
const destructionUrl = new URL('./destruction.wav', import.meta.url)
const rumbleStart = 10

/** No audio context before a user gesture. */
export class GameAudio {
  private context?: AudioContext
  private master?: GainNode
  private compressor?: DynamicsCompressorNode
  private noise?: AudioBuffer
  private waterBuffer?: AudioBuffer
  private lastStepIndex = -1
  private lastSplashIndex = -1
  private laser?: Loop
  private flight?: Loop
  private collapse?: { gain: GainNode; filter: BiquadFilterNode; source: AudioBufferSourceNode }
  private destructionBuffer?: AudioBuffer
  private lastCollapse = -Infinity
  private lastCrashIndex = -1
  private lastChipIndex = -1
  private fountain?: GainNode
  private loopSources: AudioScheduledSourceNode[] = []
  private voices = new Set<Voice>()
  private active = false
  private muted = false
  private disposed = false
  private lastSplash = -Infinity
  private lastWade = -Infinity
  private lastImpact = -Infinity
  private lastDebris = -Infinity

  constructor() {
    window.addEventListener('pointerdown', this.unlock, true)
    window.addEventListener('pointerup', this.unlock, true)
    window.addEventListener('keydown', this.unlock, true)
  }

  private unlock = () => {
    if (this.disposed || this.muted || navigator.userActivation?.isActive === false) return
    if (!this.context) {
      try {
        const context = new AudioContext({ latencyHint: 'interactive' })
        this.context = context
        this.master = context.createGain()
        this.master.gain.value = 0.65
        this.compressor = context.createDynamicsCompressor()
        this.compressor.threshold.value = -15
        this.compressor.ratio.value = 5
        this.master.connect(this.compressor).connect(context.destination)
        this.noise = context.createBuffer(1, context.sampleRate * 2, context.sampleRate)
        const samples = this.noise.getChannelData(0)
        for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1
        void fetch(waterUrl)
          .then(response => response.arrayBuffer())
          .then(data => context.decodeAudioData(data))
          .then(buffer => {
            if (this.context === context) this.waterBuffer = buffer
          })
          .catch(() => {}) // A missing recording must not interrupt other effects.
        this.laser = this.createLoop('sawtooth', 110, 'bandpass', 1500, 0.055)
        this.flight = this.createLoop('sine', 42, 'lowpass', 400, 0.1)
        this.collapse = this.createRumble(context, this.noise)
        void fetch(destructionUrl)
          .then(response => response.arrayBuffer())
          .then(data => context.decodeAudioData(data))
          .then(buffer => {
            if (this.context !== context || !this.collapse) return
            const fallback = this.collapse
            this.collapse = this.createRumble(context, buffer)
            this.destructionBuffer = buffer
            fallback.source.stop()
            fallback.source.disconnect()
            fallback.gain.disconnect()
          })
          .catch(() => {}) // Keep the synthesized fallback if decoding fails.
      } catch {
        // Audio support/device failures must never prevent gameplay.
        this.releaseGraph()
        return
      }
    }
    if (this.context?.state !== 'running') void this.context?.resume().catch(() => {})
  }

  private createLoop(
    type: OscillatorType,
    frequency: number,
    filterType: BiquadFilterType,
    cutoff: number,
    toneLevel: number,
  ): Loop {
    const context = this.context!
    const gain = context.createGain()
    gain.gain.value = 0
    gain.connect(this.master!)
    const filter = context.createBiquadFilter()
    filter.type = filterType
    filter.frequency.value = cutoff
    filter.Q.value = 0.7
    filter.connect(gain)
    const noise = context.createBufferSource()
    noise.buffer = this.noise!
    noise.loop = true
    noise.connect(filter)
    const tone = context.createOscillator()
    tone.type = type
    tone.frequency.value = frequency
    const mix = context.createGain()
    mix.gain.value = toneLevel
    tone.connect(mix).connect(gain)
    noise.start()
    tone.start()
    this.loopSources.push(noise, tone)
    return { gain, filter, tone }
  }

  private createRumble(context: AudioContext, buffer: AudioBuffer) {
    const source = context.createBufferSource()
    source.buffer = buffer
    source.loop = true
    source.loopStart = buffer === this.noise ? 0 : rumbleStart
    const filter = context.createBiquadFilter()
    filter.type = 'lowpass'
    const gain = context.createGain()
    gain.gain.value = 0
    source.connect(filter).connect(gain).connect(this.master!)
    source.start(0, source.loopStart)
    return { source, filter, gain }
  }

  private createFountain(context: AudioContext, buffer: AudioBuffer) {
    const gain = context.createGain()
    gain.gain.value = 0
    gain.connect(this.master!)
    const filter = context.createBiquadFilter()
    filter.type = 'highpass'
    filter.frequency.value = 340
    filter.connect(gain)
    // Stagger the recordings so their quiet tails never coincide.
    for (const offset of [0, 2 / 3, 4 / 3]) {
      const source = context.createBufferSource()
      source.buffer = buffer
      source.loop = true
      source.playbackRate.value = 1.12
      source.connect(filter)
      source.start(0, offset)
      this.loopSources.push(source)
    }
    return gain
  }

  update(
    playing: boolean,
    laser: boolean,
    hitting: boolean,
    airborne: boolean,
    speed: number,
    collapse = 0,
    fountainDistance = Infinity,
  ) {
    this.active = playing
    const context = this.context
    if (!context || !this.laser || !this.flight || !this.collapse) return
    if (!playing || this.muted) {
      this.stop()
      return
    }
    const now = context.currentTime
    const proximity = clamp(1 - fountainDistance / 32)
    if (proximity && !this.fountain && this.waterBuffer) this.fountain = this.createFountain(context, this.waterBuffer)
    this.fountain?.gain.setTargetAtTime(0.82 * proximity ** 2, now, 0.09)
    const travel = clamp(speed / 110)
    const rumble = clamp(collapse)
    this.collapse.gain.gain.setTargetAtTime(rumble * (this.destructionBuffer ? 0.84 : 1.45), now, 0.11)
    this.collapse.filter.frequency.setTargetAtTime(160 + 1050 * rumble, now, 0.14)
    this.collapse.source.playbackRate.setTargetAtTime(0.82 + 0.24 * rumble, now, 0.25)
    this.laser.gain.gain.setTargetAtTime(laser ? (hitting ? 0.28 : 0.19) : 0, now, 0.035)
    this.laser.filter.frequency.setTargetAtTime(hitting ? 2300 : 1500, now, 0.06)
    this.laser.tone.frequency.setTargetAtTime(hitting ? 138 : 110, now, 0.04)
    this.flight.gain.gain.setTargetAtTime(airborne ? 0.07 + travel * 0.65 : 0, now, 0.12)
    this.flight.filter.frequency.setTargetAtTime(350 + travel * 2300, now, 0.15)
    this.flight.tone.frequency.setTargetAtTime(42 + travel * 50, now, 0.15)
  }

  water(speed: number, distance: number, step = false, side = 0) {
    const context = this.context
    if (
      !context ||
      context.state !== 'running' ||
      !this.active ||
      this.muted ||
      this.voices.size >= 10 ||
      distance > 85
    )
      return
    if (!this.waterBuffer) return
    const now = context.currentTime
    if (step ? now - this.lastWade < 0.09 : now - this.lastSplash < 0.28) return
    const power = clamp(speed / (step ? 4 : 19))
    const count = step ? stepOffsets.length : 3
    const last = step ? this.lastStepIndex : this.lastSplashIndex
    const choices = last < 0 ? count : count - 1
    const index = (last + 1 + Math.floor(Math.random() * choices)) % count
    if (step) {
      this.lastWade = now
      this.lastStepIndex = index
    } else {
      this.lastSplash = now
      this.lastSplashIndex = index
    }
    const source = context.createBufferSource()
    source.buffer = this.waterBuffer
    const rate = (step ? 1.06 + 0.12 * power : 1.04 - 0.22 * power) + Math.random() * 0.09
    source.playbackRate.value = rate
    const duration = (step ? 0.49 : 0.84 + power * 0.96) / rate
    const level = (step ? 0.56 + 0.27 * power : 0.8 + 0.58 * power) / (1 + distance / 19)
    const output = context.createGain()
    // Fade into the moving water and let the tail overlap the next footfall.
    output.gain.setValueAtTime(0, now)
    output.gain.linearRampToValueAtTime(level, now + (step ? 0.032 : 0.045))
    output.gain.setValueAtTime(level, now + duration * (step ? 0.26 : 0.42))
    output.gain.linearRampToValueAtTime(0, now + duration)
    const pan = context.createStereoPanner()
    pan.pan.value = side * (step ? 0.18 : 0.85)
    source.connect(output).connect(pan).connect(this.master!)
    const voice: Voice = { sources: [source], nodes: [source, output, pan] }
    this.voices.add(voice)
    source.onended = () => {
      voice.nodes.forEach(node => node.disconnect())
      this.voices.delete(voice)
    }
    source.start(now, step ? stepOffsets[index] : index * 2)
    source.stop(now + duration)
  }

  /** Relative speed selects a soft landing thud or a heavy crash with debris. */
  impact(point: Vector3Like, speed: number, listener: Vector3Like, right: Vector3Like, debris = false, width = 0) {
    const context = this.context
    if (!context || context.state !== 'running' || !this.active || this.muted || speed < 1.4) return
    const now = context.currentTime
    const last = width ? this.lastCollapse : debris ? this.lastDebris : this.lastImpact
    if (now - last < (width ? 0.24 : debris ? 0.12 : 0.085) || this.voices.size >= 10) return
    const dx = point.x - listener.x,
      dy = point.y - listener.y,
      dz = point.z - listener.z
    const distance = Math.hypot(dx, dy, dz)
    if (distance > 160) return
    if (width) this.lastCollapse = now
    else if (debris) this.lastDebris = now
    else this.lastImpact = now
    const power = clamp(speed / 35)
    const pan = context.createStereoPanner()
    pan.pan.value = clamp((dx * right.x + dy * right.y + dz * right.z) / Math.max(distance, 1), -0.85, 0.85)
    if ((width || debris) && this.destructionBuffer) {
      const previous = width ? this.lastCrashIndex : this.lastChipIndex
      const index = (previous + 1 + Math.floor(Math.random() * (previous < 0 ? 5 : 4))) % 5
      if (width) this.lastCrashIndex = index
      else this.lastChipIndex = index
      const size = clamp(width / 22)
      const source = context.createBufferSource()
      source.buffer = this.destructionBuffer
      const rate = (width ? 1.09 - size * 0.29 : 1.15 - power * 0.32) + Math.random() * 0.15
      source.playbackRate.value = rate
      const filter = context.createBiquadFilter()
      filter.type = 'lowpass'
      filter.frequency.value = (6500 + power * 4100) / (1 + distance / 17)
      const gain = context.createGain()
      gain.gain.value = (width ? 0.65 + size * 0.52 + power * 0.52 : 0.32 + power * 0.73) / (1 + distance / 24)
      source.connect(filter).connect(gain).connect(pan).connect(this.master!)
      const voice: Voice = { sources: [source], nodes: [source, filter, gain, pan] }
      this.voices.add(voice)
      source.onended = () => {
        voice.nodes.forEach(node => node.disconnect())
        this.voices.delete(voice)
      }
      source.start(now, width ? 2.5 + index * 1.5 : index * 0.5, width ? 1.5 : 0.5)
      return
    }
    const heavy = !debris && speed >= 12
    const duration = debris ? 0.32 : heavy ? 0.65 : 0.22
    const level = (debris ? 0.28 : 0.18 + power * 0.5) / (1 + distance / 24)
    const output = context.createGain()
    output.gain.setValueAtTime(0, now)
    output.gain.linearRampToValueAtTime(level, now + 0.004)
    output.gain.exponentialRampToValueAtTime(0.0001, now + duration)
    output.connect(pan).connect(this.master!)

    const noise = context.createBufferSource()
    noise.buffer = this.noise!
    noise.playbackRate.value = 0.75 + Math.random() * 0.5
    const filter = context.createBiquadFilter()
    filter.type = debris ? 'bandpass' : 'lowpass'
    filter.frequency.value = debris ? 1800 : heavy ? 1600 : 650
    filter.Q.value = 0.65
    noise.connect(filter).connect(output)
    const thump = context.createOscillator()
    thump.frequency.setValueAtTime((heavy ? 130 : 95) + Math.random() * 20, now)
    thump.frequency.exponentialRampToValueAtTime(heavy ? 28 : 45, now + duration)
    const bass = context.createGain()
    bass.gain.value = debris ? 0.12 : 0.65
    thump.connect(bass).connect(output)
    const voice: Voice = { sources: [noise, thump], nodes: [noise, filter, thump, bass, output, pan] }
    this.voices.add(voice)
    noise.onended = () => {
      voice.nodes.forEach(node => node.disconnect())
      this.voices.delete(voice)
    }
    noise.start(now, Math.random() * 0.8)
    thump.start(now)
    noise.stop(now + duration)
    thump.stop(now + duration)
  }

  setMuted(muted: boolean) {
    const wasMuted = this.muted
    this.muted = muted
    if (muted) this.stop()
    else if (wasMuted) this.unlock()
  }

  stop() {
    const context = this.context
    if (!context) return
    for (const gain of [this.laser?.gain, this.flight?.gain, this.collapse?.gain, this.fountain]) {
      if (!gain) continue
      gain.gain.cancelScheduledValues(context.currentTime)
      gain.gain.setValueAtTime(0, context.currentTime)
    }
    for (const voice of this.voices) {
      voice.sources.forEach(source => {
        source.onended = null
        source.stop()
      })
      voice.nodes.forEach(node => node.disconnect())
    }
    this.voices.clear()
    this.lastSplash = this.lastWade = this.lastImpact = this.lastDebris = this.lastCollapse = -Infinity
    this.active = false
  }

  private releaseGraph() {
    this.stop()
    this.collapse?.source.stop()
    this.collapse?.source.disconnect()
    this.destructionBuffer = undefined
    this.loopSources.forEach(source => {
      source.stop()
      source.disconnect()
    })
    this.loopSources.length = 0
    this.master?.disconnect()
    this.compressor?.disconnect()
    if (this.context) void this.context.close().catch(() => {})
    this.context = undefined
    this.master = undefined
    this.compressor = undefined
    this.fountain = undefined
    this.waterBuffer = undefined
    this.noise = undefined
    this.collapse = undefined
    this.laser = this.flight = undefined
  }

  dispose() {
    this.disposed = true
    window.removeEventListener('pointerdown', this.unlock, true)
    window.removeEventListener('pointerup', this.unlock, true)
    window.removeEventListener('keydown', this.unlock, true)
    this.releaseGraph()
  }
}
