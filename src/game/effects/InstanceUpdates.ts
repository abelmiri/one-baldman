import type { BufferAttribute, InterleavedBuffer } from 'three'

/** Only the visible prefix is rewritten. Discard pending ranges if rendering was skipped. */
export function uploadInstances(buffer: BufferAttribute | InterleavedBuffer, count: number) {
  const stride = 'stride' in buffer ? buffer.stride : buffer.itemSize
  buffer.clearUpdateRanges()
  buffer.addUpdateRange(0, count * stride)
  buffer.needsUpdate = true
}
