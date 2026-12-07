import { bytesToBase64 as toBase64, _base64ToBytes as fromBase64 } from './base64.js';
import { parseProtectedStorageObject, serializeProtectedStorageObject } from './storage-object-codec.js';
import type { EncryptedEnvelopeCheck, PassphraseEnvelope } from './wearable-storage-types.js';

export interface ObjectEncryptionEnvelope extends PassphraseEnvelope {
  _enc: 'v1'; iv: Uint8Array<ArrayBuffer>; ct: Uint8Array<ArrayBuffer>;
}

export const ENCRYPTION_MANIFEST_KEY = 'labcharts-encryption-salt';
const PBKDF2_ITERATIONS = 600000;

export async function deriveKey(passphrase: string, salt: Uint8Array<ArrayBuffer>, extractable = false) {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    extractable,
    ['encrypt', 'decrypt']
  );
}

export async function openDataKey(passphrase: string, manifest: string, extractable = false) {
  if (!manifest.startsWith('v2:')) {
    const salt = fromBase64(manifest);
    if (salt.length !== 16) throw new Error('Invalid encryption salt.');
    return deriveKey(passphrase, salt, extractable);
  }
  const [, saltText, ivText, wrappedText, extra] = manifest.split(':');
  if (!saltText || !ivText || !wrappedText || extra !== undefined) throw new Error('Invalid encryption key envelope.');
  const salt = fromBase64(saltText), iv = fromBase64(ivText), wrapped = fromBase64(wrappedText);
  if (salt.length !== 16 || iv.length !== 12 || wrapped.length !== 48) throw new Error('Invalid encryption key envelope.');
  return crypto.subtle.unwrapKey(
    'raw', wrapped, await deriveWrappingKey(passphrase, salt), { name: 'AES-GCM', iv },
    { name: 'AES-GCM', length: 256 }, extractable, ['encrypt', 'decrypt'],
  );
}

async function deriveWrappingKey(passphrase: string, salt: Uint8Array<ArrayBuffer>) {
  const material = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    material, { name: 'AES-GCM', length: 256 }, false, ['wrapKey', 'unwrapKey'],
  );
}

export async function wrapDataKey(passphrase: string, dataKey: CryptoKey) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapped = await crypto.subtle.wrapKey(
    'raw', dataKey, await deriveWrappingKey(passphrase, salt), { name: 'AES-GCM', iv },
  );
  return `v2:${toBase64(salt)}:${toBase64(iv)}:${toBase64(new Uint8Array(wrapped))}`;
}

export async function encryptAesGcmString(key: CryptoKey, plaintext: string, aad?: string) {
  const enc = new TextEncoder();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const params: AesGcmParams = aad ? { name: 'AES-GCM', iv, additionalData: enc.encode(aad) } : { name: 'AES-GCM', iv };
  const ciphertext = await crypto.subtle.encrypt(params, key, enc.encode(plaintext));
  return { iv, ciphertext: new Uint8Array(ciphertext) };
}

export async function decryptAesGcmString(key: CryptoKey, iv: Uint8Array<ArrayBuffer>, ciphertext: Uint8Array<ArrayBuffer>, aad?: string) {
  const params: AesGcmParams = aad ? { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(aad) } : { name: 'AES-GCM', iv };
  const plaintext = await crypto.subtle.decrypt(params, key, ciphertext);
  return new TextDecoder().decode(plaintext);
}

export function parseEncryptedStringEnvelope(val: string) {
  const parts = val.split(':');
  if (parts[0] !== 'v1') return null;
  try {
    if (parts[1] === 'aad' && parts.length >= 4) {
      if (!parts[2]) return null;
      return { iv: fromBase64(parts[2]), ciphertext: fromBase64(parts.slice(3).join(':')), aadBound: true };
    }
    if (parts.length < 3 || !parts[1]) return null;
    return { iv: fromBase64(parts[1]), ciphertext: fromBase64(parts.slice(2).join(':')), aadBound: false };
  } catch {
    return null;
  }
}

export function formatEncryptedStringEnvelope(iv: Uint8Array, ciphertext: Uint8Array, aadBound = false) {
  return aadBound
    ? `v1:aad:${toBase64(iv)}:${toBase64(ciphertext)}`
    : `v1:${toBase64(iv)}:${toBase64(ciphertext)}`;
}

export async function encryptObjectWithKey(plainObj: unknown, key: CryptoKey): Promise<ObjectEncryptionEnvelope> {
  const json = serializeProtectedStorageObject(plainObj);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(json));
  return { _enc: 'v1', iv, ct: new Uint8Array(ct) };
}

export async function decryptObjectWithKey<Value = Record<string, unknown>>(envelope: unknown, key: CryptoKey | null): Promise<Value | null> {
  if (!envelope || (envelope as Partial<ObjectEncryptionEnvelope>)._enc !== 'v1' || !key) return null;
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: (envelope as ObjectEncryptionEnvelope).iv },
    key,
    (envelope as ObjectEncryptionEnvelope).ct,
  );
  return parseProtectedStorageObject(new TextDecoder().decode(plaintext)) as Value;
}

export function isEncryptedObject(o: unknown): EncryptedEnvelopeCheck {
  return (o && typeof o === 'object' && (o as Partial<ObjectEncryptionEnvelope>)._enc === 'v1' &&
         (o as Partial<ObjectEncryptionEnvelope>).iv instanceof Uint8Array && (o as Partial<ObjectEncryptionEnvelope>).ct instanceof Uint8Array) as EncryptedEnvelopeCheck;
}

export async function verifyStoredDataKey(
  key: CryptoKey,
  deps: { isSensitiveKey: (storageKey: string) => boolean; getBlobKeys: () => Promise<string[]>; getBlob: (storageKey: string) => Promise<string | null> },
): Promise<void> {
  let authFailure: unknown = null;
  const tryVerifyCandidate = async (storageKey: string, raw: string): Promise<boolean> => {
    const parsed = parseEncryptedStringEnvelope(raw);
    if (!parsed) return false;
    try {
      await decryptAesGcmString(key, parsed.iv, parsed.ciphertext, parsed.aadBound ? storageKey : undefined);
      return true;
    } catch (error) {
      if ((error as { name?: string })?.name === 'OperationError') {
        authFailure = authFailure ?? error;
      }
      return false;
    }
  };
  const profilesRaw = localStorage.getItem('labcharts-profiles');
  if (typeof profilesRaw === 'string' && profilesRaw.startsWith('v1:')) {
    if (await tryVerifyCandidate('labcharts-profiles', profilesRaw)) return;
  }
  for (let i = 0; i < localStorage.length; i++) {
    const lsKey = localStorage.key(i);
    if (!lsKey || lsKey === 'labcharts-profiles' || !deps.isSensitiveKey(lsKey)) continue;
    const raw = localStorage.getItem(lsKey);
    if (typeof raw === 'string' && raw.startsWith('v1:')) {
      if (await tryVerifyCandidate(lsKey, raw)) return;
    }
  }
  try {
    for (const blobKey of await deps.getBlobKeys()) {
      if (!deps.isSensitiveKey(blobKey)) continue;
      const raw = await deps.getBlob(blobKey);
      if (typeof raw === 'string' && raw.startsWith('v1:')) {
        if (await tryVerifyCandidate(blobKey, raw)) return;
      }
    }
  } catch {}
  if (authFailure) throw authFailure;
  throw new Error('Could not verify passphrase against encrypted storage.');
}
