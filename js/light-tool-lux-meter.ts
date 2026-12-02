import {tsStateStyles} from './ts-state-ui-inline-style-map.generated.js';
import {renderHTML as renderCameraToolHTML} from './components/LightCameraPresentation.svelte.html.js';
// Lux meter camera and AmbientLightSensor workflow.

import { queryRequired, showNotification } from './utils.js';
import { openAppendedModalOverlay, removeModalOverlay } from './modal-lifecycle.js';
import {
  getAimingGuideView,
  clearLuxCalibration,
  getRequired2DContext,
  isLuxCalibrationConfirmed,
  linearLuma,
  loadLuxCalibration,
  lockCameraForMeasurement,
  saveLuxCalibration,
} from './light-tool-camera.js';
import type { AmbientLightSensor } from './utils-runtime.js';
import { getUtilsRuntimeValue } from './utils-runtime.js';
import {
  clearCameraToolCloser,
  getSaveMeasurement,
  installLightToolModalDelegates,
  queryOptionalLightToolElement,
  registerCameraToolCloser,
} from './light-tool-camera-modal-runtime.js';

const LUX_ZONES = [
  { max: 10, label: 'Very dim', color: 'var(--text-muted)' },
  { max: 100, label: 'Dim indoor', color: 'var(--text-secondary)' },
  { max: 500, label: 'Typical indoor', color: 'var(--text-primary)' },
  { max: 1000, label: 'Bright indoor', color: 'var(--accent)' },
  { max: 10000, label: 'Overcast outdoor', color: 'var(--green)' },
  { max: 100000, label: 'Outdoor daylight', color: 'var(--orange)' },
  { max: Infinity, label: 'Direct sun', color: 'var(--orange)' },
];

function luxZone(lux: number) {
  for (const zone of LUX_ZONES) if (lux <= zone.max) return zone;
  return LUX_ZONES[LUX_ZONES.length - 1]!;
}

interface LuxMeterState {
  running: boolean; sensor: AmbientLightSensor | null; stream: MediaStream | null;
  video: HTMLVideoElement | null; calibration: number; calibrationConfirmed: boolean;
}
export interface LuxMeterOptions { roomId?: unknown; context?: unknown; }
type MeterDependencies = NonNullable<Parameters<typeof getSaveMeasurement>[0]>;

let luxState: LuxMeterState = {
  running: false,
  sensor: null,
  stream: null,
  video: null,
  calibration: 1,
  calibrationConfirmed: false,
};

