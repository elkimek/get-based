import { audioSamplesToWavBlob, resampleAudio } from './voice-audio.js';

export interface VoiceCaptureOptions {
  mediaDevices?: MediaDevices; MediaRecorderClass?: typeof MediaRecorder;
  maxDurationMs?: number; deviceId?: string; onLimit?: () => void; onError?: (error: Error) => void;
  onLevel?: (level: number) => void;
  onSegment?: (segment: Blob) => void;
}

// voice-capture.js — ephemeral microphone capture with explicit lifecycle cleanup.

const DEFAULT_MAX_DURATION_MS = 5 * 60 * 1000;
const INITIAL_NOISE_FLOOR = 0.008;
const MIN_SPEECH_RMS = 0.014;
const PRE_SPEECH_LOOKBACK_SEC = 0.3;
const FULL_UTTERANCE_MAX_SEC = 25;
const WORKLET_PROCESSOR_NAME = 'getbased-pcm-capture';
const WORKLET_PROCESSOR_SOURCE = `
class GetbasedPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buf = new Float32Array(2048);
    this._offset = 0;
    this.port.onmessage = event => {
      if (event.data !== 'flush') return;
      if (this._offset > 0) {
        const tail = this._buf.slice(0, this._offset);
        this.port.postMessage(tail, [tail.buffer]);
        this._buf = new Float32Array(2048);
        this._offset = 0;
      }
      this.port.postMessage('flushed');
    };
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;
    let pos = 0;
    while (pos < channel.length) {
      const take = Math.min(channel.length - pos, this._buf.length - this._offset);
      this._buf.set(channel.subarray(pos, pos + take), this._offset);
      this._offset += take;
      pos += take;
      if (this._offset >= this._buf.length) {
        const out = this._buf;
        this.port.postMessage(out, [out.buffer]);
        this._buf = new Float32Array(2048);
        this._offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('${WORKLET_PROCESSOR_NAME}', GetbasedPcmCaptureProcessor);
`;

function preferredMimeType(MediaRecorderClass: Pick<typeof MediaRecorder, 'isTypeSupported'> | null | undefined) {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/ogg;codecs=opus',
    'audio/mp4',
    'audio/webm',
  ];
  if (typeof MediaRecorderClass?.isTypeSupported !== 'function') return '';
  return candidates.find(type => MediaRecorderClass.isTypeSupported(type)) || '';
}

function stopTracks(stream: MediaStream | null) {
  for (const track of stream?.getTracks?.() || []) {
    try { track.stop(); } catch { }
  }
}

export class VoiceCaptureSession {
  declare mediaDevices: MediaDevices;
  declare MediaRecorderClass: typeof MediaRecorder;
  declare maxDurationMs: number;
  declare deviceId: string;
  declare onLimit: () => void;
  declare onError: (error: Error) => void;
  declare onLevel: ((level: number) => void) | null;
  declare onSegment: ((segment: Blob) => void) | null;
  declare stream: MediaStream | null;
  declare recorder: MediaRecorder | null;
  declare chunks: Blob[];
  declare limitTimer: ReturnType<typeof setTimeout> | null;
  declare cancelled: boolean;
  private generation = 0;
  private stopping = false;
  private cleanupListeners: Array<() => void> = [];
  private levelTimer: ReturnType<typeof setInterval> | null = null;
  private audioContext: AudioContext | null = null;
  private pcmProcessor: ScriptProcessorNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private workletModuleUrl: string | null = null;
  private pendingWorkletFlush: (() => void) | null = null;
  private pcmChunks: Float32Array[] = [];
  private pcmSampleCount = 0;
  private pcmSampleRate = 16_000;
  private fullPcmChunks: Float32Array[] = [];
  private fullPcmSampleCount = 0;
  private fullPcmOverflow = false;
  private anySpeechDetected = false;
  private segmentHasSpeech = false;
  private quietSamples = 0;
  private noiseFloor = INITIAL_NOISE_FLOOR;
  private emittedSegments = 0;

