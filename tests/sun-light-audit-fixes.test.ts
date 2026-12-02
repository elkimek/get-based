// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, expect, it, afterEach } from 'vitest';
import { isValidExternalUrl } from '../js/url-safety.js';
import { projectReviewAI } from '../js/light-review-ai-presentation.js';
import {
  reconstructSpectrum,
  computeChannelDoses,
} from '../js/sun-spectrum.js';
import {
  vitaminDAt,
  melanopicAt,
  opn5At,
  pbmRedAt,
  pbmNirAt,
} from '../js/sun-spectrum-actions.js';
import { state } from '../js/state.js';
import { cumulativeMEDToday } from '../js/sun.js';
import { computeDeviceSessionDoses } from '../js/light-device-session-engine.js';
import type { LightDeviceRecord } from '../js/light-device-mutations.js';
import {
  clearLuxCalibration,
  computeRowBanding,
  estimateCCTMcCamy,
  isLuxCalibrationConfirmed,
  loadLuxCalibration,
  saveLuxCalibration,
} from '../js/light-tool-camera.js';
import { hasRoomEveningAnswer } from '../js/light-env-evening.js';
import { computeIndoorBurdenForEnvironment } from '../js/light-env-model.js';
import { computeSunCorrelations, getSunCorrelations } from '../js/sun-correlations.js';
import { getSunCoords, requestPreciseLocation } from '../js/sun-location.js';

const savedImported = state.importedData;
const savedProfile = state.currentProfile;
afterEach(() => {
  state.importedData = savedImported;
  state.currentProfile = savedProfile;
});

describe('Security: URL SSRF validation & weekly fallback sanitization', () => {
  it('blocks trailing-dot localhost, internal TLDs, special-use IPv4, compressed IPv6 6to4/Teredo, and URL credentials', () => {
    expect(isValidExternalUrl('https://localhost./api')).toBe(false);
    expect(isValidExternalUrl('https://service.internal/api')).toBe(false);
    expect(isValidExternalUrl('https://printer.local/api')).toBe(false);
    expect(isValidExternalUrl('https://100.64.0.1/api')).toBe(false);
    expect(isValidExternalUrl('https://198.18.0.1/api')).toBe(false);
    expect(isValidExternalUrl('https://224.0.0.1/api')).toBe(false);
    expect(isValidExternalUrl('https://[2002:7f00:1::1]/api')).toBe(false);
    expect(isValidExternalUrl('https://[2001:0::1]/api')).toBe(false);
    expect(isValidExternalUrl('https://user:pass@api.example.com/v1')).toBe(false);
    expect(isValidExternalUrl('https://api.example.com/v1')).toBe(true);
  });

  it('sanitizes XSS vectors in legacy weekly fallback HTML while preserving benign formatting', () => {
    const view = projectReviewAI({
      kind: 'weekly',
      status: 'idle',
      variant: 'unavailable',
      analysis: null,
      actionOwner: 'light',
      fallback: {
        kind: 'public-html',
        value: '<div class="light-weekly-fallback"><p>Safe <strong>summary</strong></p><img src=x onerror="alert(1)"><script>evil()</script><a href="javascript:alert(2)">link</a></div>',
      },
    });
    expect(view.fallback?.kind).toBe('weekly-public-fallback');
    if (view.fallback?.kind === 'weekly-public-fallback') {
      expect(view.fallback.html).toContain('<div class="light-weekly-fallback">');
      expect(view.fallback.html).toContain('<strong>summary</strong>');
      expect(view.fallback.html).not.toMatch(/<script|onerror|<img|javascript:/i);
    }

    // Exercise SSR token-scan fallback path (no DOMParser) against nested tag splicing.
    const origDOMParser = globalThis.DOMParser;
    try {
      (globalThis as { DOMParser?: unknown }).DOMParser = undefined;
      const ssr = projectReviewAI({
        kind: 'weekly',
        status: 'idle',
        variant: 'unavailable',
        analysis: null,
        actionOwner: 'light',
        fallback: {
          kind: 'public-html',
          value: '<div class="light-weekly-fallback"><scr<script>evil()</script>ipt>alert(1)</script><p>ok</p></div>',
        },
      });
      expect(ssr.fallback?.kind).toBe('weekly-public-fallback');
      if (ssr.fallback?.kind === 'weekly-public-fallback') {
        expect(ssr.fallback.html).toContain('<p>ok</p>');
        expect(ssr.fallback.html).not.toMatch(/<script|evil\(\)/i);
      }
    } finally {
      globalThis.DOMParser = origDOMParser;
    }
  });
});