export async function openLuxMeter(opts: LuxMeterOptions = {}, deps: MeterDependencies = {}) {
  const saveMeasurement = getSaveMeasurement(deps);
  const roomId = opts.roomId || null;
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay light-tool-overlay';
  overlay.innerHTML = renderCameraToolHTML({kind: 'shell', view: {tool: 'lux', guide: getAimingGuideView('lux'), zones: LUX_ZONES.slice(0, 6)}});
  let closed = false;
  const closeLuxMeterOverlay = () => {
    if (closed) return;
    closed = true;
    luxState.running = false;
    if (luxState.sensor) {
      try { luxState.sensor.stop(); } catch (error) {}
      luxState.sensor = null;
    }
    if (luxState.stream) {
      try { luxState.stream.getTracks().forEach(track => track.stop()); } catch (error) {}
      luxState.stream = null;
    }
    luxState.video = null;
    clearCameraToolCloser('close-lux', closeLuxMeterOverlay);
    removeModalOverlay(overlay);
  };
  registerCameraToolCloser('close-lux', closeLuxMeterOverlay);
  installLightToolModalDelegates(overlay);
  openAppendedModalOverlay(overlay, closeLuxMeterOverlay);

  let currentLux: number | null = null;
  let currentRawLuma: number | null = null;
  const valueEl = (queryRequired(overlay, '#lux-value') as HTMLElement);
  const unitEl = (queryRequired(overlay, '#lux-unit') as HTMLElement);
  const zoneEl = (queryRequired(overlay, '#lux-zone') as HTMLElement);
  const sourceLine = (queryRequired(overlay, '#lux-source-line') as HTMLElement);
  const liveDial = (queryRequired(overlay, '#lux-live-dial') as HTMLElement);
  const manualEntry = (queryRequired(overlay, '#lux-manual-entry') as HTMLElement);
  const manualInput = (queryRequired(overlay, '#lux-manual-input') as HTMLInputElement);
  const manualZoneEl = (queryRequired(overlay, '#lux-manual-zone') as HTMLElement);
  const alsButton = (queryRequired(overlay, '#lux-source-als') as HTMLButtonElement);
  const cameraButton = (queryRequired(overlay, '#lux-source-camera') as HTMLButtonElement);
  const manualButton = queryOptionalLightToolElement<HTMLButtonElement>(overlay, '#lux-source-manual');
  const alsDetail = (queryRequired(overlay, '#lux-source-als-detail') as HTMLElement);
  const cameraDetail = (queryRequired(overlay, '#lux-source-camera-detail') as HTMLElement);
  const calCurrentEl = (queryOptionalLightToolElement(overlay, '#lux-cal-current') as HTMLElement | null);
  luxState.running = true;
  luxState.calibration = loadLuxCalibration();
  luxState.calibrationConfirmed = isLuxCalibrationConfirmed();
  if (calCurrentEl) calCurrentEl.textContent = luxState.calibrationConfirmed ? `${luxState.calibration.toFixed(2)}×` : 'not calibrated';

  let activeSource: 'als' | 'camera' | 'manual' | null = null;
  let cameraFallbackStarted = false;
  let cameraRun = 0;
  let cameraExposureHeld = false;
  let cameraExposureScale = 1;
  let cameraClipped = false;
  const calibrationPanel = (queryOptionalLightToolElement(overlay, '#lux-calibration-panel') as HTMLElement | null);

  const setActiveSource = (source: 'als' | 'camera' | 'manual') => {
    activeSource = source;
    const alsActive = source === 'als';
    const cameraActive = source === 'camera';
    const manualActive = source === 'manual';
    alsButton.classList.toggle('active', alsActive);
    cameraButton.classList.toggle('active', cameraActive);
    manualButton?.classList.toggle('active', manualActive);
    alsButton.setAttribute('aria-pressed', String(alsActive));
    cameraButton.setAttribute('aria-pressed', String(cameraActive));
    manualButton?.setAttribute('aria-pressed', String(manualActive));
    liveDial.hidden = manualActive;
    manualEntry.hidden = !manualActive;
    if (calibrationPanel) calibrationPanel.style.display = source === 'camera' ? '' : 'none';
  };

  const stopAmbientSensor = () => {
    if (!luxState.sensor) return;
    try { luxState.sensor.stop(); } catch (error) {}
    luxState.sensor = null;
  };

  const stopCamera = () => {
    cameraRun += 1;
    cameraFallbackStarted = false;
    cameraExposureHeld = false;
    if (luxState.stream) {
      try { luxState.stream.getTracks().forEach(track => track.stop()); } catch (error) {}
      luxState.stream = null;
    }
    luxState.video = null;
  };

  const resetReading = () => {
    currentLux = null;
    currentRawLuma = null;
    renderLux(null);
    manualInput.value = '';
    manualZoneEl.textContent = '—';
    manualZoneEl.style.color = '';
  };

  const startCameraFallback = async (sensorUnavailable = false) => {
    if (closed || cameraFallbackStarted) return;
    stopAmbientSensor();
    resetReading();
    setActiveSource('camera');
    cameraFallbackStarted = true;
    const thisCameraRun = ++cameraRun;
    try {
      sourceLine.innerHTML = renderCameraToolHTML({kind: 'lux-start', sensorUnavailable});
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: 320, height: 240 } });
      if (closed || activeSource !== 'camera' || thisCameraRun !== cameraRun) {
        try { stream.getTracks().forEach(track => track.stop()); } catch (error) {}
        return;
      }
      luxState.stream = stream;
      const lock = await lockCameraForMeasurement(stream);
      cameraExposureHeld = lock.exposure === 'manual';
      // Normalize linearized sensor luma by actual exposureTime * iso when
      // reported (reference baseline: 1/60s = 166.7 in 100µs units × ISO 100).
      cameraExposureScale = (lock.exposureTime && lock.iso && lock.exposureTime > 0 && lock.iso > 0)
        ? (166.7 * 100) / (lock.exposureTime * lock.iso)
        : 1;
      if (closed || activeSource !== 'camera' || thisCameraRun !== cameraRun) return;
      sourceLine.innerHTML = renderCameraToolHTML({kind: 'lux-camera', calibrated: luxState.calibrationConfirmed, exposureHeld: cameraExposureHeld, lock});
      const video = document.createElement('video');
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      await video.play();
      if (closed || activeSource !== 'camera' || thisCameraRun !== cameraRun) return;
      luxState.video = video;
      const canvas = document.createElement('canvas');
      canvas.width = 64;
      canvas.height = 48;
      const context = getRequired2DContext(canvas);
      const tick = () => {
        if (!luxState.running || closed || activeSource !== 'camera' || thisCameraRun !== cameraRun) return;
        try {
          context.drawImage(video, 0, 0, canvas.width, canvas.height);
          const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
          let sumLin = 0;
          let clippedPixels = 0;
          const totalPixels = data.length / 4;
          for (let index = 0; index < data.length; index += 4) {
            const r = data[index]!;
            const g = data[index + 1]!;
            const b = data[index + 2]!;
            sumLin += linearLuma(r, g, b);
            if (r >= 253 && g >= 253 && b >= 253) clippedPixels++;
          }
          const meanLinear = sumLin / totalPixels; // 0..1 linear relative irradiance
          cameraClipped = (clippedPixels / totalPixels) > 0.15 || meanLinear > 0.92;
          // Express on 0..255 linear-equivalent scale so existing calibration UI stays intuitive
          const scaledLinear = meanLinear * 255 * cameraExposureScale;
          currentRawLuma = scaledLinear;
          if (luxState.calibrationConfirmed && cameraExposureHeld) {
            currentLux = Math.max(0, scaledLinear * 40 * luxState.calibration);
            renderLux(currentLux, cameraClipped);
          } else {
            currentLux = null;
            renderCameraProxy(meanLinear * 255);
          }
        } catch (error) {
          // The video may not have produced a frame yet.
        }
        if (luxState.running && !closed && activeSource === 'camera' && thisCameraRun === cameraRun) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    } catch (error) {
      if (luxState.stream) {
        try { luxState.stream.getTracks().forEach(track => track.stop()); } catch (_) {}
        luxState.stream = null;
      }
      if (closed || activeSource !== 'camera' || thisCameraRun !== cameraRun) return;
      cameraFallbackStarted = false;
      cameraButton.disabled = true;
      cameraButton.title = 'The browser blocked or could not start the camera';
      cameraDetail.textContent = 'Unavailable here';
      setActiveSource('manual');
      sourceLine.innerHTML = renderCameraToolHTML({kind: 'lux-denied'});
    }
  };

  const AmbientLightSensorCtor = getUtilsRuntimeValue('AmbientLightSensor');
  const ambientSensorSupported = typeof AmbientLightSensorCtor === 'function';
  if (!ambientSensorSupported) {
    alsButton.disabled = true;
    alsButton.title = 'This browser does not expose the phone light sensor';
    alsDetail.textContent = 'Unavailable here';
  }

  const startAmbientSensor = () => {
    if (closed || !ambientSensorSupported) return false;
    stopCamera();
    stopAmbientSensor();
    resetReading();
    setActiveSource('als');
    try {
      const sensor = new AmbientLightSensorCtor({ frequency: 4 });
      sensor.addEventListener('reading', () => {
        if (closed || activeSource !== 'als' || luxState.sensor !== sensor) return;
        const illuminance = Number(sensor.illuminance);
        currentLux = Number.isFinite(illuminance) && illuminance >= 0 ? illuminance : null;
        renderLux(currentLux);
      });
      sensor.addEventListener('error', () => {
        if (closed || activeSource !== 'als' || luxState.sensor !== sensor) return;
        try { sensor.stop(); } catch (error) {}
        luxState.sensor = null;
        alsButton.disabled = true;
        alsButton.title = 'The browser blocked or could not read this sensor';
        alsDetail.textContent = 'Unavailable here';
        currentLux = null;
        renderLux(null);
        void startCameraFallback(true);
      });
      luxState.sensor = sensor;
      sensor.start();
      sourceLine.textContent = 'Reading lux from your phone\'s light sensor. Keep it uncovered; readings can vary between phone models.';
      return true;
    } catch (error) {
      stopAmbientSensor();
      alsButton.disabled = true;
      alsButton.title = 'The browser blocked or could not start this sensor';
      alsDetail.textContent = 'Unavailable here';
      return false;
    }
  };

  alsButton.addEventListener('click', () => {
    if (activeSource === 'als') return;
    if (!startAmbientSensor()) {
      void startCameraFallback(true);
    }
  });
  cameraButton.addEventListener('click', () => {
    if (activeSource === 'camera') return;
    void startCameraFallback();
  });
  manualButton?.addEventListener('click', () => {
    if (activeSource === 'manual') return;
    stopAmbientSensor();
    stopCamera();
    resetReading();
    setActiveSource('manual');
    sourceLine.textContent = 'Enter a reading directly from a handheld lux meter.';
    manualInput.focus();
  });

  manualInput.addEventListener('input', () => {
    if (activeSource !== 'manual') return;
    const value = parseFloat(manualInput.value);
    if (Number.isFinite(value) && value >= 0) {
      currentLux = value;
      const zone = luxZone(value);
      manualZoneEl.textContent = zone.label;
      manualZoneEl.style.color = zone.color;
    } else {
      currentLux = null;
      manualZoneEl.textContent = '—';
      manualZoneEl.style.color = '';
    }
  });

  if (!startAmbientSensor()) await startCameraFallback();

  function renderLux(value: number | null, clipped = false) {
    if (value == null) {
      valueEl.textContent = '—';
      zoneEl.textContent = '—';
      return;
    }
    unitEl.textContent = 'lux';
    valueEl.textContent = value < 100 ? value.toFixed(0) : Math.round(value).toLocaleString();
    const zone = luxZone(value);
    zoneEl.textContent = clipped ? `${zone.label} · sensor saturated` : zone.label;
    zoneEl.style.color = zone.color;
  }

  function renderCameraProxy(rawLuma: number) {
    valueEl.textContent = `${Math.round(Math.min(100, Math.max(0, rawLuma / 255 * 100)))}%`;
    unitEl.textContent = 'camera level';
    zoneEl.textContent = 'Calibration required for lux';
    zoneEl.style.color = tsStateStyles.mutedColor;
  }

  const calApplyBtn = (queryOptionalLightToolElement(overlay, '#lux-cal-apply') as HTMLButtonElement | null);
  const calResetBtn = (queryOptionalLightToolElement(overlay, '#lux-cal-reset') as HTMLButtonElement | null);
  const calRefInput = (queryOptionalLightToolElement(overlay, '#lux-cal-reference') as HTMLInputElement | null);
  calApplyBtn?.addEventListener('click', () => {
    if (activeSource !== 'camera') return;
    if (!cameraExposureHeld) {
      showNotification('This camera cannot hold exposure in this browser, so a reusable lux calibration would be misleading.', 'error', 7000);
      return;
    }
    if (currentRawLuma == null || currentRawLuma < 0.5) {
      showNotification('Camera not reading yet — wait a moment, then try again.', 'error');
      return;
    }
    const refLux = parseFloat(calRefInput?.value || '');
    if (!Number.isFinite(refLux) || refLux <= 0) {
      showNotification('Enter a positive lux value from your reference.', 'error');
      return;
    }
    if (cameraClipped) {
      showNotification('Camera frame is saturated/clipped — aim at a neutral lit surface or calibrate in dimmer light.', 'error', 7000);
      return;
    }
    const newFactor = refLux / Math.max(currentRawLuma * 40, 0.001);
    const clamped = Math.min(10000, Math.max(0.0001, newFactor));
    luxState.calibration = clamped;
    saveLuxCalibration(clamped);
    luxState.calibrationConfirmed = true;
    currentLux = refLux;
    renderLux(currentLux);
    if (calCurrentEl) calCurrentEl.textContent = `${clamped.toFixed(2)}×`;
    sourceLine.textContent = `Device-calibrated camera estimate using a ${refLux} lux reference. Approximate only; it stays outside biological scoring.`;
    showNotification(`Lux meter calibrated · factor ${clamped.toFixed(2)}×`);
  });
  calResetBtn?.addEventListener('click', () => {
    if (activeSource !== 'camera') return;
    luxState.calibration = 1;
    luxState.calibrationConfirmed = false;
    clearLuxCalibration();
    currentLux = null;
    if (calCurrentEl) calCurrentEl.textContent = 'not calibrated';
    sourceLine.textContent = 'Camera calibration removed. Lux values are withheld until this phone is calibrated again.';
    showNotification('Lux calibration reset to 1.00×');
  });

  queryRequired(overlay, '#lux-save').addEventListener('click', async () => {
    if (currentLux == null) {
      const message = activeSource === 'manual'
        ? 'Enter a lux value first.'
        : activeSource === 'als'
          ? 'Waiting for the phone light sensor to report a reading.'
          : 'Calibrate this camera beside a lux meter before saving.';
      showNotification(message, 'error', 7000);
      return;
    }
    const source = activeSource === 'als' ? 'AmbientLightSensor' : activeSource === 'manual' ? 'manual-entry' : 'camera-estimate';
    const confidence = activeSource === 'als' ? 0.8 : activeSource === 'manual' ? 0.85 : 0.55;
    const saved = await saveMeasurement('lux', currentLux, {
      confidence,
      extra: {
        source,
        calibrationFactor: luxState.calibration,
        calibrationConfirmed: source === 'camera-estimate' ? luxState.calibrationConfirmed : undefined,
        measurementKind: 'photopic-illuminance',
        context: opts.context || null,
      },
      roomId,
    });
    if (saved === null || saved === false) { if (deps.isCurrent?.() ?? true) showNotification('Could not save this reading. Try again.', 'error'); return; }
    showNotification(`Lux reading saved: ${Math.round(currentLux)}`);
    closeLuxMeterOverlay();
  });
}
