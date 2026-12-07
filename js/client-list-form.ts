import {tsStateStyles} from './ts-state-ui-inline-style-map.generated.js';
// client-list-form.js — Create/edit form owner for the Client List modal

import { state } from './state.js';
import {projectClientFormAvatar,projectClientFormTag,projectClientListForm} from './client-list-form-presentation.js';
import {renderClientFormAvatar,renderClientFormTagBody,renderClientListForm} from './client-list-form-rendering.js';
import {
  createProfile,
  detectLatitudeWithAI,
  getLatitudeFromLocation,
  getLocationCache,
  getProfileHeight,
  getProfiles,
  latitudeToBand,
  switchProfile,
  updateProfileMeta,
} from './profile.js';
import { LATITUDE_BANDS } from './constants.js';
import { getAvatarColor } from './nav.js';
import { isOfficialGetbasedHost } from './url-safety.js';
import {
  getClientHaplogroupList,
  navigateClientListRoute,
  refreshClientProfileButton,
  setClientManualHaplogroup,
  showClientListNotification,
} from './client-list-runtime.js';

interface ClientListFormCalls { closeClientList: () => unknown; renderClientList: () => unknown }
export type ClientListFormSnapshot = { [Key in keyof ClientListFormCalls]: unknown };
interface CachedLatitudeReader { lat?: unknown; latitude?: unknown }

const clientListFormRuntime: ClientListFormCalls = {
  closeClientList: () => {},
  renderClientList: () => {},
};

export function configureClientListFormRuntime(runtime: unknown = {}): ClientListFormSnapshot {
  const previous = { ...clientListFormRuntime };
  Object.assign(clientListFormRuntime, runtime);
  return previous;
}

let editingId: string | null = null;
let pendingAvatar: string | null | undefined;
let latitudeTimer: ReturnType<typeof setTimeout> | null = null;
let formSession = 0;
let savingForm = false;

export function isClientFormOpen(): boolean {
  const modal = typeof document !== 'undefined' ? document.getElementById('client-list-modal') : null;
  return Boolean(modal?.querySelector('.cl-form'));
}

export function resetClientListFormState() {
  if (latitudeTimer) {
    clearTimeout(latitudeTimer);
    latitudeTimer = null;
  }
  formSession++;
  editingId = null;
  pendingAvatar = undefined;
  savingForm = false;
}

function _clInput(id: string) {
  const el = document.getElementById(id);
  return el instanceof HTMLInputElement ? el : null;
}

function _clTextarea(id: string) {
  const el = document.getElementById(id);
  return el instanceof HTMLTextAreaElement ? el : null;
}

function _clSelectElement(id: string) {
  const el = document.getElementById(id);
  return el instanceof HTMLSelectElement ? el : null;
}

function _clTagText(pill: Element) {
  return Array.from(pill.childNodes)
    .filter(node => node.nodeType === 3)
    .map(node => node.textContent || '')
    .join('').trim();
}

function _resizeAvatar(file: File) {
  return new Promise<string>((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const revoke = () => { try { URL.revokeObjectURL(objectUrl); } catch {} };
    const img = new Image();
    img.onload = () => {
      revoke();
      const size = 80;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas 2D context is unavailable'));
        return;
      }
      const min = Math.min(img.width, img.height);
      const sx = (img.width - min) / 2;
      const sy = (img.height - min) / 2;
      ctx.drawImage(img, sx, sy, min, min, 0, 0, size, size);
      resolve(canvas.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = error => {
      revoke();
      reject(error);
    };
    img.src = objectUrl;
  });
}

const SAFE_FORM_AVATAR_RE = /^data:image\/(?:png|jpe?g|webp|gif|avif);base64,[A-Za-z0-9+/]+={0,2}$/i;
const MAX_FORM_AVATAR_CHARS = 512_000;

function _isSafeAvatarSrc(src: unknown) {
  return typeof src === 'string' && src.length <= MAX_FORM_AVATAR_CHARS && SAFE_FORM_AVATAR_RE.test(src);
}

function _isValidClientDob(dob: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return false;
  const [yearStr, monthStr, dayStr] = dob.split('-');
  const year = Number(yearStr), month = Number(monthStr), day = Number(dayStr);
  if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) return false;
  const today = new Date();
  const todayUtc = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return parsed.getTime() <= todayUtc;
}

