export interface ExternalUrlPolicy { requireHttps?: boolean; allowLocalhost?: boolean }

// Shared SSRF-style validation for user-supplied URLs that the browser
// will fetch directly (mint URLs, Routstr nodes, self-host UV data, etc.).
//
// Blocks loopback / RFC1918 / link-local / cloud-metadata literals across
// both IPv4 and IPv6 (including 4-mapped, 4-embedded, hex-encoded forms).
// Hostnames still go through DNS at fetch time and can resolve to private
// IPs — `requireHttps: true` forces TLS so a rebound host fails cert
// validation before any bearer or token leaves the device.
//
// Default is strict: https-only, no localhost, no RFC1918. Callers that
// legitimately need a local target (lens external-server, Ollama custom
// provider) pass { allowLocalhost: true } and accept that risk explicitly.

export function canonicalRoutstrUrl(raw: unknown): string {
  if (!isValidExternalUrl(raw)) throw new Error('Expected a public HTTPS endpoint');
  const url = new URL(raw as string);
  if (url.username || url.password || url.search || url.hash) throw new Error('Endpoint must not contain credentials, a query, or a fragment');
  return url.href.replace(/\/+$/, '');
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const octets = ipv4.slice(1, 5);
    if (octets.every(o => !(o.length > 1 && o[0] === '0') && +o <= 255) && Number(octets[0]) === 127) return true;
  }
  if (host.includes(':')) {
    const words = parseIPv6Words(host);
    if (words && words.slice(0, 7).every(w => w === 0) && words[7] === 1) return true;
  }
  return false;
}

export function normalizeCustomApiBaseUrl(raw: unknown): { url?: string; error?: string } {
  const value = String(raw || '').trim();
  if (!value) return { error: 'Please enter a base URL' };
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { error: 'Enter a valid Custom API base URL (example: https://api.example.com/v1)' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { error: 'Custom API base URL must start with https:// or http://' };
  }
  if (parsed.protocol === 'http:' && !isLoopbackHost(parsed.hostname)) {
    return { error: 'Custom API base URL must use https:// (http:// is allowed only for localhost)' };
  }
  if (parsed.username || parsed.password) {
    return { error: 'Custom API base URL must not contain embedded credentials' };
  }
  parsed.search = '';
  parsed.hash = '';
  return { url: parsed.href.replace(/\/+$/, '') };
}

export function isOfficialGetbasedHost(locationLike: { hostname?: unknown } | null = globalThis.location): boolean {
  const hostname = String(locationLike?.hostname || '').toLowerCase().replace(/\.$/, '');
  return hostname === 'getbased.health'
    || hostname.endsWith('.getbased.health')
    || hostname === 'get-based.vercel.app'
    || hostname === 'get-based-managed-subscription-v2.vercel.app';
}

export const HOSTED_PLAINTEXT_RELAY_MESSAGE =
  'This provider cannot run browser-direct. The hosted getbased app does not provide a generic AI or custom-provider relay; use a browser-compatible provider or a self-hosted deployment you control.';

export const SELF_HOSTED_WEARABLE_MESSAGE =
  'This experimental wearable integration requires a user-controlled deployment with its own OAuth application and same-origin proxy.';