describe('Photobiology & solar physics: action spectra, ozone UVC, eye/glass optics, PBM separation', () => {
  it('fails closed to zero irradiance on non-finite solar zenith angles and blocks UVC below 285 nm', () => {
    const nanSpec = reconstructSpectrum({ zenithDeg: Number.NaN });
    const infSpec = reconstructSpectrum({ zenithDeg: Number.POSITIVE_INFINITY });
    expect(nanSpec.irradiance.every(v => v === 0)).toBe(true);
    expect(infSpec.irradiance.every(v => v === 0)).toBe(true);

    const noon = reconstructSpectrum({ zenithDeg: 25, ozoneDU: 300, cloudCover: 0 });
    expect(noon.sourceKind).toBe('solar');
    // Ozone Hartley absorption must keep 280 nm near zero even at high sun.
    const idx280 = noon.wavelengths.indexOf(280);
    const idx310 = noon.wavelengths.indexOf(310);
    expect(idx280).toBeGreaterThanOrEqual(0);
    expect(noon.irradiance[idx280]!).toBeLessThan(noon.irradiance[idx310]! * 1e-4);
  });

  it('uses calibrated CIE 174 vitamin D, CIE S 026 melanopic, OPN5 ~380 nm (zero at 471 nm), and flat PBM bands', () => {
    expect(vitaminDAt(298)).toBeGreaterThan(0.95);
    expect(vitaminDAt(330)).toBeLessThan(0.001);
    expect(vitaminDAt(335)).toBe(0);
    expect(melanopicAt(490)).toBeGreaterThan(0.95);
    expect(melanopicAt(400)).toBeLessThan(0.1);
    expect(opn5At(380)).toBeGreaterThan(0.95);
    expect(opn5At(471)).toBe(0);
    expect(pbmRedAt(660)).toBe(1);
    expect(pbmRedAt(705)).toBe(0);
    expect(pbmNirAt(700)).toBe(0);
    expect(pbmNirAt(830)).toBe(1);
  });

  it('keeps solar sessions out of PBM device channels and enforces clear-glasses / direct eye optics', () => {
    const spec = reconstructSpectrum({ zenithDeg: 30, ozoneDU: 300, cloudCover: 0 });
    const bare = computeChannelDoses({
      spectrum: spec,
      durationMin: 20,
      bodyExposureFraction: 0.25,
      eyeExposure: { mode: 'direct', lensTint: 'dark', durationSec: 1200 },
    });
    const directClear = computeChannelDoses({
      spectrum: spec,
      durationMin: 20,
      bodyExposureFraction: 0.25,
      eyeExposure: { mode: 'direct', lensTint: 'clear', durationSec: 1200 },
    });
    const glasses = computeChannelDoses({
      spectrum: spec,
      durationMin: 20,
      bodyExposureFraction: 0.25,
      eyeExposure: { mode: 'clear-glasses', durationSec: 1200 },
    });
    expect(bare.pbm_red).toBe(0);
    expect(bare.pbm_nir).toBe(0);
    expect(bare.nir_solar).toBeGreaterThan(0);
    // Direct (bare eye) must ignore stale lensTint values.
    expect(bare.circadian).toBeCloseTo(directClear.circadian!, 6);
    expect(bare.violet_eye).toBeCloseTo(directClear.violet_eye!, 6);
    // Clear prescription eyewear blocks UV/near-violet much more than bare eyes.
    expect(glasses.violet_eye!).toBeLessThan(bare.violet_eye! * 0.5);
  });
});

