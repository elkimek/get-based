export interface VoiceCaptureOptions {
  mediaDevices?: MediaDevices; MediaRecorderClass?: typeof MediaRecorder;
  maxDurationMs?: number; onLimit?: () => void; onError?: (error: Error) => void;
  onLevel?: (level: number) => void;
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

  constructor(options: VoiceCaptureOptions = {}) {
    this.mediaDevices = options.mediaDevices || navigator.mediaDevices;
    this.MediaRecorderClass = options.MediaRecorderClass || globalThis.MediaRecorder;
    this.maxDurationMs = Math.max(1000, Number(options.maxDurationMs) || DEFAULT_MAX_DURATION_MS);
    this.onLimit = typeof options.onLimit === 'function' ? options.onLimit : () => { };
    this.onError = typeof options.onError === 'function' ? options.onError : () => { };
    this.onLevel = typeof options.onLevel === 'function' ? options.onLevel : null;
    this.stream = null;
    this.recorder = null;
    this.chunks = [];
    this.limitTimer = null;
    this.cancelled = false;
  }

  private stopMeter() {
    if (this.levelTimer) {
      clearInterval(this.levelTimer);
      this.levelTimer = null;
    }
    const ctx = this.audioContext;
    this.audioContext = null;
    if (ctx) {
      try { void ctx.close(); } catch { }
    }
  }

  private startMeter(stream: MediaStream, generation: number) {
    if (!this.onLevel) return;
    const AudioCtx = (globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
      || (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (typeof AudioCtx !== 'function') return;
    try {
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);
      const samples = new Uint8Array(analyser.fftSize);
      this.audioContext = ctx;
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
