import {renderHTML as renderCameraToolHTML} from './components/LightCameraPresentation.svelte.html.js';
// Two-sample visible-light transmission workflow for windows and glass.

import { queryRequired, showNotification } from './utils.js';
import { openAppendedModalOverlay, removeModalOverlay } from './modal-lifecycle.js';
import {
  getAimingGuideView,
  getRequired2DContext,
  linearLuma,
  lockCameraForMeasurement,
} from './light-tool-camera.js';
import {
  clearCameraToolCloser,
  getSaveMeasurement,
  installLightToolModalDelegates,
  queryOptionalLightToolElement,
  registerCameraToolCloser,
} from './light-tool-camera-modal-runtime.js';

export async function openGlassTransmission(opts: { roomId?: unknown } = {}, deps: Parameters<typeof getSaveMeasurement>[0] = {}) {
  const saveMeasurement = getSaveMeasurement(deps);
  const roomId = opts.roomId || null;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay light-tool-overlay';
  overlay.innerHTML = renderCameraToolHTML({kind: 'shell', view: {tool: 'glass-transmission', guide: getAimingGuideView('glass-transmission')}});
  let closed = false;
  const activeGlassStreams = new Set<MediaStream>();
  let sharedStream: MediaStream | null = null;
  let sharedVideo: HTMLVideoElement | null = null;
  let sharedLock: import('./light-tool-camera.js').CameraLockResult | null = null;
  const glassReadings: { inside: number | null; outside: number | null } = { inside: null, outside: null };
  const closeGlassOverlay = () => {
    if (closed) return;
    closed = true;
    for (const stream of activeGlassStreams) {
      try { stream.getTracks().forEach(track => track.stop()); } catch (error) {}
    }
    activeGlassStreams.clear();
    sharedStream = null;
    sharedVideo = null;
    clearCameraToolCloser('close-glass', closeGlassOverlay);
    removeModalOverlay(overlay);
  };
  registerCameraToolCloser('close-glass', closeGlassOverlay);
  installLightToolModalDelegates(overlay);
  openAppendedModalOverlay(overlay, closeGlassOverlay);

  const insideBtn = queryRequired<HTMLButtonElement>(overlay, '#glass-measure-inside');
  const outsideBtn = queryRequired<HTMLButtonElement>(overlay, '#glass-measure-outside');
  let sampling = false;

  const ensureSharedCamera = async () => {
    if (sharedStream && sharedVideo) return { video: sharedVideo, lock: sharedLock };
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: 160, height: 120 },
    });
    if (closed) {
      try { stream.getTracks().forEach(track => track.stop()); } catch (_) {}
      return null;
    }
    activeGlassStreams.add(stream);
    sharedStream = stream;
    const video = document.createElement('video');
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    await video.play();
    if (closed) return null;
    // Lock exposure ONCE and keep the same MediaStream alive across both
    // inside & outside samples so AE does not re-expose between steps.
    sharedLock = await lockCameraForMeasurement(stream);
    if (closed) return null;
    sharedVideo = video;
    return { video, lock: sharedLock };
  };

  const measure = async (which: 'inside' | 'outside') => {
    if (sampling || closed) return;
    sampling = true;
    insideBtn.disabled = true;
    outsideBtn.disabled = true;
    try {
      const cam = await ensureSharedCamera();
      if (!cam || closed) return;
      const canvas = document.createElement('canvas');
      canvas.width = 32;
      canvas.height = 24;
      const context = getRequired2DContext(canvas);
      const samples: number[] = [];
      for (let sample = 0; sample < 8; sample++) {
        if (closed) return;
        context.drawImage(cam.video, 0, 0, canvas.width, canvas.height);
        const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let sumLin = 0;
        for (let index = 0; index < data.length; index += 4) {
          sumLin += linearLuma(data[index]!, data[index + 1]!, data[index + 2]!);
        }
        samples.push((sumLin / (data.length / 4)) * 255);
        await new Promise(resolve => setTimeout(resolve, 125));
      }
      const meanLinear = samples.reduce((sum, value) => sum + value, 0) / samples.length;
      if (closed) return;
      glassReadings[which] = meanLinear;
      const readingEl = queryOptionalLightToolElement(overlay, `#glass-reading-${which}`);
      if (readingEl) readingEl.textContent = `${Math.round(meanLinear / 255 * 100)}% linear camera level`;
      computeGlass();
    } catch (error) {
      if (sharedStream) {
        const stream = sharedStream;
        try { stream.getTracks().forEach(track => track.stop()); } catch (_) {}
        activeGlassStreams.delete(stream);
        sharedStream = null;
        sharedVideo = null;
      }
      if (!closed) {
        const readingEl = queryOptionalLightToolElement(overlay, `#glass-reading-${which}`);
        if (readingEl) readingEl.textContent = 'denied';
      }
    } finally {
      sampling = false;
      if (!closed) {
        insideBtn.disabled = false;
        outsideBtn.disabled = false;
      }
    }
  };
  insideBtn.addEventListener('click', () => measure('inside'));
  outsideBtn.addEventListener('click', () => measure('outside'));

  function computeGlass() {
    if (glassReadings.inside == null || glassReadings.outside == null) return;
    const transmission = Math.min(1, glassReadings.inside / Math.max(glassReadings.outside, 0.5));
    queryRequired(overlay, '#glass-result').innerHTML = renderCameraToolHTML({kind: 'glass-reading', transmission, lock: sharedLock});
    const glassSave = queryRequired<HTMLButtonElement>(overlay, '#glass-save');
    glassSave.disabled = false;
    glassSave.onclick = async () => {
      const saved = await saveMeasurement('glass-transmission', transmission, {
        confidence: sharedLock?.exposure === 'manual' ? 0.5 : 0.25,
        extra: {
          inside: glassReadings.inside,
          outside: glassReadings.outside,
          lockMode: sharedLock?.exposure || 'auto',
          method: 'two-sample-camera-linear-ratio',
          unit: 'relative-camera-response',
        },
        roomId,
      });
      if (saved === null || saved === false) { if (deps.isCurrent?.() ?? true) showNotification('Could not save this reading. Try again.', 'error'); return; }
      showNotification(`Glass transmission saved: ${(transmission * 100).toFixed(0)}%`);
      closeGlassOverlay();
    };
  }
}