describe('UV safety & therapeutic device dosing guardrails', () => {
  it('includes today UV device sessions in cumulativeMEDToday', () => {
    const now = Date.now();
    state.importedData = {
      entries: [],
      sunDefaults: { fitzpatrick: 'II', photosensitiveMeds: 'none' },
      sunSessions: [
        { id: 's1', startedAt: now - 30 * 60000, endedAt: now - 10 * 60000, safety: { sed: 1.0, medFraction: 0.4 } },
      ],
      deviceSessions: [
        { id: 'd1', startedAt: now - 5 * 60000, endedAt: now - 1 * 60000, safety: { hasUV: true, erythemalSED: 0.5 } },
      ],
    } as never;
    // Fitzpatrick II = 2.5 SED per MED → 0.4 (sun) + 0.5/2.5 (device = 0.2) = 0.6 MED
    const medFraction = cumulativeMEDToday() as number;
    expect(medFraction).toBeCloseTo(0.6, 2);
  });

  it('warns on high PBM fluence (>60 J/cm²), high irradiance (>100 mW/cm²), and late-evening SAD lamp sessions', () => {
    const hotPanel: LightDeviceRecord = {
      id: 'hot-panel',
      brand: 'Test',
      model: 'Hot Panel',
      type: 'red-nir',
      peakWavelengths: [660, 850],
      mwPerCm2At15cm: 120,
      recommendedDistanceCm: 15,
    };
    const highDose = computeDeviceSessionDoses({
      device: hotPanel,
      durationMin: 15,
      distanceCm: 15,
      bodyAreas: ['torso-front'],
    });
    expect(highDose.model.warnings.some(w => /100 mW\/cm²|thermal|irradiance/i.test(w))).toBe(true);
    expect(highDose.model.warnings.some(w => /60 J\/cm²|biphasic|Arndt-Schulz/i.test(w))).toBe(true);

    const sadLamp: LightDeviceRecord = {
      id: 'sad-lamp',
      brand: 'Test',
      model: 'SAD 10k',
      type: 'sad',
      lux: 10000,
      melanopicDER: 0.85,
      recommendedDistanceCm: 30,
      peakWavelengths: [460, 550],
    };
    const lateEvening = new Date(2026, 6, 10, 21, 30, 0).getTime();
    const sadDose = computeDeviceSessionDoses({
      device: sadLamp,
      durationMin: 20,
      distanceCm: 30,
      eyesProtected: false,
      startedAt: lateEvening,
    });
    expect(sadDose.model.warnings.some(w => /evening|melatonin|circadian|bedtime|sleep/i.test(w))).toBe(true);
  });

  it('scales measured UVI burn dose by selected mode share and warns when repeated placements exceed 60 J/cm²', () => {
    const { presets } = JSON.parse(readFileSync('data/light-device-presets.json', 'utf8')) as { presets: LightDeviceRecord[] };
    const maxi = presets.find(p => p.id === 'mitochondriak-maxi-uvb')!;
    const allOn = computeDeviceSessionDoses({ device: maxi, mode: 'all-on', durationMin: 3, distanceCm: 50, bodyAreas: ['torso-front'] });
    const uvaBlueOnly = computeDeviceSessionDoses({ device: maxi, mode: 'uva-blue-only', durationMin: 3, distanceCm: 50, bodyAreas: ['torso-front'] });
    expect(allOn.safety.erythemalSED!).toBeCloseTo(0.81, 2);
    expect(uvaBlueOnly.safety.erythemalSED!).toBeLessThan(allOn.safety.erythemalSED! * 0.05);

    // Each 10 min pass at 70 mW/cm² is 42 J/cm² (<60), but two passes on the same region total 84 J/cm² (>60).
    const panel: LightDeviceRecord = {
      id: 'repeat-panel',
      brand: 'Test',
      model: 'Repeat Panel',
      type: 'red-nir',
      peakWavelengths: [660, 850],
      mwPerCm2At15cm: 70,
      recommendedDistanceCm: 15,
    };
    const twoPasses = computeDeviceSessionDoses({
      device: panel,
      durationMin: 20,
      distanceCm: 15,
      bodyPlacements: [['torso-front'], ['torso-front']],
    });
    expect(twoPasses.model.warnings.some(w => /60 J\/cm²|Arndt–Schulz/i.test(w))).toBe(true);
  });
});