export function openClientForm(profileId?: string) {
  if (latitudeTimer) {
    clearTimeout(latitudeTimer);
    latitudeTimer = null;
  }
  const session = ++formSession;
  editingId = profileId || null;
  pendingAvatar = undefined;
  savingForm = false;
  const modal = document.getElementById('client-list-modal');
  if (!modal) return;
  const profiles = getProfiles();
  const profile = profileId ? profiles.find(candidate => candidate.id === profileId) : null;
  const isActiveProfile = Boolean(profile && profile.id === state.currentProfile);

  const name = profile ? profile.name : '';
  const sex = profile ? (profile.sex || '') : '';
  const dob = profile ? (profile.dob || '') : '';
  const country = profile ? ((profile.location || {}).country || '') : '';
  const zip = profile ? ((profile.location || {}).zip || '') : '';
  const tags = profile ? (profile.tags || []) : [];
  const notes = profile ? (profile.notes || '') : '';
  const status = profile ? (profile.status || 'active') : 'active';
  const avatar = profile ? (profile.avatar || '') : '';
  const heightData = profile ? getProfileHeight(profile.id) : { height: null, unit: 'cm' };
  const heightUnit = heightData.unit === 'in' ? 'in' : 'cm';
  const heightValue = heightData.height == null || heightData.height === '' ? null : Number(heightData.height);
  const heightDisplay = heightValue != null && Number.isFinite(heightValue) && heightValue > 0 ? _clFormatHeightInput(heightValue, heightUnit) : '';

  const avatarColor = getAvatarColor(profile ? profile.id : 'new');
  const avatarInitial = (name || '?')[0]!.toUpperCase();
  const avatarPreview = projectClientFormAvatar(avatar, !!(avatar && _isSafeAvatarSrc(avatar)), avatarColor, avatarInitial);

  modal.innerHTML = renderClientListForm(projectClientListForm({
    editing:!!profile, avatar:avatarPreview, removeAvatar:!!(avatar && _isSafeAvatarSrc(avatar)),
    readCount:()=>profile ? profile.name || 'Profile' : 'Create a local profile',
    name, sex, dob, country, zip, tags, notes, status, heightUnit, heightDisplay,
    officialHost:isOfficialGetbasedHost, readHaplogroups:getClientHaplogroupList,
    readSelectedHaplogroup:()=>isActiveProfile ? state.importedData?.genetics?.mtdna?.haplogroup : undefined,
    readCouplingLabel:()=>isActiveProfile ? state.importedData?.genetics?.mtdna?.coupling?.shortLabel : undefined,
  }));
  requestAnimationFrame(() => {
    if (session !== formSession) return;
    _clUpdateLat();
    _clUpdateBMI();
  });
}

