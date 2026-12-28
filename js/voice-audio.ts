// voice-audio.js — browser audio decoding, mono conversion, resampling, and WAV encoding.

export function mixAudioChannels(audioBuffer: Pick<AudioBuffer, 'numberOfChannels' | 'length' | 'getChannelData'>) {
  const channels = Math.max(1, Number(audioBuffer.numberOfChannels) || 1);
  const length = Number(audioBuffer.length) || 0;
  const mono = new Float32Array(length);
  for (let channel = 0; channel < channels; channel += 1) {
    const data = audioBuffer.getChannelData(channel);
    for (let index = 0; index < length; index += 1) {
      mono[index]! += (data[index] || 0) / channels;
    }
  }
  return mono;
}

export function resampleAudio(samples: ArrayLike<number> | null | undefined, sourceRate: number, targetRate = 16_000) {
  const input = samples instanceof Float32Array ? samples : new Float32Array(samples || []);
  const from = Number(sourceRate) || targetRate;
  const to = Number(targetRate) || 16_000;
  if (!input.length || from === to) return input.slice();
  const outputLength = Math.max(1, Math.round(input.length * to / from));
  const output = new Float32Array(outputLength);
  const ratio = from / to;
  for (let index = 0; index < outputLength; index += 1) {
    const position = index * ratio;
    const left = Math.floor(position);
    const right = Math.min(input.length - 1, left + 1);
    const fraction = position - left;
    output[index] = input[left]! + (input[right]! - input[left]!) * fraction;
  }
  return output;
}

function readAscii(view: DataView, offset: number, length: number) {
  let out = '';
  for (let index = 0; index < length; index += 1) {
    out += String.fromCharCode(view.getUint8(offset + index));
  }
  return out;
}

/**
 * Decode uncompressed 16-bit PCM WAV directly without creating an AudioContext.
 * Returns null for non-WAV or non-PCM payloads so callers fall back cleanly.
 */
export function decodePcmWavBuffer(bytes: ArrayBuffer, targetRate = 16_000): Float32Array | null {
  if (bytes.byteLength < 44) return null;
  const view = new DataView(bytes);
  if (readAscii(view, 0, 4) !== 'RIFF' || readAscii(view, 8, 4) !== 'WAVE') return null;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = readAscii(view, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const bodyOffset = offset + 8;
    const boundedSize = Math.min(chunkSize, Math.max(0, bytes.byteLength - bodyOffset));
    if (chunkId === 'fmt ' && boundedSize >= 16) {
      audioFormat = view.getUint16(bodyOffset, true);
      channels = view.getUint16(bodyOffset + 2, true);
      sampleRate = view.getUint32(bodyOffset + 4, true);
      bitsPerSample = view.getUint16(bodyOffset + 14, true);
    } else if (chunkId === 'data') {
      dataOffset = bodyOffset;
      dataSize = boundedSize;
      break;
    }
    offset = bodyOffset + chunkSize + (chunkSize & 1);
  }
  if (audioFormat !== 1 || bitsPerSample !== 16 || channels < 1 || channels > 8 || sampleRate <= 0 || dataOffset < 0) {
    return null;
  }
  const bytesPerFrame = channels * 2;
  const frameCount = Math.floor(dataSize / bytesPerFrame);
  const mono = new Float32Array(frameCount);
  for (let frame = 0; frame < frameCount; frame += 1) {
    let sum = 0;
    const base = dataOffset + frame * bytesPerFrame;
    for (let ch = 0; ch < channels; ch += 1) {
      sum += view.getInt16(base + ch * 2, true) / 32_768;
    }
    mono[frame] = sum / channels;
  }
  return resampleAudio(mono, sampleRate, targetRate);
}

export async function decodeAudioBlob(blob: Blob, targetRate = 16_000) {
  const bytes = await blob.arrayBuffer();
  const fastWav = decodePcmWavBuffer(bytes, targetRate);
  if (fastWav) return fastWav;
  const AudioContextClass = globalThis.AudioContext || (globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextClass) throw new Error('Audio decoding is not supported in this browser.');
  const context = new AudioContextClass();
  try {
    const decoded = await context.decodeAudioData(bytes.slice(0));
    return resampleAudio(mixAudioChannels(decoded), decoded.sampleRate, targetRate);
  } finally {
    await context.close().catch(() => {});
  }
}

function writeAscii(view: DataView, offset: number, value: string) {
  for (let index = 0; index < value.length; index += 1) {
    view.setUint8(offset + index, value.charCodeAt(index));
  }
}

export function encodeWav(samples: ArrayLike<number> | null | undefined, sampleRate = 24_000) {
  const audio = samples instanceof Float32Array ? samples : new Float32Array(samples || []);
  const buffer = new ArrayBuffer(44 + audio.length * 2);
  const view = new DataView(buffer);
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + audio.length * 2, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, audio.length * 2, true);
  for (let index = 0; index < audio.length; index += 1) {
    const value = Math.max(-1, Math.min(1, audio[index]!));
    view.setInt16(44 + index * 2, value < 0 ? value * 0x8000 : value * 0x7fff, true);
  }
  return buffer;
}

export function audioSamplesToWavBlob(samples: ArrayLike<number> | null | undefined, sampleRate?: number) {
  return new Blob([encodeWav(samples, sampleRate)], { type: 'audio/wav' });
}
