import type { NutritionMeal, MealImage } from '../types/nutrition-data.js';
import type { ProfileData } from '../types/app-state.js';
import { persistedNutritionComponent } from './nutrition-photo-provenance.js';

/** Imported meal extensions stay opaque after the existing id/date admission checks. */
export interface StoredNutritionMeal extends Record<string, unknown> {
  id: string;
  eatenAt: unknown;
}

type PersistedFields = Record<string, unknown>;

// Pure thumbnail-only nutrition boundary used by storage and sync codecs.

const THUMBNAIL_PATTERN = /^data:image\/(jpeg|png|webp|gif);base64,([A-Za-z0-9+/]*={0,2})$/i;
// Four thumbnails share a 1 MB decompressed per-row sync envelope. Keeping
// each one under 160 KiB leaves room for base64 expansion and meal metadata.
const MAX_THUMBNAIL_BYTES = 160 * 1024;

function safeThumbnailUrl(value: unknown) {
  if (typeof value !== 'string') return '';
  const match = value.match(THUMBNAIL_PATTERN);
  if (!match || !match[2] || match[2].length % 4 === 1) return '';
  const encoded = match[2];
  const bytes = Math.max(0, Math.floor((encoded.length * 3) / 4)
    - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0));
  return bytes <= MAX_THUMBNAIL_BYTES ? value : '';
}

function sanitizeMealImage(image: unknown): MealImage | null {
  if (!image || typeof image !== 'object' || Array.isArray(image)) return null;
  const fields = image as PersistedFields;
  const thumbnailUrl = safeThumbnailUrl(fields.thumbnailUrl);
  if (!thumbnailUrl) return null;
  // Allowlist metadata so a future/legacy full-image field cannot bypass this
  // boundary merely because it has a name this version does not recognize.
  const sanitized: MealImage = { thumbnailUrl };
  if (fields.purpose === 'attachment' || fields.purpose === 'analysis') sanitized.purpose = fields.purpose;
  if (typeof fields.mediaType === 'string') sanitized.mediaType = (fields.mediaType as string).slice(0, 40);
  if (typeof fields.fileName === 'string') sanitized.fileName = (fields.fileName as string).slice(0, 160);
  for (const key of ['width', 'height', 'originalWidth', 'originalHeight'] as const) {
    const value = Number(fields[key]);
    if (Number.isFinite(value) && value >= 0 && value <= 50000) sanitized[key] = value;
  }
  if (Array.isArray(fields.qualityWarnings)) {
    sanitized.qualityWarnings = (fields.qualityWarnings as unknown[])
      .filter((value: unknown): value is string => typeof value === 'string')
      .map(value => value.slice(0, 160))
      .slice(0, 8);
  }
  return sanitized;
}

function sanitizeResponseCheckIn(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const fields = value as PersistedFields;
  const sanitized: NonNullable<NutritionMeal['responseCheckIn']> = {};
  for (const key of ['satiety2h', 'energy2h'] as const) {
    const level = Number(fields[key]);
    if (Number.isInteger(level) && level >= 1 && level <= 3) sanitized[key] = level;
  }
  if (!Object.keys(sanitized).length) return null;
  const recordedAt = new Date((fields.recordedAt || '') as string | number);
  if (Number.isFinite(recordedAt.getTime())) sanitized.recordedAt = recordedAt.toISOString();
  return sanitized;
}

function sanitizeMealComponent(component: unknown) {
  if (!component || typeof component !== 'object' || Array.isArray(component)) return component;
  return persistedNutritionComponent(component);
}

/** Canonical meal shape allowed in IndexedDB, exports, and cross-device sync. */
const MAX_VALID_MEAL_TIMESTAMP_MS = Date.UTC(2100, 0, 1);

export function sanitizeNutritionMeal(meal: NutritionMeal): NutritionMeal;
export function sanitizeNutritionMeal(meal: unknown): unknown;
export function sanitizeNutritionMeal(meal: unknown): unknown {
  if (!meal || typeof meal !== 'object' || Array.isArray(meal)) return meal;
  const fields = meal as PersistedFields;
  const sanitized: PersistedFields = { ...meal };
  if (fields.updatedAt != null) {
    const updatedMs = Date.parse(String(fields.updatedAt));
    if (!Number.isFinite(updatedMs) || updatedMs < 0 || updatedMs > MAX_VALID_MEAL_TIMESTAMP_MS) delete sanitized.updatedAt;
  }
  if (Array.isArray(fields.components)) sanitized.components = (fields.components as unknown[]).map(sanitizeMealComponent).slice(0, 100);
  const sourceImages = Array.isArray(fields.images) && (fields.images as unknown[]).length
    ? fields.images as unknown[]
    : fields.image ? [fields.image] : [];
  sanitized.images = sourceImages.map(sanitizeMealImage).filter(Boolean).slice(0, 4);
  const responseCheckIn = sanitizeResponseCheckIn(fields.responseCheckIn);
  if (responseCheckIn) sanitized.responseCheckIn = responseCheckIn;
  else delete sanitized.responseCheckIn;
  delete sanitized.image;
  for (const key of ['dataUrl', 'photoDataUrl', 'fullSizePhoto']) delete sanitized[key];
  return sanitized;
}

