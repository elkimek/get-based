import {renderHTML as renderCameraToolHTML} from './components/LightCameraPresentation.svelte.html.js';
// Camera-backed rolling-shutter flicker detector.

import { queryRequired, showNotification } from './utils.js';
import { openAppendedModalOverlay, removeModalOverlay } from './modal-lifecycle.js';
import {
  getAimingGuideView,
  computeRowBanding,
  getRequired2DContext,
  lockCameraForMeasurement,
} from './light-tool-camera.js';
import {
  clearCameraToolCloser,
  getSaveMeasurement,
  installLightToolModalDelegates,
  registerCameraToolCloser,
} from './light-tool-camera-modal-runtime.js';
import type { CameraLockResult } from './light-tool-camera.js';

interface FrameSample { t: number; v: number }
interface BandingSample { t: number; banding: number; stripes: number }
interface FlickerResult {
  score: number; label: string; bandingRatio: number; stripes: number; frameRatio: number;
  method: string; exposureLock: string; frameRate: number | null;
}


let flickerState: { running: boolean; stream: MediaStream | null } = ({
  running: false,
  stream: null,
});

export async function openFlickerDetector(opts: { roomId?: unknown } = {}, deps: Parameters<typeof getSaveMeasurement>[0] = {}) {
  const saveMeasurement = getSaveMeasurement(deps);
  const roomId = opts.roomId || null;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay light-tool-overlay';
  overlay.innerHTML = renderCameraToolHTML({kind: 'shell', view: {tool: 'flicker', guide: getAimingGuideView('flicker')}});
  let closed = false;
  const closeFlickerOverlay = () => {
    if (closed) return;
    closed = true;
    flickerState.running = false;
    if (flickerState.stream) {
      try { flickerState.stream.getTracks().forEach(track => track.stop()); } catch (error) {}
      flickerState.stream = null;
    }
    clearCameraToolCloser('close-flicker', closeFlickerOverlay);
    removeModalOverlay(overlay);
  };
  registerCameraToolCloser('close-flicker', closeFlickerOverlay);
  installLightToolModalDelegates(overlay);
  openAppendedModalOverlay(overlay, closeFlickerOverlay);

  let lastResult: FlickerResult | null = null;
  const resultEl = (queryRequired<HTMLElement>(overlay, '#flicker-result'));
  const video = (queryRequired<HTMLVideoElement>(overlay, '#flicker-video'));
  flickerState.running = true;

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', frameRate: { ideal: 240 }, width: 320, height: 240 },
    });
    if (closed) {
      try { stream.getTracks().forEach(track => track.stop()); } catch (error) {}
      return;
    }
    flickerState.stream = stream;
    video.srcObject = stream;
    await video.play();
    if (closed) return;
    const lock = await lockCameraForMeasurement(stream, { shortExposure: true });
    if (closed) return;
    resultEl.innerHTML = renderCameraToolHTML({kind: 'flicker-wait', lock});

    const canvas = document.createElement('canvas');
    // Keep full vertical height (240 rows) so high-frequency rolling-shutter
    // stripes aren't aliased away by aggressive vertical downsampling.
    canvas.width = 32;
    canvas.height = 240;
    const context = getRequired2DContext(canvas);
    const frameSamples: FrameSample[] = [];
    const bandingSamples: BandingSample[] = [];
    let prevRowMeans: Float32Array | null = null;
    const startTime = performance.now();
    const tick = () => {
      if (!flickerState.running || closed) return;
      try {
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
        const { frameMean, bandingRatio, stripes, rowMeans } = computeRowBanding(data, canvas.width, canvas.height, prevRowMeans);
        const hasTemporalRef = prevRowMeans !== null;
        prevRowMeans = rowMeans;
        if (hasTemporalRef) {
          frameSamples.push({ t: performance.now() - startTime, v: frameMean * canvas.height });
          bandingSamples.push({ t: performance.now() - startTime, banding: bandingRatio, stripes });
          if (frameSamples.length > 240) frameSamples.shift();
          if (bandingSamples.length > 240) bandingSamples.shift();
          if (frameSamples.length >= 60) renderFlicker(frameSamples, bandingSamples, lock);
        }
      } catch (error) {
        // Video frame may not be ready yet; keep sampling.
      }
      if (flickerState.running && !closed) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  } catch (error) {
    flickerState.running = false;
    if (flickerState.stream) {
      try { flickerState.stream.getTracks().forEach(track => track.stop()); } catch (_) {}
      flickerState.stream = null;
    }
    if (closed) return;
    const errName = error instanceof Error ? error.name : '';
    if (errName === 'OverconstrainedError' || errName === 'NotFoundError') {
      resultEl.textContent = 'No compatible rear camera was found on this device.';
    } else {
      resultEl.innerHTML = renderCameraToolHTML({kind: 'flicker-denied'});
    }
  }

  function renderFlicker(frameSamples: FrameSample[], bandingSamples: BandingSample[], lock: CameraLockResult | null | undefined) {
    const recent = frameSamples.slice(-120);
    if (recent.length < 30) return;
    const values = recent.map(sample => sample.v);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    const frameRatio = mean ? (max - min) / mean : 0;

    const recentBanding = bandingSamples.slice(-60);
    const peakBanding = recentBanding.reduce((maximum, sample) => Math.max(maximum, sample.banding), 0);
    const peakStripes = recentBanding.reduce((maximum, sample) => Math.max(maximum, sample.stripes), 0);

    let score;
    let label;
    const autoExposureActive = !lock || lock.exposure !== 'manual';
    if (peakBanding > 0.18) {
      score = 3;
      label = 'Strong rolling-shutter banding';
    } else if (peakBanding > 0.10) {
      score = 2;
      label = 'Clear rolling-shutter banding';
    } else if (peakBanding > 0.04 || frameRatio > 0.12) {
      score = 1;
      label = 'Some banding detected';
    } else if (autoExposureActive) {
      score = 0;
      label = 'No banding detected (camera auto mode)';
    } else {
      score = 0;
      label = 'No rolling-shutter banding detected';
    }

    lastResult = {
      score,
      label,
      bandingRatio: peakBanding,
      stripes: peakStripes,
      frameRatio,
      method: 'rolling-shutter-camera-screen',
      exposureLock: lock?.exposure || 'auto',
      frameRate: lock?.frameRate || null,
    };
    resultEl.innerHTML = renderCameraToolHTML({kind: 'flicker-reading', score, label, bandingRatio: peakBanding, frameRatio, stripes: peakStripes});
  }

  queryRequired(overlay, '#flicker-save').addEventListener('click', async () => {
    if (!lastResult) {
      showNotification('Wait for a camera result before saving.', 'error');
      return;
    }
    const saved = await saveMeasurement('flicker', lastResult.score, {
      confidence: lastResult.exposureLock === 'manual' ? 0.55 : 0.35,
      extra: lastResult,
      roomId,
    });
    if (saved === null || saved === false) { if (deps.isCurrent?.() ?? true) showNotification('Could not save this reading. Try again.', 'error'); return; }
    showNotification(`Flicker score saved: ${lastResult.label}`);
    closeFlickerOverlay();
  });
}
