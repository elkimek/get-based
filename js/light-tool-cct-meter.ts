import {renderHTML as renderCameraToolHTML} from './components/LightCameraPresentation.svelte.html.js';
// Camera-backed warm/cool appearance workflow.

import { queryRequired, showNotification } from './utils.js';
import { openAppendedModalOverlay, removeModalOverlay } from './modal-lifecycle.js';
import {
  getAimingGuideView,
  computeRowBanding,
  estimateCCTMcCamy,
  getRequired2DContext,
  lockCameraForMeasurement,
  srgbToLinear,
} from './light-tool-camera.js';
import {
  clearCameraToolCloser,
  getSaveMeasurement,
  installLightToolModalDelegates,
  registerCameraToolCloser,
} from './light-tool-camera-modal-runtime.js';

let cctState: { running: boolean; stream: MediaStream | null } = {
  running: false,
  stream: null,
};

export async function openCCTMeter(opts: { roomId?: unknown } = {}, deps: Parameters<typeof getSaveMeasurement>[0] = {}) {
  const saveMeasurement = getSaveMeasurement(deps);
  const roomId = opts.roomId || null;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay light-tool-overlay';
  overlay.innerHTML = renderCameraToolHTML({kind: 'shell', view: {tool: 'cct', guide: getAimingGuideView('cct')}});
  let closed = false;
  const closeCCTOverlay = () => {
    if (closed) return;
    closed = true;
    cctState.running = false;
    if (cctState.stream) {
      try { cctState.stream.getTracks().forEach(track => track.stop()); } catch (error) {}
      cctState.stream = null;
    }
    clearCameraToolCloser('close-cct', closeCCTOverlay);
    removeModalOverlay(overlay);
  };
  registerCameraToolCloser('close-cct', closeCCTOverlay);
  installLightToolModalDelegates(overlay);
  openAppendedModalOverlay(overlay, closeCCTOverlay);

  let currentCCT: number | null = null;
  let currentDuv: number | null = null;
  let currentMelanopic: number | null = null;
  let currentPWMActive = false;
  let measurementConfidence = 0.2;
  let whiteBalanceMode = 'auto';
  const valueEl = queryRequired<HTMLElement>(overlay, '#cct-value');
  const toneEl = queryRequired<HTMLElement>(overlay, '#cct-tone');
  const coherenceEl = queryRequired<HTMLElement>(overlay, '#cct-coherence');
  const video = queryRequired<HTMLVideoElement>(overlay, '#cct-video');
  const saveBtn = queryRequired<HTMLButtonElement>(overlay, '#cct-save');
  cctState.running = true;

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: 320, height: 240 },
    });
    if (closed) {
      try { stream.getTracks().forEach(track => track.stop()); } catch (error) {}
      return;
    }
    cctState.stream = stream;
    video.srcObject = stream;
    await video.play();
    if (closed) return;
    const lock = await lockCameraForMeasurement(stream);
    if (closed) return;
    whiteBalanceMode = lock.whiteBalance;
    measurementConfidence = lock.whiteBalance === 'manual' ? 0.35 : 0.2;
    if (lock.whiteBalance !== 'manual') {
      coherenceEl.innerHTML = renderCameraToolHTML({kind: 'cct-auto'});
      saveBtn.title = 'Manual white-balance lock is required to save a numeric Kelvin reading';
    }
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 48;
    const context = getRequired2DContext(canvas);
    const bandingPeaks: number[] = [];
    let prevRowMeans: Float32Array | null = null;
    const tick = () => {
      if (!cctState.running || closed) return;
      try {
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let redLin = 0;
        let greenLin = 0;
        let blueLin = 0;
        for (let index = 0; index < data.length; index += 4) {
          redLin += srgbToLinear(data[index]!);
          greenLin += srgbToLinear(data[index + 1]!);
          blueLin += srgbToLinear(data[index + 2]!);
        }
        const pixels = data.length / 4;
        redLin /= pixels;
        greenLin /= pixels;
        blueLin /= pixels;
        const sum = redLin + greenLin + blueLin || 1;
        const normalizedBlue = blueLin / sum;
        const estimated = estimateCCTMcCamy(redLin, greenLin, blueLin);
        const cct = estimated ? estimated.cct : null;
        const duv = estimated ? estimated.duv : null;
        const melanopic = normalizedBlue;
        const { bandingRatio, stripes, rowMeans } = computeRowBanding(data, canvas.width, canvas.height, prevRowMeans);
        const hasTemporalRef = prevRowMeans !== null;
        prevRowMeans = rowMeans;
        if (hasTemporalRef) {
          bandingPeaks.push(bandingRatio);
          if (bandingPeaks.length > 60) bandingPeaks.shift();
        }
        const peakBanding = bandingPeaks.reduce((maximum, value) => Math.max(maximum, value), 0);
        currentCCT = cct;
        currentDuv = duv;
        currentMelanopic = melanopic;
        currentPWMActive = peakBanding > 0.10 && stripes >= 2;
        if (lock.whiteBalance !== 'manual') {
          valueEl.textContent = 'Auto WB';
          toneEl.textContent = 'Manual white-balance lock unavailable — Kelvin withheld';
        } else if (cct == null) {
          valueEl.textContent = '—';
          toneEl.textContent = 'Too dark or out of range';
        } else {
          const nonWhite = duv != null && duv > 0.05;
          valueEl.textContent = `~${cct} K`;
          toneEl.textContent = nonWhite ? `${cctTone(cct)} (off-white / colored source)` : cctTone(cct);
        }
        if (lock.whiteBalance === 'manual') {
          coherenceEl.innerHTML = renderCameraToolHTML({kind: 'cct-reading', melanopic, banding: currentPWMActive});
        }
      } catch (error) {
        // Video frame may not be ready yet.
      }
      if (cctState.running && !closed) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  } catch (error) {
    cctState.running = false;
    if (cctState.stream) {
      try { cctState.stream.getTracks().forEach(track => track.stop()); } catch (_) {}
      cctState.stream = null;
    }
    if (closed) return;
    valueEl.textContent = 'Camera denied';
  }

  saveBtn.addEventListener('click', async () => {
    if (whiteBalanceMode !== 'manual') {
      showNotification('Camera auto white-balance is active — Kelvin readings are withheld because auto-WB neutralizes color temperature.', 'error', 7000);
      return;
    }
    if (currentCCT == null) return;
    const saved = await saveMeasurement('cct', currentCCT, {
      confidence: currentDuv != null && currentDuv > 0.05 ? 0.2 : measurementConfidence,
      extra: {
        // Keep the legacy key so existing exports and older consumers do not
        // lose the recorded value.  `cameraBlueRatioProxy` + `method` are the
        // authoritative fields: a phone RGB ratio is not a melanopic metric.
        cameraBlueRatioProxy: currentMelanopic,
        melanopic: currentMelanopic,
        duv: currentDuv != null ? Math.round(currentDuv * 1000) / 1000 : null,
        offPlanckian: currentDuv != null && currentDuv > 0.05,
        bandingDetected: currentPWMActive,
        pwmActive: currentPWMActive, // legacy export key; this is camera banding, not a PWM diagnosis
        method: 'camera-linear-rgb-mccamy',
        whiteBalanceMode,
        estimateRoundedToK: 100,
      },
      roomId,
    });
    if (saved === null || saved === false) { if (deps.isCurrent?.() ?? true) showNotification('Could not save this reading. Try again.', 'error'); return; }
    showNotification(`Color temp saved: ${currentCCT} K`);
    closeCCTOverlay();
  });
}

function cctTone(kelvin: number) {
  if (kelvin < 2200) return 'Candle';
  if (kelvin < 3000) return 'Warm white (incandescent / warm LED)';
  if (kelvin < 4000) return 'Soft white';
  if (kelvin < 5000) return 'Cool white / fluorescent';
  if (kelvin < 6000) return 'Daylight';
  return 'Overcast / blue-shifted';
}