function parseIPv6Words(raw: string): number[] | null {
  let addr = raw.toLowerCase();
  const zoneIdx = addr.indexOf('%');
  if (zoneIdx !== -1) addr = addr.slice(0, zoneIdx);
  const v4Tail = addr.match(/:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  let tailWords: number[] = [];
  if (v4Tail) {
    const octets = v4Tail[1]!.split('.');
    if (octets.length !== 4 || octets.some(o => (o.length > 1 && o[0] === '0') || Number(o) > 255)) return null;
    tailWords = [(Number(octets[0]) << 8) | Number(octets[1]), (Number(octets[2]) << 8) | Number(octets[3])];
    addr = addr.slice(0, addr.length - v4Tail[1]!.length - 1);
    if (addr.endsWith(':')) addr += ':';
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const parsePart = (part: string) => {
    if (!part) return [];
    const segs = part.split(':');
    const out: number[] = [];
    for (const seg of segs) {
      if (!/^[0-9a-f]{1,4}$/.test(seg)) return null;
      out.push(parseInt(seg, 16));
    }
    return out;
  };
  const left = parsePart(halves[0]!);
  const right = halves.length === 2 ? parsePart(halves[1]!) : [];
  if (!left || !right) return null;
  const total = left.length + right.length + tailWords.length;
  if (halves.length === 1) return total === 8 ? [...left, ...tailWords] : null;
  if (total > 7) return null;
  return [...left, ...new Array<number>(8 - total).fill(0), ...right, ...tailWords];
}

function ipv4FromWords(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isValidExternalUrl(raw: unknown, { requireHttps = true, allowLocalhost = false }: ExternalUrlPolicy = {}): boolean {
  let u;
  try { u = new URL(raw as string); } catch { return false; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  if (requireHttps && u.protocol !== 'https:') return false;
  if (u.username || u.password) return false;

  const rawHost = u.hostname.toLowerCase();
  const unwrapped = (rawHost.startsWith('[') && rawHost.endsWith(']')) ? rawHost.slice(1, -1) : rawHost;
  const host = unwrapped.replace(/\.+$/, '');
  if (!host) return false;

  if (!allowLocalhost) {
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return false;
    if (host === '0.0.0.0') return false;
    if ([
      '.home',
      '.internal',
      '.lan',
      '.local',
      '.localdomain',
      '.localhost',
    ].some(suffix => host.endsWith(suffix))) return false;
  }
  if (host === '168.63.129.16') return false;                   // Azure metadata (always blocked)

  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const octets = ipv4.slice(1, 5);
    for (const o of octets) {
      if (o.length > 1 && o[0] === '0') return false;            // leading-zero octal trick
      if (+o > 255) return false;
    }
    const o = octets.map(Number) as [number, number, number, number];
    if (!allowLocalhost && o[0] === 127) return false;          // 127.0.0.0/8
    if (!allowLocalhost && o[0] === 0) return false;            // 0.0.0.0/8
    if (o[0] === 10) return false;                              // 10.0.0.0/8
    if (o[0] === 172 && o[1] >= 16 && o[1] <= 31) return false; // 172.16.0.0/12
    if (o[0] === 192 && o[1] === 0 && (o[2] === 0 || o[2] === 2)) return false; // IETF / TEST-NET-1
    if (o[0] === 192 && o[1] === 168) return false;             // 192.168.0.0/16
    if (o[0] === 198 && (o[1] === 18 || o[1] === 19)) return false; // RFC 2544 benchmarking
    if (o[0] === 198 && o[1] === 51 && o[2] === 100) return false; // TEST-NET-2
    if (o[0] === 203 && o[1] === 0 && o[2] === 113) return false;  // TEST-NET-3
    if (o[0] === 169 && o[1] === 254) return false;             // link-local (incl. 169.254.169.254)
    if (o[0] === 100 && o[1] >= 64 && o[1] <= 127) return false; // CGN 100.64.0.0/10
    if (o[0] >= 224) return false;                              // multicast / reserved
  }

  if (host.includes(':')) {
    const words = parseIPv6Words(host);
    if (!words) return false;
    const [w0, w1, w2, w3, w4, w5, w6, w7] = words as [number, number, number, number, number, number, number, number];
    if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && (w5 === 0xffff || w5 === 0)) {
      if (w5 === 0 && w6 === 0 && w7 === 0) return false;       // :: unspecified
      if (w5 === 0 && w6 === 0 && w7 === 1) return allowLocalhost; // ::1 loopback
      return isValidExternalUrl(`${u.protocol}//${ipv4FromWords(w6, w7)}${u.pathname || ''}`, { requireHttps, allowLocalhost });
    }
    // 6to4 (2002::/16) — always validate embedded IPv4 (handles compressed 2002:7f00::1 too)
    if (w0 === 0x2002) {
      return isValidExternalUrl(`${u.protocol}//${ipv4FromWords(w1, w2)}${u.pathname || ''}`, { requireHttps, allowLocalhost });
    }
    // Teredo (2001:0000::/32), Benchmarking (2001:0002::/48), ORCHID (2001:0010::/28..2001:0020::/28), Documentation (2001:0db8::/32)
    if (w0 === 0x2001 && (w1 === 0x0000 || w1 === 0x0002 || w1 === 0x0db8 || (w1 >= 0x0010 && w1 <= 0x002f))) return false;
    // Allow only global unicast 2000::/3 (0x2000..0x3fff)
    if (w0 < 0x2000 || w0 > 0x3fff) return false;
  }

  return true;
}