describe('Camera tools: temporal row-banding, phase-locked flicker, calibration versioning & McCamy CCT', () => {
  it('suppresses static spatial gradients while detecting both drifting and phase-locked flicker bands', () => {
    const w = 32, h = 64;
    const makeFrame = (phase: number, amplitude: number) => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        // Strong static vertical step (bright lamp top, dark ceiling bottom) + optional temporal wave
        const base = y < h / 2 ? 220 : 40;
        const wave = amplitude * Math.sin((2 * Math.PI * 4 * y) / h + phase);
        const val = Math.max(0, Math.min(255, Math.round(base + wave)));
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          data[i] = val; data[i + 1] = val; data[i + 2] = val; data[i + 3] = 255;
        }
      }
      return data;
    };
    const static1 = computeRowBanding(makeFrame(0, 0), w, h);
    const static2 = computeRowBanding(makeFrame(0, 0), w, h, static1.rowMeans);
    expect(static2.bandingRatio).toBeCloseTo(0, 4);
    expect(static2.stripes).toBe(0);

    const flicker1 = computeRowBanding(makeFrame(0, 35), w, h);
    const flicker2 = computeRowBanding(makeFrame(Math.PI / 2, 35), w, h, flicker1.rowMeans);
    expect(flicker2.bandingRatio).toBeGreaterThan(0.1);
    expect(flicker2.stripes).toBeGreaterThanOrEqual(3);

    // Matching-phase (phase-locked 120 Hz at 30/60 fps) periodic stripes must still be detected.
    const locked2 = computeRowBanding(makeFrame(0, 35), w, h, flicker1.rowMeans);
    expect(locked2.bandingRatio).toBeGreaterThan(0.1);
    expect(locked2.stripes).toBeGreaterThanOrEqual(2);

    // 2-cycle matching-phase flicker (e.g. 120 Hz at 60 fps) must also be detected.
    const makeTwoCycle = () => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        const val = Math.round(130 + 35 * Math.sin((2 * Math.PI * 2 * y) / h));
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          data[i] = val; data[i + 1] = val; data[i + 2] = val; data[i + 3] = 255;
        }
      }
      return data;
    };
    const twoCycle1 = computeRowBanding(makeTwoCycle(), w, h);
    const twoCycle2 = computeRowBanding(makeTwoCycle(), w, h, twoCycle1.rowMeans);
    expect(twoCycle2.bandingRatio).toBeGreaterThan(0.1);
    expect(twoCycle2.stripes).toBeGreaterThanOrEqual(2);
  });

  it('versions saved camera lux calibration so legacy pre-linearized factors require recalibration', () => {
    clearLuxCalibration();
    localStorage.setItem('labcharts-lux-calibration', '2.5');
    localStorage.setItem('labcharts-lux-calibration-confirmed', 'true');
    expect(isLuxCalibrationConfirmed()).toBe(false);
    expect(loadLuxCalibration()).toBe(1);
    saveLuxCalibration(1.75);
    expect(isLuxCalibrationConfirmed()).toBe(true);
    expect(loadLuxCalibration()).toBe(1.75);
    clearLuxCalibration();
  });

  it('estimates D65 white near 6500 K with low Duv and flags saturated non-Planckian colors with high Duv', () => {
    const white = estimateCCTMcCamy(200, 200, 200)!;
    expect(white).not.toBeNull();
    expect(white.cct).toBeGreaterThan(6000);
    expect(white.cct).toBeLessThan(7000);
    expect(white.duv).toBeLessThan(0.01);

    const magenta = estimateCCTMcCamy(240, 20, 240)!;
    expect(magenta).not.toBeNull();
    expect(magenta.duv).toBeGreaterThan(0.05);
  });
});