  constructor(options: VoiceCaptureOptions = {}) {
    this.mediaDevices = options.mediaDevices || navigator.mediaDevices;
    this.MediaRecorderClass = options.MediaRecorderClass || globalThis.MediaRecorder;
    this.maxDurationMs = Math.max(1000, Number(options.maxDurationMs) || DEFAULT_MAX_DURATION_MS);
    this.deviceId = String(options.deviceId || '').trim();
    this.onLimit = typeof options.onLimit === 'function' ? options.onLimit : () => { };
    this.onError = typeof options.onError === 'function' ? options.onError : () => { };
    this.onLevel = typeof options.onLevel === 'function' ? options.onLevel : null;
    this.onSegment = typeof options.onSegment === 'function' ? options.onSegment : null;
    this.stream = null;
    this.recorder = null;
    this.chunks = [];
    this.limitTimer = null;
    this.cancelled = false;
  }

  hasEmittedSegments(): boolean {
    return this.emittedSegments > 0;
  }

  private buildPcmSegmentBlob(minDurationSec: number): Blob | null {
    const durationSec = this.pcmSampleRate > 0 ? this.pcmSampleCount / this.pcmSampleRate : 0;
    const hadSpeech = this.segmentHasSpeech;
    const buffers = this.pcmChunks.splice(0);
    const total = this.pcmSampleCount;
    this.pcmSampleCount = 0;
    this.segmentHasSpeech = false;
    this.quietSamples = 0;
    if (!hadSpeech || durationSec < minDurationSec || total === 0) return null;
    const merged = new Float32Array(total);
    let offset = 0;
    for (const chunk of buffers) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    const resampled = resampleAudio(merged, this.pcmSampleRate, 16_000);
    return audioSamplesToWavBlob(resampled, 16_000);
  }

  flushRemainingSegment(): Blob | null {
    return this.buildPcmSegmentBlob(0.25);
  }

