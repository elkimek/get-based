// lens-url.js - URL validation for external Knowledge Base backends.

// http:// is accepted for hosts that can't leak the Bearer token across the
// public internet: loopback, RFC1918 LAN, link-local, Tailscale CGNAT, mDNS.
// Everything else must be https://.
function isPrivateHost(host: string): boolean {
  if (!host) return false;
  if (host === 'localhost') return true;
  if (host === '::1' || host === '[::1]') return true;
  const normalized = host.toLowerCase();
  const localBase = normalized.endsWith('.local.')
    ? normalized.slice(0, -'.local.'.length)
    : normalized.endsWith('.local')
      ? normalized.slice(0, -'.local'.length)
      : '';
  if (localBase && !localBase.startsWith('.') && !localBase.endsWith('.') && !localBase.includes('..')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const a = +m[1]!, b = +m[2]!, c = +m[3]!, d = +m[4]!;
  if (a > 255 || b > 255 || c > 255 || d > 255) return false;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export function isValidLensUrl(url: unknown): boolean {
  if (typeof url !== 'string' || !url) return false;
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.username || u.password || !u.hostname) return false;
  if (u.protocol === 'https:') return true;
  if (u.protocol === 'http:') return isPrivateHost(u.hostname);
  return false;
}

export async function readBoundedResponseText(res: Response, maxBytes: number): Promise<string> {
  const contentLength = res.headers?.get?.('content-length');
  if (contentLength && /^\d+$/.test(contentLength.trim()) && Number(contentLength) > maxBytes) {
    try { await res.body?.cancel?.(); } catch {}
    throw new Error(`Response exceeds ${maxBytes} bytes`);
  }
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch {}
          throw new Error(`Response exceeds ${maxBytes} bytes`);
        }
        chunks.push(value);
      }
    } finally {
      try { reader.releaseLock(); } catch {}
    }
    const combined = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { combined.set(chunk, offset); offset += chunk.byteLength; }
    return new TextDecoder().decode(combined);
  }
  const text = await res.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    throw new Error(`Response exceeds ${maxBytes} bytes`);
  }
  return text;
}

export function combineAbortSignals(...signals: Array<AbortSignal | null | undefined>) {
  const active = signals.filter((s): s is AbortSignal => Boolean(s));
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.any === 'function') {
    return { signal: AbortSignal.any(active), cleanup: () => {} };
  }
  const ctl = new AbortController();
  const listeners: Array<[AbortSignal, () => void]> = [];
  const cleanup = () => {
    for (const [s, fn] of listeners) s.removeEventListener('abort', fn);
    listeners.length = 0;
  };
  for (const s of active) {
    if (s.aborted) { ctl.abort(s.reason); cleanup(); break; }
    const onAbort = () => { ctl.abort(s.reason); cleanup(); };
    listeners.push([s, onAbort]);
    s.addEventListener('abort', onAbort, { once: true });
  }
  return { signal: ctl.signal, cleanup };
}
