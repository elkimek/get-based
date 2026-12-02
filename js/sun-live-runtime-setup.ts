// Minimal native timer wiring for chat controls used before the Light facade loads.
import { configureSunActiveSession, stageSunLiveSlice, setSunLiveState, clearSunLiveState, resetSunActiveSessionState } from './sun-active-session.js';
import { configureSunSessionsStore, getSessions, getActiveSession, persistActiveSunSlice, _applyAtmOverrides } from './sun-sessions-store.js';
import { hasPendingSunSessionWrites } from './sun-session-record-store.js';
import { getSunCoords } from './sun-location.js';
import { fetchAtmosphere, interpolateAtmosphere, solarZenithAngle } from './sun-uvdata.js';
import { reconstructSpectrum, computeChannelDoses, erythemalSED, ocularActinicUVdose, fractionOfMED, vitaminDIU, vitaminDIUPerSession } from './sun-spectrum.js';
import { _normalizePSMTier, photosensitiveMedScale } from './sun-session-model.js';

let _profileResetBound = false;

export function initializeSunLiveRuntime() {
  configureSunSessionsStore({ commitCurrentSlice: row => stageSunLiveSlice(row)?.publish, setLiveState: setSunLiveState, clearLiveState: clearSunLiveState });
  configureSunActiveSession({ getSessions, getActiveSession, getSunCoords, fetchAtmosphere, interpolateAtmosphere, solarZenithAngle,
    reconstructSpectrum, computeChannelDoses, erythemalSED, ocularActinicUVdose, fractionOfMED,
    vitaminDIU, vitaminDIUPerSession, normalizePSMTier: _normalizePSMTier, photosensitiveMedScale,
    applyAtmOverrides: _applyAtmOverrides,
    canPersistActiveSlice: () => !hasPendingSunSessionWrites(), persistActiveSlice: persistActiveSunSlice });
  if (!_profileResetBound && typeof globalThis.addEventListener === 'function') {
    _profileResetBound = true;
    globalThis.addEventListener('labcharts-profile-switched', () => resetSunActiveSessionState());
  }
}
