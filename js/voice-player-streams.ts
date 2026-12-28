// voice-player-streams.js — stream lifecycle, MSE buffer, and PCM edge-trimming helpers.

export const MAX_AUDIO_STREAM_BYTES = 50 * 1024 * 1024;

export function abortError(reason?: unknown) {
  return reason instanceof Error
    ? reason
    : new DOMException('Speech playback stopped', 'AbortError');
}

export function baseMimeType(value: unknown) {
  return String(value || 'audio/mpeg').split(';')[0]!.trim().toLowerCase();
}

export function waitForPromise<T>(promise: Promise<T>, timeoutMs: number, message: string) {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timeoutId));
}

export function readStreamChunk<T>(reader: ReadableStreamDefaultReader<T>, signal: AbortSignal | undefined, timeoutMs = 120_000) {
  return new Promise<ReadableStreamReadResult<T>>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onAbort);
    };
    const finish = <V>(operation: (value: V) => void) => (value: V) => {
      if (settled) return;
      settled = true;
      cleanup();
      operation(value);
    };
    const onAbort = () => finish(reject)(abortError(signal?.reason));
    const timeoutId = setTimeout(() => finish(reject)(new Error(
      'Local speech generation stopped responding. Try a shorter reply or another voice service.',
    )), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    reader.read().then(finish(resolve), finish(reject));
  });
}

export function trimPcmEdgeSilence(samples: Float32Array, sampleRate: number, {
  threshold = 0.0015,
  keepSeconds = 0.06,
}: { threshold?: number; keepSeconds?: number } = {}) {
  if (!(samples instanceof Float32Array) || !samples.length) return samples;
  let first = 0;
  while (first < samples.length && Math.abs(samples[first]!) < threshold) first += 1;
  if (first === samples.length) return samples;
  let last = samples.length - 1;
  while (last > first && Math.abs(samples[last]!) < threshold) last -= 1;
  const keep = Math.max(0, Math.round((Number(sampleRate) || 24_000) * keepSeconds));
  return samples.subarray(Math.max(0, first - keep), Math.min(samples.length, last + keep + 1));
}

export function waitForMediaSourceOpen(mediaSource: MediaSource, signal: AbortSignal | undefined) {
  if (mediaSource.readyState === 'open') return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      mediaSource.removeEventListener('sourceopen', onOpen);
      mediaSource.removeEventListener('sourceclose', onClose);
      signal?.removeEventListener('abort', onAbort);
    };
    const onOpen = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(new Error('Streaming audio could not be opened.'));
    };
    const onAbort = () => {
      cleanup();
      reject(abortError(signal?.reason));
    };
    mediaSource.addEventListener('sourceopen', onOpen, { once: true });
    mediaSource.addEventListener('sourceclose', onClose, { once: true });
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function appendSourceBuffer(sourceBuffer: SourceBuffer, bytes: Uint8Array, signal: AbortSignal | undefined) {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      sourceBuffer.removeEventListener('updateend', onUpdateEnd);
      sourceBuffer.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
    };
    const onUpdateEnd = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error('A streamed audio segment could not be decoded.'));
    };
    const onAbort = () => {
      cleanup();
      reject(abortError(signal?.reason));
    };
    sourceBuffer.addEventListener('updateend', onUpdateEnd, { once: true });
    sourceBuffer.addEventListener('error', onError, { once: true });
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      sourceBuffer.appendBuffer(bytes as BufferSource);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}
