export interface VoiceCatalogEntry { id: string; name: string; language: string; descriptor: string; previewUrl?: string; }
interface VoiceCatalogSource { id?: unknown; name?: unknown; language?: unknown; descriptor?: unknown; previewUrl?: unknown; }

// voice-catalog-storage.js — device-local normalized cloud voice catalogues.

const VOICE_CATALOG_PREFIX = 'labcharts-voice-catalog-';
const MAX_CATALOG_VOICES = 200;

function sanitizePreviewUrl(value: unknown): string | undefined {
  const raw = String(value || '').trim();
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return undefined;
    return parsed.href;
  } catch {
    return undefined;
  }
}

function normalizeVoice(voice: unknown): VoiceCatalogEntry {
  const source = voice as VoiceCatalogSource | null | undefined;
  const previewUrl = sanitizePreviewUrl(source?.previewUrl);
  return {
    id: String(source?.id || ''),
    name: String(source?.name || ''),
    language: String(source?.language || ''),
    descriptor: String(source?.descriptor || ''),
    ...(previewUrl ? { previewUrl } : {}),
  };
}

export function readVoiceCatalog(provider: string): VoiceCatalogEntry[] {
  try {
    const rows = JSON.parse(localStorage.getItem(`${VOICE_CATALOG_PREFIX}${provider}`) || '[]');
    if (!Array.isArray(rows)) return [];
    return rows.slice(0, MAX_CATALOG_VOICES).map(normalizeVoice).filter(voice => voice.id);
  } catch {
    return [];
  }
}

export function writeVoiceCatalog(provider: string, voices: unknown): VoiceCatalogEntry[] {
  const rows = (Array.isArray(voices) ? voices : [])
    .slice(0, MAX_CATALOG_VOICES)
    .map(normalizeVoice)
    .filter(voice => voice.id);
  try {
    localStorage.setItem(`${VOICE_CATALOG_PREFIX}${provider}`, JSON.stringify(rows));
  } catch {}
  return rows;
}
