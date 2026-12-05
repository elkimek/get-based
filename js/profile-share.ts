import type { ShareLocation, RawExportOperations, ShareEnvelopeReader, ShareEnvelope, EncryptShareOptions, CreateProfileShareOptions, ShareResultReader, ShareFormTarget, ShareControl, ShareClickTarget, CreatedShareOperations } from '../types/profile-share.js';
// profile-share.js — encrypted single-profile share links

import { getProfileShareRecords, getShareRecord, saveShareRecord, removeShareRecord, hydrateShareHistory } from './profile-share-history.js';
import { getErrorMessage } from './caught-error.js';
import { state } from './state.js';
import { getProfiles } from './profile.js';
import { buildClientExportObject, loadExportImportModule } from './export.js';
import { showNotification } from './utils.js';
import { renderActiveShare, projectActiveShare, projectCreateShare, renderResultShare, renderShareShell, type ShareBodyView } from './profile-share-presentation.js';
import { openAppendedModalOverlay, removeModalOverlay } from './modal-lifecycle.js';
import { addUtilsRuntimeListener } from './utils-runtime.js';

export const PROFILE_SHARE_SCHEMA = 'getbased-profile-share';
export const PROFILE_SHARE_VERSION = 1;
export const PROFILE_SHARE_KDF_ITERATIONS = 600000;
export const PROFILE_SHARE_MIN_KDF_ITERATIONS = 100000;
export const PROFILE_SHARE_MAX_DAYS = 30;
export const PROFILE_SHARE_MAX_DECOMPRESSED_BYTES = 37_500_000;
const OPERATED_PROFILE_SHARE_API = 'https://shares.getbased.health/api/share';
const OPERATED_PROFILE_SHARE_ID_PREFIX = 'vps1_';
const OPERATED_PROFILE_SHARE_ID_RE = /^vps1_[A-Za-z0-9_-]{24}$/;
const OPERATED_PROFILE_SHARE_HOSTS = new Set([
  'getbased.health',
  'www.getbased.health',
  'app.getbased.health',
  'beta.getbased.health',
  'get-based.vercel.app',
]);

export function getProfileShareApiUrl(locationLike: ShareLocation | null | undefined = globalThis.location, shareId: unknown = '') {
  const hostname = String(locationLike?.hostname || '').toLowerCase();
  return OPERATED_PROFILE_SHARE_HOSTS.has(hostname) && OPERATED_PROFILE_SHARE_ID_RE.test(shareId as string)
    ? OPERATED_PROFILE_SHARE_API
    : '/api/share';
}

export const PROFILE_SHARE_API = getProfileShareApiUrl(
  globalThis.location,
  `${OPERATED_PROFILE_SHARE_ID_PREFIX}${'A'.repeat(24)}`,
);

const SHARE_ID_RE = /^[A-Za-z0-9_-]{20,80}$/;
const SHARE_OVERLAY_ID = 'profile-share-overlay';
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

function getCrypto() {
  const c = globalThis.crypto;
  if (!c?.subtle || typeof c.getRandomValues !== 'function') {
    throw new Error('Encrypted sharing requires Web Crypto support.');
  }
  return c;
}

function randomBytes(size: number) {
  const bytes = new Uint8Array(size);
  getCrypto().getRandomValues(bytes);
  return bytes;
}