/** Return a shallow profile clone only when its nutrition surface changes. */
export function sanitizeNutritionProfileData(importedData: ProfileData): ProfileData;
export function sanitizeNutritionProfileData(importedData: unknown): unknown;
export function sanitizeNutritionProfileData(importedData: unknown): unknown {
  if (!importedData || typeof importedData !== 'object' || !Array.isArray((importedData as PersistedFields).nutritionMeals)) {
    return importedData;
  }
  return {
    ...importedData,
    nutritionMeals: ((importedData as PersistedFields).nutritionMeals as unknown[]).map(sanitizeNutritionMeal),
  };
}

const ARCHIVE_IMAGE_PATTERN = /^data:image\/(jpeg|png|webp|gif);base64,([A-Za-z0-9+/]*={0,2})$/i;

function validateArchiveImageDataUrl(value: unknown, maxBytes: number, label: string) {
  if (typeof value !== 'string') throw new Error(`A meal ${label} has an invalid image.`);
  const match = value.match(ARCHIVE_IMAGE_PATTERN);
  if (!match) throw new Error(`A meal ${label} must be an embedded JPG, PNG, WebP, or GIF image.`);
  const encoded = match[2];
  if (!encoded || encoded.length % 4 === 1) throw new Error(`A meal ${label} contains malformed image data.`);
  const decodedBytes = Math.max(0, Math.floor((encoded.length * 3) / 4) - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0));
  if (decodedBytes > maxBytes) throw new Error(`A meal ${label} is too large to restore safely.`);
  return match[1]!.toLowerCase() === 'jpg' ? 'image/jpeg' : `image/${match[1]!.toLowerCase()}`;
}

function validateArchiveImage(image: Record<string, unknown> | null | undefined) {
  if (!image || typeof image !== 'object' || Array.isArray(image)) throw new Error('A meal archive contains an invalid photo.');
  const dataType = image.dataUrl == null ? null : validateArchiveImageDataUrl(image.dataUrl, 8 * 1024 * 1024, 'photo');
  const thumbnailType = validateArchiveImageDataUrl(image.thumbnailUrl, 1024 * 1024, 'thumbnail');
  if (image.mediaType && ![dataType, thumbnailType].filter(Boolean).includes(String(image.mediaType).toLowerCase())) {
    throw new Error('A meal photo has inconsistent media metadata.');
  }
  if (image.fileName != null && (typeof image.fileName !== 'string' || image.fileName.length > 160)) {
    throw new Error('A meal photo has an invalid file name.');
  }
  for (const key of ['width', 'height', 'originalWidth', 'originalHeight']) {
    if (image[key] != null && (!Number.isFinite(Number(image[key])) || Number(image[key]) < 0 || Number(image[key]) > 50000)) {
      throw new Error('A meal photo has invalid dimensions.');
    }
  }
}

export function validateNutritionArchiveMeals(archive: { version?: unknown; meals?: unknown } | null | undefined): Record<string, unknown>[] {
  if (archive?.version !== 1 || !Array.isArray(archive?.meals)) {
    throw new Error('The Meals & Nutrition archive has an unsupported format.');
  }
  if (archive.meals.length > 10000) throw new Error('The Meals & Nutrition archive contains too many records.');
  return archive.meals.map(meal => {
    if (!meal || typeof meal !== 'object' || Array.isArray(meal)) throw new Error('The Meals & Nutrition archive contains an invalid record.');
    const record = meal as Record<string, unknown>;
    const serialized = JSON.stringify(record);
    if (serialized.length > 12 * 1024 * 1024) throw new Error('A meal record is too large to restore safely.');
    if (typeof record.name !== 'string' || record.name.length > 120) throw new Error('A meal record has an invalid name.');
    if (typeof record.id !== 'string' || !/^[A-Za-z0-9._-]{1,160}$/.test(record.id)) throw new Error('A meal record has an invalid identifier.');
    if (!Number.isFinite(new Date(record.eatenAt as string | number).getTime())) throw new Error('A meal record has an invalid date.');
    if (record.updatedAt != null) {
      const updatedMs = Date.parse(String(record.updatedAt));
      if (!Number.isFinite(updatedMs) || updatedMs < 0 || updatedMs > MAX_VALID_MEAL_TIMESTAMP_MS) {
        throw new Error('A meal record has an invalid update timestamp.');
      }
    }
    if (record.images != null && !Array.isArray(record.images)) throw new Error('A meal record has an invalid photo collection.');
    if (Array.isArray(record.images) && record.images.length > 4) throw new Error('A meal record contains too many photos.');
    for (const image of (record.images as Record<string, unknown>[] | undefined) || []) validateArchiveImage(image);
    if (record.image != null) validateArchiveImage(record.image as Record<string, unknown>);
    if (Array.isArray(record.components) && record.components.length > 100) throw new Error('A meal record contains too many ingredients.');
    return record;
  });
}