describe('Indoor environment, biomarker correlations & geolocation profile isolation', () => {
  it('treats empty eveningHoursAfterSunset string as unanswered and excludes bedrooms from daytime deficit', () => {
    expect(hasRoomEveningAnswer({ eveningHoursAfterSunset: '' as never })).toBe(false);
    expect(hasRoomEveningAnswer({ eveningHoursAfterSunset: 0 })).toBe(true);

    const bedroomOnly = computeIndoorBurdenForEnvironment({
      rooms: [{
        id: 'bed-1',
        name: 'Bedroom',
        primarySource: 'led-warm',
        daylightLevel: 'low',
        hoursOccupiedPerDay: 9,
        eveningHoursAfterSunset: 0.5,
      }],
      screens: [],
    });
    expect(bedroomOnly.color).toBe('green');
  });

  it('defaults correlations to 26 weeks, skips unlogged weeks, and invalidates cache on dose or value-only lab corrections', () => {
    const now = Date.now();
    const weekMs = 7 * 86400 * 1000;
    const entries = [2, 6, 10, 14].map((w, i) => ({
      date: new Date(now - w * weekMs).toISOString().slice(0, 10),
      markers: { 'vitamins.vitaminD': 20 + i * 10 },
    }));
    const sunSessions = [2, 6, 10, 14].map((w, i) => ({
      id: `s${i}`,
      endedAt: now - w * weekMs - 86400 * 1000,
      updatedAt: 1000,
      doses: { vitamin_d: 100 + i * 100 },
    }));
    state.currentProfile = 'audit-corr-test';
    state.importedData = { entries, sunSessions, deviceSessions: [] } as never;

    const direct = computeSunCorrelations();
    expect(direct.weeks).toBe(26);
    expect(direct.pairs.some(p => p.channel === 'vitamin_d' && p.biomarkerKey === 'vitamins.vitaminD' && p.r > 0.9)).toBe(true);

    const cached1 = getSunCorrelations();
    expect(cached1.pairs.some(p => p.channel === 'vitamin_d' && p.r > 0.9)).toBe(true);

    // Updating a session in place (same array length, bumped updatedAt) must bust the cache.
    sunSessions[0]!.doses.vitamin_d = 900;
    sunSessions[0]!.updatedAt = 2000;
    sunSessions[3]!.doses.vitamin_d = 50;
    sunSessions[3]!.updatedAt = 2000;
    const cached2 = getSunCorrelations();
    const pair2 = cached2.pairs.find(p => p.channel === 'vitamin_d' && p.biomarkerKey === 'vitamins.vitaminD');
    expect(!pair2 || pair2.r < 0.5).toBe(true);

    // Value-only lab correction (same date and marker key count) must also bust the cache.
    entries[0]!.markers['vitamins.vitaminD'] = 90;
    entries[3]!.markers['vitamins.vitaminD'] = 5;
    const cached3 = getSunCorrelations();
    const pair3 = cached3.pairs.find(p => p.channel === 'vitamin_d' && p.biomarkerKey === 'vitamins.vitaminD');
    expect(pair3?.r).toBeGreaterThan(0.5);
  });

  it('discards browser geolocation result if active profile switches while awaiting GPS', async () => {
    const origGeo = navigator.geolocation;
    let resolvePos!: (pos: GeolocationPosition) => void;
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition(success: (pos: GeolocationPosition) => void) {
          resolvePos = success;
        },
      },
    });
    try {
      sessionStorage.clear();
      state.currentProfile = 'profile-A';
      state.importedData = { entries: [], sunSessions: [] } as never;
      const pending = requestPreciseLocation();
      state.currentProfile = 'profile-B';
      resolvePos({
        coords: { latitude: 50.08, longitude: 14.43, altitude: 250, accuracy: 20 } as GeolocationCoordinates,
        timestamp: Date.now(),
      } as GeolocationPosition);
      const res = await pending;
      expect(res).toBeNull();
      expect(getSunCoords()).toBeNull();
    } finally {
      Object.defineProperty(navigator, 'geolocation', { configurable: true, value: origGeo });
      sessionStorage.clear();
    }
  });
});