function bytesToBase64Url(bytes: Uint8Array<ArrayBuffer>) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.slice(i, i + 0x8000));
  }
  const base64 = typeof btoa === 'function'
    ? btoa(binary)
    : Buffer.from(bytes).toString('base64');
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(value: unknown) {
  const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = typeof atob === 'function'
    ? atob(padded)
    : Buffer.from(padded, 'base64').toString('binary');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function createProfileShareId() {
  return `${OPERATED_PROFILE_SHARE_ID_PREFIX}${bytesToBase64Url(randomBytes(18))}`;
}

export function generateProfileSharePassword() {
  const token = bytesToBase64Url(randomBytes(24));
  return (token.match(/.{1,6}/g) || [token]).join('-');
}

function generateProfileShareManageToken() {
  return bytesToBase64Url(randomBytes(24));
}

async function sha256Hex(value: unknown) {
  const digest = await getCrypto().subtle.digest('SHA-256', TEXT_ENCODER.encode(String(value || '')));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function deriveShareKey(secret: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const c = getCrypto();
  const material = await c.subtle.importKey('raw', TEXT_ENCODER.encode(secret), 'PBKDF2', false, ['deriveKey']);
  return c.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function compressJsonText(text: string) {
  const bytes = TEXT_ENCODER.encode(text);
  if (typeof CompressionStream !== 'function' || typeof Blob !== 'function' || typeof Response !== 'function') {
    return { compression: 'none', bytes };
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
  return { compression: 'gzip', bytes: compressed };
}

async function decompressJsonBytes(bytes: Uint8Array<ArrayBuffer>, compression: unknown) {
  if (!compression || compression === 'none') {
    if (bytes.byteLength > PROFILE_SHARE_MAX_DECOMPRESSED_BYTES) throw new Error('Shared profile is too large to import.');
    return TEXT_DECODER.decode(bytes);
  }
  if (compression !== 'gzip') throw new Error('Unsupported share compression.');
  if (typeof DecompressionStream !== 'function' || typeof Blob !== 'function') {
    throw new Error('This browser cannot decompress the shared profile.');
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const reader = stream.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      totalBytes += chunk.byteLength;
      if (totalBytes > PROFILE_SHARE_MAX_DECOMPRESSED_BYTES) {
        try { await reader.cancel(); } catch {}
        throw new Error('Shared profile is too large to import.');
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  const decompressed = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    decompressed.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return TEXT_DECODER.decode(decompressed);
}

function clampExpiryDays(days: unknown) {
  const parsed = Number(days);
  if (!Number.isFinite(parsed)) return 7;
  return Math.min(PROFILE_SHARE_MAX_DAYS, Math.max(1, Math.round(parsed)));
}

function isoDaysFromNow(days: unknown) {
  const expires = new Date(Date.now() + clampExpiryDays(days) * 24 * 60 * 60 * 1000);
  return expires.toISOString();
}

function validateSharePassword(value: unknown) {
  const trimmed = String(value || '').trim();
  if (trimmed.length < 12) throw new Error('Use a password of at least 12 characters.');
  return trimmed;
}

export function buildProfileShareUrl(id: unknown, loc: ShareLocation | null | undefined = globalThis.location) {
  if (!SHARE_ID_RE.test(id as string)) throw new Error('Invalid share id.');
  const base = loc
    ? new URL((loc.pathname || '/') as string, (loc.origin || 'http://localhost') as string)
    : new URL('/', 'http://localhost');
  base.hash = `share/${id}`;
  return base.toString();
}

export function parseProfileShareIdFromLocation(loc: ShareLocation | null | undefined = globalThis.location) {
  if (!loc) return '';
  const hash = String(loc.hash || '').replace(/^#\/?/, '');
  let match = /^share\/([A-Za-z0-9_-]{20,80})$/.exec(hash);
  if (match) return match[1]!;
  match = /^share=([A-Za-z0-9_-]{20,80})$/.exec(hash);
  if (match) return match[1]!;
  try {
    const url = new URL((loc.href || String(loc)) as string);
    const id = url.searchParams.get('share');
    return SHARE_ID_RE.test((id || '') as string) ? id : '';
  } catch {
    return '';
  }
}

function validateClientExportObject(exportObj: unknown) {
  if (!exportObj || typeof exportObj !== 'object') throw new Error('Invalid shared profile.');
  if ((exportObj as RawExportOperations).version !== 2) throw new Error('Unsupported shared profile version.');
  if (!(exportObj as RawExportOperations).profile?.name || typeof (exportObj as RawExportOperations).profile.name !== 'string') throw new Error('Shared profile is missing profile metadata.');
  if (!Array.isArray((exportObj as RawExportOperations).entries)) throw new Error('Shared profile is missing lab entries.');
  if (['type', 'format', 'profiles', 'settings', 'wallet'].some(key => Object.hasOwn(exportObj, key))) throw new Error('Invalid shared profile format.');
  return exportObj;
}

function buildShareEnvelopeAad(schema: string, version: number, expiresAt: string, compression: string, shareId?: string) {
  return TEXT_ENCODER.encode(JSON.stringify({
    schema,
    version,
    expiresAt,
    compression,
    ...(shareId ? { id: shareId } : {}),
  }));
}

export async function encryptProfileShareEnvelope(exportObj: unknown, secret: unknown, options: EncryptShareOptions = {}): Promise<ShareEnvelope> {
  validateClientExportObject(exportObj);
  const shareSecret = validateSharePassword(secret);
  const c = getCrypto();
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const requestedIterations = Number(options.iterations);
  const iterations = Number.isFinite(requestedIterations)
    ? Math.min(PROFILE_SHARE_KDF_ITERATIONS, Math.max(PROFILE_SHARE_MIN_KDF_ITERATIONS, Math.round(requestedIterations)))
    : PROFILE_SHARE_KDF_ITERATIONS;
  const expiresAt = String(options.expiresAt || isoDaysFromNow(options.expiresDays || 7));
  const shareId = typeof options.id === 'string' && SHARE_ID_RE.test(options.id) ? options.id : '';
  const { compression, bytes } = await compressJsonText(JSON.stringify(exportObj));
  const key = await deriveShareKey(shareSecret, salt, iterations);
  const additionalData = buildShareEnvelopeAad(PROFILE_SHARE_SCHEMA, PROFILE_SHARE_VERSION, expiresAt, compression, shareId || undefined);
  const ciphertext = new Uint8Array(await c.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, bytes));
  return {
    schema: PROFILE_SHARE_SCHEMA,
    version: PROFILE_SHARE_VERSION,
    createdAt: new Date().toISOString(),
    expiresAt,
    aad: shareId ? 'v1:id' : 'v1',
    kdf: {
      name: 'PBKDF2',
      hash: 'SHA-256',
      iterations,
      salt: bytesToBase64Url(salt),
    },
    cipher: {
      name: 'AES-GCM',
      iv: bytesToBase64Url(iv),
    },
    compression,
    ciphertext: bytesToBase64Url(ciphertext),
  };
}

export async function decryptProfileShareEnvelope(envelope: unknown, secret: unknown, expectedShareId = ''): Promise<unknown> {
  const shareSecret = validateSharePassword(secret);
  const reader = envelope as ShareEnvelopeReader;
  if (!envelope || reader.schema !== PROFILE_SHARE_SCHEMA || reader.version !== PROFILE_SHARE_VERSION) {
    throw new Error('Invalid shared profile link.');
  }
  const expiresAt = String(reader.expiresAt || '');
  const expiresAtMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
    throw new Error('This shared profile link has expired.');
  }
  const kdf = (reader.kdf || {}) as NonNullable<ShareEnvelopeReader['kdf']>;
  const cipher = (reader.cipher || {}) as NonNullable<ShareEnvelopeReader['cipher']>;
  if (kdf.name !== 'PBKDF2' || kdf.hash !== 'SHA-256' || cipher.name !== 'AES-GCM') {
    throw new Error('Unsupported shared profile encryption.');
  }
  const salt = base64UrlToBytes(kdf.salt);
  const iv = base64UrlToBytes(cipher.iv);
  if (salt.length < 16 || iv.length !== 12) {
    throw new Error('Invalid shared profile encryption settings.');
  }
  const ciphertext = base64UrlToBytes(reader.ciphertext);
  const iterations = Number(kdf.iterations);
  if (!Number.isInteger(iterations) || iterations < PROFILE_SHARE_MIN_KDF_ITERATIONS || iterations > PROFILE_SHARE_KDF_ITERATIONS) throw new Error('Invalid shared profile encryption settings.');
  const compression = reader.compression;
  if (compression && compression !== 'none' && compression !== 'gzip') {
    throw new Error('Unsupported share compression.');
  }
  const aadMode = typeof reader.aad === 'string' ? reader.aad : '';
  if (aadMode && aadMode !== 'v1' && aadMode !== 'v1:id') {
    throw new Error('Invalid shared profile encryption settings.');
  }
  if (aadMode === 'v1:id' && !SHARE_ID_RE.test(expectedShareId)) {
    throw new Error('Could not decrypt shared profile.');
  }
  const additionalData = aadMode
    ? buildShareEnvelopeAad(
      PROFILE_SHARE_SCHEMA,
      PROFILE_SHARE_VERSION,
      expiresAt,
      String(compression || 'none'),
      aadMode === 'v1:id' ? expectedShareId : undefined,
    )
    : undefined;
  const key = await deriveShareKey(shareSecret, salt, iterations);
  let plaintextBytes;
  try {
    plaintextBytes = new Uint8Array(await getCrypto().subtle.decrypt(
      additionalData ? { name: 'AES-GCM', iv, additionalData } : { name: 'AES-GCM', iv },
      key,
      ciphertext,
    ));
  } catch {
    throw new Error('Could not decrypt shared profile.');
  }
  const jsonText = await decompressJsonBytes(plaintextBytes, compression);
  return validateClientExportObject(JSON.parse(jsonText));
}

async function postProfileShare(id: unknown, envelope: ShareEnvelope, manageTokenHash: string) {
  const response = await fetch(getProfileShareApiUrl(globalThis.location, id), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, envelope, manageTokenHash }),
  });
  let body: { error?: unknown; envelope?: unknown } | null = null;
  try { body = await response.json() as { error?: unknown; envelope?: unknown } | null; } catch {}
  if (!response.ok) {
    if (response.status >= 400 && response.status < 500) await removeShareRecord(String(id));
    throw new Error((body?.error || `Share failed (${response.status})`) as string);
  }
  return body || {};
}

async function fetchProfileShareEnvelope(id: unknown) {
  if (!SHARE_ID_RE.test(id as string)) throw new Error('Invalid share id.');
  const apiUrl = getProfileShareApiUrl(globalThis.location, id);
  const response = await fetch(`${apiUrl}?id=${encodeURIComponent(id as string)}`);
  let body: { error?: unknown; envelope?: unknown } | null = null;
  try { body = await response.json() as { error?: unknown; envelope?: unknown } | null; } catch {}
  if (!response.ok) throw new Error((body?.error || `Share could not be loaded (${response.status})`) as string);
  if (!body?.envelope) throw new Error('Shared profile payload is missing.');
  return body.envelope;
}

async function deleteProfileShareEnvelope(id: unknown, manageToken: unknown = '') {
  if (!SHARE_ID_RE.test(id as string)) throw new Error('Invalid share id.');
  const apiUrl = getProfileShareApiUrl(globalThis.location, id);
  const response = await fetch(`${apiUrl}?id=${encodeURIComponent(id as string)}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ manageToken }),
  });
  let body: { error?: unknown; envelope?: unknown } | null = null;
  try { body = await response.json() as { error?: unknown; envelope?: unknown } | null; } catch {}
  if (!response.ok && response.status !== 404 && response.status !== 410) throw new Error((body?.error || `Could not stop sharing (${response.status})`) as string);
  return body || {};
}

function stripEMFPhotosForShare(emf: unknown) {
  if (!emf || typeof emf !== 'object' || Array.isArray(emf)) return emf;
  const record = emf as Record<string, unknown>;
  const stripRoom = (room: unknown) => {
    if (!room || typeof room !== 'object' || Array.isArray(room)) return room;
    const { photos: _photos, editHistory: _roomHistory, ...rest } = room as Record<string, unknown>;
    return rest;
  };
  const { photos: _topPhotos, editHistory: _topHistory, ...baseRecord } = record;
  const next: Record<string, unknown> = { ...baseRecord };
  if (Array.isArray(record.assessments)) {
    next.assessments = record.assessments.map(assessment => {
      if (!assessment || typeof assessment !== 'object' || Array.isArray(assessment)) return assessment;
      const { photos: _assessmentPhotos, editHistory: _editHistory, ...rest } = assessment as Record<string, unknown>;
      return {
        ...rest,
        ...(Array.isArray(rest.rooms) ? { rooms: rest.rooms.map(stripRoom) } : {}),
      };
    });
  }
  if (Array.isArray(record.rooms)) {
    next.rooms = record.rooms.map(stripRoom);
  }
  return next;
}

export async function createProfileShare({ profileId = state.currentProfile, password, expiresDays = 7 }: CreateProfileShareOptions = {}) {
  const secret = validateSharePassword(password);
  const id = createProfileShareId();
  const manageToken = generateProfileShareManageToken();
  const manageTokenHash = await sha256Hex(manageToken);
  // Relay-backed shares exclude meals/photos; only explicit local JSON backups include them.
  const exportObj = await buildClientExportObject(profileId, false, false);
  if (exportObj.emfAssessment) {
    exportObj.emfAssessment = stripEMFPhotosForShare(exportObj.emfAssessment);
  }
  const envelope = await encryptProfileShareEnvelope(exportObj, secret, { expiresDays: clampExpiryDays(expiresDays), id });
  const result = {
    id,
    shareUrl: buildProfileShareUrl(id),
    password: secret,
    manageToken,
    expiresAt: (envelope as ShareEnvelopeReader).expiresAt,
    profileName: (exportObj as RawExportOperations).profile.name,
    profileId,
  };
  await saveShareRecord({ id, profileId, profileName: result.profileName, shareUrl: result.shareUrl, manageToken,
    createdAt: new Date().toISOString(), expiresAt: result.expiresAt });
  // A lost response can follow a successful publication. Keep the credential for retrying Stop sharing.
  await postProfileShare(id, envelope, manageTokenHash);
  return result;
}

async function copyText(value: string, successMessage: string) {
  if (!value) return;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      showNotification(successMessage, 'success');
      return;
    }
  } catch {}
  const ta = document.createElement('textarea');
  ta.value = value;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand?.('copy');
  ta.remove();
  showNotification(ok ? successMessage : 'Copy failed. Select the field and copy manually.', ok ? 'success' : 'warning');
}

function setStatus(text: string, type = 'info') {
  const el = document.getElementById('profile-share-status');
  if (!el) return;
  el.textContent = text || '';
  el.dataset.status = type;
  el.hidden = !text;
}

function setBusy(overlay: HTMLElement | null, busy: boolean, label = '') {
  const buttons = overlay?.querySelectorAll<ShareControl>('button, input, select');
  buttons?.forEach(el => {
    if (el.dataset.profileShareAction === 'close' || el.dataset.profileShareAction === 'copy') return;
    el.disabled = !!busy;
  });
  const submit = overlay?.querySelector<HTMLElement>('[data-profile-share-action="create"], [data-profile-share-action="load"]');
  if (submit) {
    if (busy && label) {
      submit.dataset.originalText = submit.dataset.originalText || submit.textContent as string;
      submit.textContent = label;
    } else if (submit.dataset.originalText) {
      submit.textContent = submit.dataset.originalText;
      delete submit.dataset.originalText;
    }
  }
}

function profileNameForShare(profileId: unknown = state.currentProfile) {
  const profile = getProfiles().find(p => p.id === profileId);
  return profile?.name || 'Active profile';
}

function formatShareExpiry(expiresAt: string) {
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return 'Unknown expiry';
  return date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function renderActiveShareList(profileId: unknown = state.currentProfile) {
  const records = getProfileShareRecords(profileId);
  return renderActiveShare(records, formatShareExpiry, () => profileId || '');
}

function projectActiveShareList(profileId: unknown = state.currentProfile) {
  const records = getProfileShareRecords(profileId);
  return projectActiveShare(records, formatShareExpiry, () => profileId || '');
}

function refreshActiveShareList(overlay: HTMLElement | null, profileId: unknown = state.currentProfile) {
  const container = overlay?.querySelector('[data-profile-share-active-list]');
  if (!container) return;
  container.outerHTML = renderActiveShareList(profileId);
}

function projectCreateShareBody(profileId: unknown = state.currentProfile) {
  const secret = generateProfileSharePassword();
  return {kind: 'create' as const, view: projectCreateShare(() => profileNameForShare(profileId), () => profileId || '', secret, () => projectActiveShareList(profileId))};
}

function renderShareResultBody(result: ShareResultReader) {
  return renderResultShare(result, value => new Date(value).toLocaleString(), () => projectActiveShareList(result.profileId));
}

function projectLoadShareBody(id: unknown): ShareBodyView {
  return {kind: 'load', view: {id: id == null ? '' : String(id)}};
}

function renderProfileShareShell({ title, kicker = 'Share Profile', body }: { title: unknown; kicker?: unknown; body: ShareBodyView }) {
  closeProfileShareModal();
  const template = document.createElement('template');
  template.innerHTML = renderShareShell(title, kicker, body);
  const overlay = template.content.firstElementChild;
  if (!(overlay instanceof HTMLElement)) return;
  openAppendedModalOverlay(overlay, closeProfileShareModal);
  installProfileShareDelegates(overlay);
}

export function openProfileShareModal(profileId: unknown = state.currentProfile) {
  renderProfileShareShell({
    title: 'Share Profile',
    body: projectCreateShareBody(profileId),
  });
  const overlay = document.getElementById(SHARE_OVERLAY_ID);
  void hydrateShareHistory().then(() => {
    if (overlay?.isConnected) refreshActiveShareList(overlay, profileId);
  }).catch(() => {
    if (overlay?.isConnected) {
      refreshActiveShareList(overlay, profileId);
      setStatus('Some saved links could not be read on this device.', 'error');
    }
  });
}

export function closeProfileShareModal() {
  const overlay = document.getElementById(SHARE_OVERLAY_ID);
  if (overlay) removeModalOverlay(overlay);
}

export function openSharedProfileImportModal(id: unknown) {
  if (!SHARE_ID_RE.test((id || '') as string)) return;
  renderProfileShareShell({
    title: 'Load Shared Profile',
    kicker: 'Encrypted Link',
    body: projectLoadShareBody(id),
  });
}

async function handleCreateSubmit(form: ShareFormTarget) {
  const overlay = document.getElementById(SHARE_OVERLAY_ID);
  if (!overlay) return;
  const profileId = form.dataset.profileId || state.currentProfile;
  const passwordInput = (form.querySelector('#profile-share-password') as HTMLInputElement | null);
  const expiresInput = (form.querySelector('#profile-share-expires') as HTMLSelectElement | null);
  const password = passwordInput?.value || '';
  const expiresDays = expiresInput?.value || 7;
  try {
    setBusy(overlay, true, 'Creating...');
    setStatus('Encrypting profile and creating link...', 'info');
    const result = await createProfileShare({ profileId, password, expiresDays }) as CreatedShareOperations;
    if (!overlay.isConnected) return;
    const body = overlay.querySelector('.profile-share-body');
    if (!body) throw new Error('Profile share modal closed before the link was ready.');
    body.outerHTML = renderShareResultBody(result);
    showNotification('Encrypted profile link created', 'success');
  } catch (err) {
    if (overlay.isConnected) setStatus(getErrorMessage(err, 'Could not create share link.'), 'error');
    showNotification(getErrorMessage(err, 'Could not create share link.'), 'error');
  } finally {
    if (overlay.isConnected) setBusy(overlay, false);
  }
}

async function handleLoadSubmit(form: ShareFormTarget) {
  const overlay = document.getElementById(SHARE_OVERLAY_ID);
  const id = form.dataset.shareId || '';
  const passwordInput = (form.querySelector('#profile-share-load-password') as HTMLInputElement | null);
  const password = passwordInput?.value || '';
  try {
    setBusy(overlay, true, 'Loading...');
    setStatus('Fetching encrypted profile...', 'info');
    const envelope = await fetchProfileShareEnvelope(id);
    setStatus('Decrypting profile...', 'info');
    const exportObj = await decryptProfileShareEnvelope(envelope, password, id) as RawExportOperations;
    const { importNewSharedProfile } = await loadExportImportModule();
    const receipt = await importNewSharedProfile(exportObj);
    if (!receipt.profileId) throw new Error('Shared profile could not be saved.');
    closeProfileShareModal();
    clearShareHash(id);
    showNotification(`Imported shared profile "${(exportObj as RawExportOperations).profile.name}"`, 'success');
  } catch (err) {
    const message = /decrypt|operation|key|password/i.test(String(getErrorMessage(err, '')))
      ? 'Could not unlock shared profile. Check the password and try again.'
      : (getErrorMessage(err, 'Could not load shared profile.'));
    setStatus(message, 'error');
    showNotification(message, 'error');
  } finally {
    setBusy(overlay, false);
  }
}

async function handleDeleteShare(actionEl: HTMLButtonElement) {
  const overlay = document.getElementById(SHARE_OVERLAY_ID);
  const id = actionEl.dataset.shareId || '';

  const list = actionEl.closest<HTMLElement>('[data-profile-share-active-list]');
  const profileId = list?.dataset.profileId || state.currentProfile;
  const previousText = actionEl.textContent;
  try {
    actionEl.disabled = true;
    actionEl.textContent = 'Stopping...';
    const record = await getShareRecord(id);
    await deleteProfileShareEnvelope(id, record?.manageToken || '');
    await removeShareRecord(id);
    refreshActiveShareList(overlay, profileId);
    setStatus('Link stopped. It can no longer load the shared profile.', 'info');
    showNotification('Sharing link stopped', 'success');
  } catch (err) {
    actionEl.disabled = false;
    actionEl.textContent = previousText || 'Stop sharing';
    setStatus(getErrorMessage(err, 'Could not stop sharing link.'), 'error');
    showNotification(getErrorMessage(err, 'Could not stop sharing link.'), 'error');
  }
}

function clearShareHash(id: unknown) {
  if (!globalThis.history?.replaceState || parseProfileShareIdFromLocation() !== id) return;
  const url = new URL(globalThis.location.href);
  url.hash = '';
  url.searchParams.delete('share');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
}

function installProfileShareDelegates(overlay: HTMLElement | null) {
  if (!overlay || overlay.dataset.profileShareDelegates === '1') return;
  overlay.dataset.profileShareDelegates = '1';
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) {
      closeProfileShareModal();
      return;
    }
    const actionEl = (event.target as unknown as ShareClickTarget).closest<HTMLButtonElement>('[data-profile-share-action]');
    if (!actionEl || !overlay.contains(actionEl)) return;
    const action = actionEl.dataset.profileShareAction;
    if (action === 'close') {
      event.preventDefault();
      closeProfileShareModal();
    } else if (action === 'regenerate') {
      event.preventDefault();
      const input = (document.getElementById('profile-share-password') as HTMLInputElement | null);
      if (input) input.value = generateProfileSharePassword();
    } else if (action === 'copy') {
      event.preventDefault();
      const target = (document.getElementById(actionEl.dataset.copyTarget || '') as HTMLInputElement | HTMLTextAreaElement | null);
      copyText(actionEl.dataset.copyValue || target?.value || '', actionEl.dataset.copyLabel || 'Copied');
    } else if (action === 'delete-link') {
      event.preventDefault();
      void handleDeleteShare(actionEl);
    } else if (action === 'create' || action === 'load') {
      event.preventDefault();
      const form = actionEl.closest<HTMLFormElement>('[data-profile-share-form]');
      if (typeof form?.requestSubmit === 'function') {
        form.requestSubmit();
      } else if (form) {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      }
    }
  });
  overlay.addEventListener('submit', (event) => {
    const form = (event.target as unknown as ShareClickTarget).closest<HTMLFormElement>('[data-profile-share-form]');
    if (!form || !overlay.contains(form)) return;
    event.preventDefault();
    if (form.dataset.profileShareForm === 'create') {
      void handleCreateSubmit(form);
    } else if (form.dataset.profileShareForm === 'load') {
      void handleLoadSubmit(form);
    }
  });
}

let _lastOpenedShareId = '';
export function resetProfileShareDeepLinkState() {
  _lastOpenedShareId = '';
}

export function handleProfileShareDeepLink() {
  const id = parseProfileShareIdFromLocation();
  if (!id || id === _lastOpenedShareId) return;
  _lastOpenedShareId = id;
  openSharedProfileImportModal(id);
}

export function initProfileShareLinks() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', handleProfileShareDeepLink, { once: true });
  } else {
    setTimeout(handleProfileShareDeepLink, 0);
  }
  addUtilsRuntimeListener('hashchange', handleProfileShareDeepLink);
}

if (typeof window !== 'undefined') {
  initProfileShareLinks();
}