function _clGoToHealthMetrics(event: Event) {
  event.preventDefault();
  clientListFormRuntime.closeClientList();
  navigateClientListRoute('dashboard');
  requestAnimationFrame(() => {
    document.getElementById('wearable-strip')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

async function _clSaveForm(event: Event) {
  event.preventDefault();
  if (savingForm) return;
  const name = (_clInput('cl-name')?.value || '').trim();
  if (!name) return;
  const sexButton = document.querySelector('#cl-sex-toggle .sex-toggle-btn.active');
  const rawSex = sexButton instanceof HTMLElement ? sexButton.dataset.sex || null : null;
  const sex = rawSex === 'male' || rawSex === 'female' ? rawSex : null;
  const dobRaw = (_clInput('cl-dob')?.value || '').trim();
  if (dobRaw && !_isValidClientDob(dobRaw)) {
    showClientListNotification('Enter a valid date of birth that is not in the future.', 'error');
    return;
  }
  const dob = dobRaw || null;
  const country = (_clInput('cl-country')?.value || '').trim();
  const zip = (_clInput('cl-zip')?.value || '').trim();
  const notes = (_clTextarea('cl-notes')?.value || '').trim();
  const statusRadio = document.querySelector('input[name="cl-status"]:checked');
  const rawStatus = statusRadio instanceof HTMLInputElement ? statusRadio.value : 'active';
  const status = rawStatus === 'flagged' || rawStatus === 'archived' ? rawStatus : 'active';

  const tags: string[] = [];
  document.querySelectorAll('#cl-tags-wrap .cl-tag-pill').forEach(pill => {
    const text = _clTagText(pill);
    if (text && !tags.includes(text)) tags.push(text);
  });

  const heightText = (_clInput('cl-height')?.value || '').trim();
  const heightRaw = parseFloat(heightText);
  const heightUnit = _clInput('cl-height-unit')?.value === 'in' ? 'in' : 'cm';
  let height: number | null = null;
  if (heightText) {
    if (!Number.isFinite(heightRaw) || heightRaw <= 0) {
      showClientListNotification('Enter a valid positive height.', 'error');
      return;
    }
    height = heightRaw ? (heightUnit === 'in' ? Math.round(heightRaw * 2.54 * 10) / 10 : Math.round(heightRaw)) : null;
    if (height == null || height < 30 || height > 300) {
      showClientListNotification('Height must be between 30 cm and 300 cm.', 'error');
      return;
    }
  }

  const avatarUpdate: { avatar?: string | null } = {};
  if (pendingAvatar !== undefined) avatarUpdate.avatar = pendingAvatar;

  const targetId = editingId;
  const session = formSession;
  savingForm = true;
  try {
    if (targetId) {
      const updated = await updateProfileMeta(targetId, { name, sex, dob, location: { country, zip }, tags, notes, status, height, heightUnit, ...avatarUpdate });
      if (!updated) return;
      if (targetId === state.currentProfile) {
        if (sex !== undefined) state.profileSex = sex;
        if (dob !== undefined) state.profileDob = dob;
      }
      await refreshClientProfileButton();
      showClientListNotification(`"${name}" updated`, 'info');
    } else {
      const id = await createProfile(name, { sex, dob, location: { country, zip }, tags, notes, status, height, heightUnit, ...avatarUpdate });
      await switchProfile(id);
      await refreshClientProfileButton();
      showClientListNotification(`"${name}" created`, 'success');
    }
    if (session === formSession) {
      resetClientListFormState();
      clientListFormRuntime.renderClientList();
    }
  } catch {
    // The profile persistence boundary reports the actionable storage error.
    // Keep the populated form open so the user can retry without data loss.
  } finally {
    if (session === formSession) savingForm = false;
  }
}

async function _clHaplogroupChanged() {
  const select = _clSelectElement('cl-haplogroup');
  const label = document.getElementById('cl-hg-coupling');
  if (!select) return;
  const haplogroup = select.value;
  if (!haplogroup) {
    if (label) label.textContent = '';
    return;
  }
  if (!editingId || editingId !== state.currentProfile) {
    select.value = '';
    if (label) label.textContent = '';
    showClientListNotification('Switch to this profile first to set its mtDNA haplogroup.', 'info');
    return;
  }
  const session = formSession;
  const targetId = editingId;
  await setClientManualHaplogroup(haplogroup);
  if (session !== formSession || state.currentProfile !== targetId) return;
  const mitochondrial = state.importedData?.genetics?.mtdna;
  if (label) label.textContent = mitochondrial?.coupling?.shortLabel || '';
}

async function _clAvatarChanged(input: HTMLInputElement) {
  const file = input.files?.[0];
  if (!file) return;
  const session = formSession;
  try {
    const dataUrl = await _resizeAvatar(file);
    if (session !== formSession) return;
    pendingAvatar = dataUrl;
    const container = document.querySelector('.cl-avatar-picker');
    if (container) {
      container.innerHTML = renderClientFormAvatar(projectClientFormAvatar(dataUrl, true, '', ''));
    }
    if (!document.querySelector('.cl-avatar-remove')) {
      const row = document.querySelector('.cl-avatar-row');
      if (row) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'cl-avatar-remove';
        button.textContent = 'Remove photo';
        button.setAttribute('data-cl-action', 'remove-avatar');
        row.appendChild(button);
      }
    }
  } catch {
    if (session === formSession) showClientListNotification('Could not load image', 'error');
  }
  input.value = '';
}

function _clRemoveAvatar() {
  pendingAvatar = null;
  const container = document.querySelector('.cl-avatar-picker');
  if (container) {
    const color = getAvatarColor(editingId || 'new');
    const nameInput = _clInput('cl-name');
    const initial = ((nameInput?.value || '?')[0]!).toUpperCase();
    container.innerHTML = renderClientFormAvatar(projectClientFormAvatar('', false, color, initial));
  }
  document.querySelector('.cl-avatar-remove')?.remove();
}

function _clSetSex(sex: string) {
  document.querySelectorAll('#cl-sex-toggle .sex-toggle-btn').forEach(button => {
    if (button instanceof HTMLElement) button.classList.toggle('active', button.dataset.sex === sex);
  });
}

function _clShowLat(element: HTMLElement, latitude: number, suffix: unknown) {
  const band = latitudeToBand(latitude);
  element.style.color = tsStateStyles.successColor;
  element.textContent = '\u2713 ' + Math.abs(Math.round(latitude)) + '\u00b0' + (latitude >= 0 ? 'N' : 'S') + ' \u2014 ' + LATITUDE_BANDS[band] + (suffix || '');
}

function _clCachedLatitude(value: unknown) {
  if (Number.isFinite(value)) return Number(value);
  const latitude = Number((value as CachedLatitudeReader | null | undefined)?.lat ?? (value as CachedLatitudeReader | null | undefined)?.latitude);
  return Number.isFinite(latitude) ? latitude : null;
}

function _clUpdateLat() {
  const country = (_clInput('cl-country')?.value || '').trim();
  const zip = (_clInput('cl-zip')?.value || '').trim();
  const element = document.getElementById('cl-lat-display');
  if (!element) return;
  if (!country) {
    element.textContent = '';
    return;
  }

  const cache = getLocationCache();
  const cacheKey = (country + '|' + zip).toLowerCase();
  const cached = cache[cacheKey];
  const cachedLatitude = _clCachedLatitude(cached);

  if (cachedLatitude !== null) {
    const countryLatitude = zip ? _clCachedLatitude(cache[(country + '|').toLowerCase()]) : null;
    let zipSuffix = '';
    if (zip) zipSuffix = countryLatitude !== null && Math.round(cachedLatitude) === Math.round(countryLatitude) ? ' (home area)' : ' (postal area)';
    _clShowLat(element, cachedLatitude, zipSuffix);
    return;
  }

  const countryOnly = zip ? _clCachedLatitude(cache[(country + '|').toLowerCase()]) : null;
  if (isOfficialGetbasedHost()) {
    const bandLabel = getLatitudeFromLocation(country, '');
    if (bandLabel) {
      element.style.color = tsStateStyles.successColor;
      element.textContent = `✓ ${bandLabel}${zip ? ' — postal code stays local' : ''}`;
    } else {
      element.style.color = tsStateStyles.mutedColor;
      element.textContent = 'Country not recognized — try the full name';
    }
    return;
  }
  if (countryOnly !== null) {
    _clShowLat(element, countryOnly, ' \u2014 refining with ZIP\u2026');
  } else {
    const bandLabel = getLatitudeFromLocation(country, zip);
    if (bandLabel) {
      element.style.color = tsStateStyles.successColor;
      element.textContent = '\u2713 ' + bandLabel + (zip ? ' \u2014 resolving postal area\u2026' : '');
    } else if (zip) {
      element.style.color = tsStateStyles.mutedColor;
      element.textContent = 'Resolving postal area\u2026';
    } else {
      element.style.color = tsStateStyles.mutedColor;
      element.textContent = 'Country not recognized \u2014 try the full name';
    }
  }

  if (latitudeTimer) clearTimeout(latitudeTimer);
  const session = formSession;
  latitudeTimer = setTimeout(() => {
    if (!zip) return;
    detectLatitudeWithAI(country, zip).then(() => {
      if (session !== formSession) return;
      const currentCountry = (_clInput('cl-country')?.value || '').trim();
      const currentZip = (_clInput('cl-zip')?.value || '').trim();
      if (currentCountry.toLowerCase() !== country.toLowerCase() || currentZip.toLowerCase() !== zip.toLowerCase()) return;
      const freshCache = getLocationCache();
      const updated = _clCachedLatitude(freshCache[(country + '|' + zip).toLowerCase()]);
      if (updated === null) return;
      const display = document.getElementById('cl-lat-display');
      if (display) _clShowLat(display, updated, ' (postal area)');
    });
  }, 1500);
}

function _clTagKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  const value = input.value.trim();
  if (!value) return;
  const existing: string[] = [];
  document.querySelectorAll('#cl-tags-wrap .cl-tag-pill').forEach(pill => {
    existing.push(_clTagText(pill).toLowerCase());
  });
  if (existing.includes(value.toLowerCase())) {
    input.value = '';
    return;
  }
  const wrap = document.getElementById('cl-tags-wrap');
  if (!wrap) return;
  const pill = document.createElement('span');
  pill.className = 'cl-tag-pill';
  pill.innerHTML = renderClientFormTagBody(projectClientFormTag(value));
  wrap.insertBefore(pill, input);
  input.value = '';
}

function _clRemoveTag(button: Element) {
  button.parentElement?.remove();
}

function _clBackToList() {
  resetClientListFormState();
  clientListFormRuntime.renderClientList();
}

function _clUpdateBMI() {
  const element = document.getElementById('cl-bmi-display');
  if (!element) return;
  const heightRaw = parseFloat(_clInput('cl-height')?.value || '');
  const heightUnit = _clInput('cl-height-unit')?.value === 'in' ? 'in' : 'cm';
  const heightCm = Number.isFinite(heightRaw) && heightRaw > 0 ? (heightUnit === 'in' ? heightRaw * 2.54 : heightRaw) : null;
  const weightKg = editingId && editingId === state.currentProfile
    ? (state.importedData?.wearableSummary?.metrics?.weight?.latest ?? null)
    : null;

  if (heightCm && weightKg && Number.isFinite(weightKg) && weightKg > 0) {
    const heightMeters = heightCm / 100;
    const bmi = weightKg / (heightMeters * heightMeters);
    let category = '> 30';
    if (bmi < 18.5) category = '< 18.5';
    else if (bmi < 25) category = 'normal';
    else if (bmi < 30) category = '25–30';
    element.className = 'mc-auto-value';
    element.textContent = `${bmi.toFixed(1)} (${category})`;
  } else {
    element.className = 'mc-auto-value mc-auto-pending';
    element.textContent = heightCm ? 'add weight' : weightKg ? 'add height' : '--';
  }
}

function _clFormatHeightInput(heightCm: number, unit: string) {
  return unit === 'in' ? (heightCm / 2.54).toFixed(1) : String(Math.round(heightCm));
}

function _clHeightUnitChanged() {
  const input = _clInput('cl-height');
  const hidden = _clInput('cl-height-unit');
  const toggle = document.getElementById('cl-height-unit-toggle');
  if (!input || !hidden || !toggle) return;
  const current = hidden.value;
  const next = current === 'cm' ? 'in' : 'cm';
  const value = parseFloat(input.value);
  if (Number.isFinite(value) && value > 0) {
    const heightCm = current === 'in' ? value * 2.54 : value;
    input.value = _clFormatHeightInput(heightCm, next);
  }
  input.placeholder = next === 'in' ? 'inches' : 'cm';
  input.step = next === 'in' ? '0.1' : '1';
  hidden.value = next;
  toggle.textContent = next;
  toggle.dataset.unit = next;
  _clUpdateBMI();
}

function _clickFileInput(id: string) {
  const input = document.getElementById(id);
  if (input instanceof HTMLInputElement) input.click();
}

export function handleClientFormClick(action: string, actionElement: HTMLElement, event: Event) {
  if (action === 'back-to-list') _clBackToList();
  else if (action === 'choose-avatar') _clickFileInput('cl-avatar-input');
  else if (action === 'remove-avatar') _clRemoveAvatar();
  else if (action === 'set-sex') _clSetSex(actionElement.dataset.clSex || '');
  else if (action === 'remove-tag') _clRemoveTag(actionElement);
  else if (action === 'height-unit') _clHeightUnitChanged();
  else if (action === 'health-metrics') _clGoToHealthMetrics(event);
  else return false;
  return true;
}

export function handleClientFormInput(action: string) {
  if (action === 'update-lat') _clUpdateLat();
  else if (action === 'update-bmi') _clUpdateBMI();
  else return false;
  return true;
}

export function handleClientFormChange(action: string, element: HTMLElement) {
  if (action === 'avatar-changed' && element instanceof HTMLInputElement) {
    _clAvatarChanged(element);
  } else if (action === 'haplogroup-changed') {
    _clHaplogroupChanged();
  } else {
    return false;
  }
  return true;
}

export function handleClientFormSubmit(action: string, event: Event) {
  if (action !== 'save-form') return false;
  void _clSaveForm(event);
  return true;
}

export function handleClientFormKeydown(action: string, event: KeyboardEvent) {
  if (action === 'tag-input') {
    _clTagKeydown(event);
    return true;
  }
  if (action !== 'choose-avatar') return false;
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    _clickFileInput('cl-avatar-input');
  }
  return true;
}
