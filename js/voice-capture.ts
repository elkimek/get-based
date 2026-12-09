import { audioSamplesToWavBlob, resampleAudio } from './voice-audio.js';

export interface VoiceCaptureOptions {
  mediaDevices?: MediaDevices; MediaRecorderClass?: typeof MediaRecorder;
  maxDurationMs?: number; onLimit?: () => void; onError?: (error: Error) => void;
  onLevel?: (level: number) => void;
  onSegment?: (segment: Blob) => void;
}

// voice-capture.js — ephemeral microphone capture with explicit lifecycle cleanup.

const DEFAULT_MAX_DURATION_MS = 5 * 60 * 1000;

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
  private pcmChunks: Float32Array[] = [];
  private pcmSampleCount = 0;
  private pcmSampleRate = 16_000;
  private segmentHasSpeech = false;
  private quietBuffers = 0;
  private emittedSegments = 0;

  constructor(options: VoiceCaptureOptions = {}) {
    this.mediaDevices = options.mediaDevices || navigator.mediaDevices;
    this.MediaRecorderClass = options.MediaRecorderClass || globalThis.MediaRecorder;
    this.maxDurationMs = Math.max(1000, Number(options.maxDurationMs) || DEFAULT_MAX_DURATION_MS);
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
    this.quietBuffers = 0;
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
    this.pcmChunks = [];
    this.pcmSampleCount = 0;
    this.segmentHasSpeech = false;
    this.quietBuffers = 0;
    const ctx = this.audioContext;
    this.audioContext = null;
    if (ctx) {
      try { void ctx.close(); } catch { }
    }
  }

  private startMeter(stream: MediaStream, generation: number) {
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
      if (this.onSegment && typeof ctx.createScriptProcessor === 'function') {
        const processor = ctx.createScriptProcessor(4096, 1, 1);
        const mute = ctx.createGain();
        mute.gain.value = 0;
        source.connect(processor);
        processor.connect(mute);
        mute.connect(ctx.destination);
        this.pcmProcessor = processor;
        processor.onaudioprocess = event => {
          if (this.cancelled || this.stopping || this.generation !== generation) return;
          const channel = event.inputBuffer.getChannelData(0);
          const copy = new Float32Array(channel.length);
          let sum = 0;
          for (let i = 0; i < channel.length; i += 1) {
            const v = channel[i] || 0;
            copy[i] = v;
            sum += v * v;
          }
          const rms = Math.sqrt(sum / Math.max(1, channel.length));
          if (rms > 0.016) {
            this.segmentHasSpeech = true;
            this.quietBuffers = 0;
          } else {
            this.quietBuffers += 1;
          }
          this.pcmChunks.push(copy);
          this.pcmSampleCount += copy.length;
          const durationSec = this.pcmSampleCount / Math.max(1, this.pcmSampleRate);
          // Flush non-overlapping spoken segments on a brief natural pause (~0.5s)
          // or every ~4.5s of continuous speech so text streams live with 1x total audio.
          const pauseFlush = this.segmentHasSpeech && durationSec >= 1.4 && this.quietBuffers >= 6;
          const timedFlush = this.segmentHasSpeech && durationSec >= 4.5;
          if (pauseFlush || timedFlush) {
            const blob = this.buildPcmSegmentBlob(0.5);
            if (blob) {
              this.emittedSegments += 1;
              try { this.onSegment?.(blob); } catch { }
            }
          } else if (!this.segmentHasSpeech && durationSec >= 2.0) {
            // Trim pure leading silence so silence never accumulates before speech.
            this.pcmChunks = [];
            this.pcmSampleCount = 0;
          }
        };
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
      recorder.start(250);
      this.startMeter(stream, generation);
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