  /**
   * Drain any sub-frame samples still buffered inside the AudioWorkletProcessor
   * before reading getFullPcmWavBlob() or flushRemainingSegment().
   */
  flushCapture(): Promise<void> {
    const worklet = this.workletNode;
    if (!worklet || this.cancelled || this.stopping || typeof worklet.port?.postMessage !== 'function') {
      return Promise.resolve();
    }
    return new Promise<void>(resolve => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.pendingWorkletFlush === done) this.pendingWorkletFlush = null;
        resolve();
      };
      const timer = setTimeout(done, 120);
      this.pendingWorkletFlush = done;
      try {
        worklet.port.postMessage('flush');
      } catch {
        done();
      }
    });
  }

  /**
   * Return the complete clean 16 kHz mono WAV capture when the recording stayed
   * within FULL_UTTERANCE_MAX_SEC, avoiding lossy Opus re-encoding and
   * cross-chunk boundary seams for fast local models.
   */
  getFullPcmWavBlob(): Blob | null {
    if (this.fullPcmOverflow || !this.anySpeechDetected || this.fullPcmSampleCount === 0) {
      return null;
    }
    const durationSec = this.pcmSampleRate > 0 ? this.fullPcmSampleCount / this.pcmSampleRate : 0;
    if (durationSec < 0.25) return null;
    const merged = new Float32Array(this.fullPcmSampleCount);
    let offset = 0;
    for (const chunk of this.fullPcmChunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    const resampled = resampleAudio(merged, this.pcmSampleRate, 16_000);
    return audioSamplesToWavBlob(resampled, 16_000);
  }

  private stopMeter() {
    if (this.levelTimer) {
      clearInterval(this.levelTimer);
      this.levelTimer = null;
    }
    const proc = this.pcmProcessor;
    this.pcmProcessor = null;
    if (proc) {
      try { proc.onaudioprocess = null; proc.disconnect(); } catch { }
    }
    const worklet = this.workletNode;
    this.workletNode = null;
    if (this.pendingWorkletFlush) {
      const resolveFlush = this.pendingWorkletFlush;
      this.pendingWorkletFlush = null;
      resolveFlush();
    }
    if (worklet) {
      try { worklet.port.onmessage = null; worklet.port.close?.(); worklet.disconnect(); } catch { }
    }
    if (this.workletModuleUrl) {
      try { URL.revokeObjectURL(this.workletModuleUrl); } catch { }
      this.workletModuleUrl = null;
    }
    this.pcmChunks = [];
    this.pcmSampleCount = 0;
    this.fullPcmChunks = [];
    this.fullPcmSampleCount = 0;
    this.fullPcmOverflow = false;
    this.anySpeechDetected = false;
    this.segmentHasSpeech = false;
    this.quietSamples = 0;
    this.noiseFloor = INITIAL_NOISE_FLOOR;
    const ctx = this.audioContext;
    this.audioContext = null;
    if (ctx) {
      try { void ctx.close(); } catch { }
    }
  }

  private trimLeadingSilence(keepSamples: number) {
    if (this.pcmSampleCount <= keepSamples) return;
    let excess = this.pcmSampleCount - keepSamples;
    while (this.pcmChunks.length > 0 && excess > 0) {
      const head = this.pcmChunks[0]!;
      if (head.length <= excess) {
        this.pcmChunks.shift();
        this.pcmSampleCount -= head.length;
        excess -= head.length;
      } else {
        this.pcmChunks[0] = head.subarray(excess);
        this.pcmSampleCount -= excess;
        excess = 0;
      }
    }
  }

  private handlePcmFrame(frame: Float32Array, generation: number) {
    if (this.cancelled || this.stopping || this.generation !== generation) return;
    let sum = 0;
    for (let i = 0; i < frame.length; i += 1) {
      const v = frame[i] || 0;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / Math.max(1, frame.length));
    const speechThreshold = Math.max(MIN_SPEECH_RMS, this.noiseFloor * 2.6);
    if (rms > speechThreshold) {
      this.segmentHasSpeech = true;
      this.anySpeechDetected = true;
      this.quietSamples = 0;
    } else {
      this.quietSamples += frame.length;
      this.noiseFloor = Math.max(0.004, Math.min(0.03, this.noiseFloor * 0.92 + rms * 0.08));
    }
    this.pcmChunks.push(frame);
    this.pcmSampleCount += frame.length;
    const sampleRate = Math.max(1, this.pcmSampleRate);
    if (!this.fullPcmOverflow) {
      if (this.fullPcmSampleCount + frame.length <= sampleRate * FULL_UTTERANCE_MAX_SEC) {
        this.fullPcmChunks.push(frame);
        this.fullPcmSampleCount += frame.length;
      } else {
        this.fullPcmOverflow = true;
        this.fullPcmChunks = [];
        this.fullPcmSampleCount = 0;
      }
    }
    const durationSec = this.pcmSampleCount / sampleRate;
    const quietDurationSec = this.quietSamples / sampleRate;
    // Flush on a clear natural pause (~0.45s), a shorter breath once a segment
    // is past 3.2s (avoiding mid-word hard cuts), or at the 4.5s upper bound.
    const pauseFlush = this.segmentHasSpeech && durationSec >= 1.2 && quietDurationSec >= 0.45;
    const softFlush = this.segmentHasSpeech && durationSec >= 3.2 && quietDurationSec >= 0.18;
    const timedFlush = this.segmentHasSpeech && durationSec >= 4.5;
    if (pauseFlush || softFlush || timedFlush) {
      const blob = this.buildPcmSegmentBlob(0.5);
      if (blob) {
        this.emittedSegments += 1;
        try { this.onSegment?.(blob); } catch { }
      }
    } else if (!this.segmentHasSpeech && durationSec >= 2.0) {
      // Keep a short pre-speech lookback ring so word onsets are never clipped.
      this.trimLeadingSilence(Math.max(1, Math.round(sampleRate * PRE_SPEECH_LOOKBACK_SEC)));
    }
  }

  private attachScriptProcessor(ctx: AudioContext, source: MediaStreamAudioSourceNode, generation: number) {
    if (typeof ctx.createScriptProcessor !== 'function') return;
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    const mute = ctx.createGain();
    mute.gain.value = 0;
    source.connect(processor);
    processor.connect(mute);
    mute.connect(ctx.destination);
    this.pcmProcessor = processor;
    processor.onaudioprocess = event => {
      const channel = event.inputBuffer.getChannelData(0);
      this.handlePcmFrame(new Float32Array(channel), generation);
    };
  }

  private async attachAudioWorklet(ctx: AudioContext, source: MediaStreamAudioSourceNode, generation: number) {
    const url = URL.createObjectURL(new Blob([WORKLET_PROCESSOR_SOURCE], { type: 'text/javascript' }));
    this.workletModuleUrl = url;
    try {
      await ctx.audioWorklet.addModule(url);
      if (this.cancelled || this.stopping || this.generation !== generation || this.audioContext !== ctx) return;
      const node = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
      });
      const mute = ctx.createGain();
      mute.gain.value = 0;
      source.connect(node);
      node.connect(mute);
      mute.connect(ctx.destination);
      node.port.onmessage = event => {
        if (event.data === 'flushed') {
          this.pendingWorkletFlush?.();
          return;
        }
        if (event.data instanceof Float32Array) {
          this.handlePcmFrame(event.data, generation);
        }
      };
      this.workletNode = node;
    } catch {
      if (!this.cancelled && !this.stopping && this.generation === generation && this.audioContext === ctx) {
        this.attachScriptProcessor(ctx, source, generation);
      }
    } finally {
      if (this.workletModuleUrl === url) this.workletModuleUrl = null;
      try { URL.revokeObjectURL(url); } catch { }
    }
  }

  private async startMeter(stream: MediaStream, generation: number) {
    if (!this.onLevel && !this.onSegment) return;
    const AudioCtx = (globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
      || (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (typeof AudioCtx !== 'function') return;
    try {
      const ctx = new AudioCtx();
      this.audioContext = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);
      const samples = new Uint8Array(analyser.fftSize);
      this.pcmSampleRate = ctx.sampleRate || 16_000;
      this.emittedSegments = 0;
      this.noiseFloor = INITIAL_NOISE_FLOOR;
      if (this.onSegment) {
        const supportsWorklet = typeof AudioWorkletNode === 'function'
          && typeof ctx.audioWorklet?.addModule === 'function'
          && typeof URL?.createObjectURL === 'function';
        if (supportsWorklet) {
          await this.attachAudioWorklet(ctx, source, generation);
        } else {
          this.attachScriptProcessor(ctx, source, generation);
        }
      }
      if (this.cancelled || this.stopping || this.generation !== generation || this.audioContext !== ctx) {
        return;
      }
      if (this.onLevel) {
        this.levelTimer = setInterval(() => {
          if (this.cancelled || this.stopping || this.generation !== generation) {
            this.stopMeter();
            return;
          }
          analyser.getByteTimeDomainData(samples);
          let sum = 0;
          for (let i = 0; i < samples.length; i += 1) {
            const centered = (samples[i]! - 128) / 128;
            sum += centered * centered;
          }
          const rms = Math.sqrt(sum / samples.length);
          const level = Math.max(0.06, Math.min(1, rms * 4.2));
          try { this.onLevel?.(level); } catch { }
        }, 75);
      }
    } catch {
      this.stopMeter();
    }
  }

  private detachListeners() {
    for (const cleanup of this.cleanupListeners.splice(0)) {
      try { cleanup(); } catch { }
    }
  }

  async start() {
    if (!this.mediaDevices?.getUserMedia || !this.MediaRecorderClass) {
      throw new Error('Microphone recording is not supported by this browser.');
    }
    this.cancel();
    const generation = this.generation;
    this.cancelled = false;
    this.stopping = false;
    this.chunks = [];
    const stream = await this.mediaDevices.getUserMedia({
      audio: {
        ...(this.deviceId ? { deviceId: { ideal: this.deviceId } } : {}),
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    if (this.cancelled || this.generation !== generation) {
      stopTracks(stream);
      throw new DOMException('Microphone capture cancelled', 'AbortError');
    }
    this.stream = stream;
    const mimeType = preferredMimeType(this.MediaRecorderClass);
    const handleFailure = (error: Error) => {
      if (this.cancelled || this.stopping || this.generation !== generation) return;
      this.stopMeter();
      this.detachListeners();
      if (this.limitTimer) clearTimeout(this.limitTimer);
      this.limitTimer = null;
      const activeRecorder = this.recorder;
      this.recorder = null;
      try {
        if (activeRecorder && activeRecorder.state !== 'inactive') activeRecorder.stop();
      } catch { }
      stopTracks(this.stream);
      this.stream = null;
      this.onError(error);
    };
    try {
      const recorder = new this.MediaRecorderClass(stream, mimeType ? { mimeType } : undefined);
      this.recorder = recorder;
      recorder.addEventListener('dataavailable', event => {
        if (!this.cancelled && this.generation === generation && event.data?.size) this.chunks.push(event.data);
      });
      const onRecorderError = (event: Event) => {
        const err = (event as Event & { error?: unknown; }).error;
        handleFailure(err instanceof Error ? err : new Error(String(err || 'Microphone recording failed.')));
      };
      recorder.addEventListener('error', onRecorderError);
      this.cleanupListeners.push(() => recorder.removeEventListener('error', onRecorderError));
      for (const track of stream.getTracks?.() || []) {
        const onTrackEnded = () => {
          handleFailure(new Error('Microphone was disconnected or stopped recording.'));
        };
        track.addEventListener?.('ended', onTrackEnded, { once: true });
        this.cleanupListeners.push(() => track.removeEventListener?.('ended', onTrackEnded));
      }
      await this.startMeter(stream, generation);
      if (this.cancelled || this.generation !== generation) {
        throw new DOMException('Microphone capture cancelled', 'AbortError');
      }
      recorder.start(250);
    } catch (error) {
      this.stopMeter();
      this.detachListeners();
      stopTracks(stream);
      this.stream = null;
      this.recorder = null;
      throw error;
    }

    this.limitTimer = setTimeout(() => this.onLimit(), this.maxDurationMs);
    return { mimeType: this.recorder.mimeType || mimeType, startedAt: Date.now() };
  }

  stop() {
    this.stopping = true;
    this.stopMeter();
    this.detachListeners();
    const recorder = this.recorder;
    if (!recorder || recorder.state === 'inactive') {
      if (this.limitTimer) clearTimeout(this.limitTimer);
      this.limitTimer = null;
      this.recorder = null;
      stopTracks(this.stream);
      this.stream = null;
      return Promise.resolve(new Blob(this.chunks, { type: recorder?.mimeType || 'audio/webm' }));
    }
    return new Promise<Blob>((resolve, reject) => {
      const cleanup = () => {
        if (this.limitTimer) clearTimeout(this.limitTimer);
        this.limitTimer = null;
        stopTracks(this.stream);
        this.stream = null;
        this.recorder = null;
      };
      recorder.addEventListener('stop', () => {
        const blob = new Blob(this.chunks, { type: recorder.mimeType || 'audio/webm' });
        cleanup();
        resolve(blob);
      }, { once: true });
      recorder.addEventListener('error', event => {
        cleanup();
        reject((event as Event & { error?: unknown; }).error || new Error('Microphone recording failed.'));
      }, { once: true });
      try {
        recorder.stop();
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  cancel() {
    this.generation += 1;
    this.cancelled = true;
    this.stopping = false;
    this.stopMeter();
    this.detachListeners();
    this.chunks = [];
    if (this.limitTimer) clearTimeout(this.limitTimer);
    this.limitTimer = null;
    const recorder = this.recorder;
    this.recorder = null;
    try {
      if (recorder && recorder.state !== 'inactive') recorder.stop();
    } catch { }
    stopTracks(this.stream);
    this.stream = null;
  }
}

export { preferredMimeType };
