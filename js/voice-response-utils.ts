// voice-response-utils.js — readable bounded error extraction for voice clients.

const MAX_VOICE_ERROR_LENGTH = 300;

export function redactVoiceErrorText(value: unknown, secrets: unknown[] = []): string {
  let text = String(value ?? '');
  for (const secret of secrets) {
    const candidate = String(secret || '').trim();
    if (candidate.length >= 6) text = text.split(candidate).join('[redacted]');
  }
  return text
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer [redacted]')
    .replace(/\b(?:sk|xi)-[A-Za-z0-9._~+/=-]{6,}/gi, '[redacted]');
}

function boundedVoiceError(text: string, fallback: string, secrets: unknown[] = []): string {
  const cleaned = redactVoiceErrorText(text, secrets).trim();
  const base = cleaned || redactVoiceErrorText(fallback, secrets).trim();
  return base.slice(0, MAX_VOICE_ERROR_LENGTH);
}

function isNonAudioContentType(contentType: string): boolean {
  const mime = contentType.split(';', 1)[0]!.trim().toLowerCase();
  return mime === 'application/json'
    || mime.endsWith('+json')
    || mime.startsWith('text/')
    || mime === 'application/xml'
    || mime === 'application/xhtml+xml';
}

export function voiceErrorText(value: unknown, depth = 0): string {
  if (depth > 4 || value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return value.map(item => voiceErrorText(item, depth + 1)).filter(Boolean).join('; ');
  }
  if (typeof value === 'object') {
    for (const key of ['message', 'detail', 'error', 'reason', 'description']) {
      const result = voiceErrorText((value as Record<string, unknown>)[key], depth + 1);
      if (result) return result;
    }
  }
  return '';
}

export async function voiceResponseError(
  response: Response,
  fallback: string,
  secrets: unknown[] = [],
): Promise<string> {
  const text = await response.text().catch(() => '');
  let extracted = '';
  try {
    extracted = voiceErrorText(JSON.parse(text));
  } catch {
    extracted = text.slice(0, 4096);
  }
  return boundedVoiceError(extracted, fallback, secrets);
}

export async function expectVoiceResponseOk(
  response: Response,
  fallback: string,
  secrets: unknown[] = [],
): Promise<Response> {
  if (response.ok) return response;
  throw new Error(await voiceResponseError(response, `${fallback} (${response.status})`, secrets));
}

export async function expectVoiceAudioResponse(
  response: Response,
  fallback: string,
  secrets: unknown[] = [],
): Promise<Response> {
  const contentType = response.headers.get('content-type') || '';
  if (!contentType || !isNonAudioContentType(contentType)) return response;
  throw new Error(await voiceResponseError(response, fallback, secrets));
}
