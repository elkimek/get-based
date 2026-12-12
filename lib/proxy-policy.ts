// Shared proxy safety policy for Vercel, the standalone Node relay, and local development.

export interface ProxyCaller { url: string; headers: Pick<Headers, 'get'> }
export type ProxyRelayRequest = ProxyCaller & Pick<Request, 'signal'>;
export type ProxyValidation<T extends object> =
  | ({ ok: true; error?: never } & T)
  | ({ ok: false; error: string } & { [K in keyof T]?: never });
export interface CamsRelayCoordinates { latitude: number; longitude: number; time: string }
export type HostedProxyOperation = 'nvidia-nras-attestation' | 'oura-data' | 'polar-data'
  | 'withings-data' | 'fitbit-data' | 'fitbit-oauth' | 'public-page';
export interface HostedProxyRequest {
  url: string;
  method: string | null;
  headers?: Record<string, unknown> | null;
  body?: unknown;
  purpose?: unknown;
}

export const PROXY_ALLOWED_URL_PREFIXES = [
  'https://openrouter.ai/',
  'https://api.venice.ai/',
  'https://nras.attestation.nvidia.com/v3/attest/gpu',
  'https://api.routstr.com/',
  'https://api.ppq.ai/',
  'https://api.ouraring.com/',
  'https://api.prod.whoop.com/',
  'https://partner.ultrahuman.com/',
  'https://wbsapi.withings.net/',
  'https://api.fitbit.com/',
  'https://www.polaraccesslink.com/',
  'https://polarremote.com/',
  'https://health.googleapis.com/',
  'https://oauth2.googleapis.com/',
];

export const PROXY_ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT']);
// Original-resolution chat images are sent as base64 JSON by direct AI
// providers. 28 MiB accommodates the 4/3 encoding overhead for the UI's
// 18 MiB total attachment cap while keeping a bounded proxy request.
export const PROXY_MAX_REQUEST_BYTES = 28 * 1024 * 1024;
export const PROXY_MAX_RESPONSE_BYTES = 20 * 1024 * 1024;

const ALLOWED_CALLER_ORIGINS = new Set([
  'https://app.getbased.health',
  'https://getbased.health',
  'https://www.getbased.health',
  'https://beta.getbased.health',
  'https://get-based.vercel.app',
]);
const MANAGED_PREVIEW_CALLER_ORIGINS = new Set([
  'https://get-based-managed-subscription-v2.vercel.app',
]);
export const OFFICIAL_WEARABLE_CLIENT_IDS = Object.freeze({
  oura: '8bb386cb-1b6e-4ab8-b852-ff47662667f6',
  withings: 'a91db99c24c9b52cea01993ad2bd67bb1515921b09d0a3c04d40a7dc1d1b748a',
  polar: 'd4402bda-aaf6-4b54-be8c-00b789938a1f',
});
const OFFICIAL_WEARABLE_REDIRECT_URIS = new Set([
  'https://app.getbased.health/',
  'https://getbased.health/app',
  'https://beta.getbased.health/',
  'https://beta.getbased.health/app',
]);

const HEADER_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const PROXY_ALLOWED_HEADER_NAMES = new Set([
  'accept',
  'authorization',
  'content-type',
  'api-key',
  'x-api-key',
  'anthropic-version',
  'openai-organization',
  'openai-project',
  'http-referer',
  'x-title',
]);
const PROXY_BLOCKED_HEADER_NAMES = new Set([
  'connection',
  'content-length',
  'cookie',
  'host',
  'proxy-authorization',
  'set-cookie',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function isGetbasedOperatedHostname(value: string) {
  const hostname = String(value || '').toLowerCase().replace(/\.$/, '');
  return hostname === 'getbased.health'
    || hostname.endsWith('.getbased.health')
    || hostname === 'get-based.vercel.app';
}

export function isGetbasedOperatedRelayHost(req: ProxyCaller) {
  if (typeof process !== 'undefined' && process.env?.GETBASED_OPERATED_RELAY === '1') return true;
  const productionUrl = typeof process !== 'undefined'
    ? String(process.env?.VERCEL_PROJECT_PRODUCTION_URL || '').toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '')
    : '';
  // Vercel supplies this immutable project-level value to production and
  // Preview functions. It distinguishes our Preview URLs from an unrelated
  // self-hoster whose project also happens to be deployed on vercel.app.
  // The system value uses the shortest custom production domain when present.
  if (isGetbasedOperatedHostname(productionUrl)) return true;
  const hostnames: string[] = [];
  try { hostnames.push(new URL(req.url).hostname); } catch {}
  for (const header of ['host', 'x-forwarded-host']) {
    const value = req.headers.get(header);
    if (value) hostnames.push(String(value).split(',')[0]!.trim().split(':')[0]!);
  }
  return hostnames.some(isGetbasedOperatedHostname);
}

export function isAllowedProxyCallerOrigin(req: ProxyCaller) {
  const origin = req.headers.get('origin') || '';
  if (!origin) return false;
  try {
    const caller = new URL(origin);
    const requestUrl = new URL(req.url);
    if (caller.origin === requestUrl.origin) return true;
    if (!isGetbasedOperatedRelayHost(req)) return false;
    return ALLOWED_CALLER_ORIGINS.has(caller.origin) || MANAGED_PREVIEW_CALLER_ORIGINS.has(caller.origin);
  } catch {
    return false;
  }
}

export function proxyCorsHeaders(req: ProxyCaller) {
  const origin = req.headers.get('origin') || '';
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
    'Vary': 'Origin',
  };
  if (isAllowedProxyCallerOrigin(req)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

export function validateOperatedOAuthPayload(payload: Record<string, unknown>) {
  for (const provider of ['oura', 'withings', 'polar'] as const) {
    for (const mode of ['exchange', 'refresh']) {
      const request = payload[`${provider}_token_${mode}`];
      if (!request) continue;
      if (typeof request !== 'object' || Array.isArray(request)) {
        return 'Hosted OAuth request has an invalid shape.';
      }
      const allowedKeys = mode === 'exchange'
        ? new Set(['code', 'redirect_uri', 'client_id'])
        : new Set(['refresh_token', 'client_id']);
      if (!Object.keys(request).every(key => allowedKeys.has(key))) {
        return 'Hosted OAuth request contains unsupported fields.';
      }
      if ((request as Record<string, unknown>).client_id !== OFFICIAL_WEARABLE_CLIENT_IDS[provider]) {
        return 'Hosted OAuth client_id does not match the official application.';
      }
      if (mode === 'exchange' && !OFFICIAL_WEARABLE_REDIRECT_URIS.has((request as Record<string, unknown>).redirect_uri as string)) {
        return 'Hosted OAuth redirect_uri is not registered for the official application.';
      }
    }
  }
  return '';
}

/**
 * Validate the dedicated CAMS envelope. A getbased-operated relay forces the
 * privacy grid even if a hostile client sends more precise coordinates.
 */
export function normalizeCamsRelayPayload(
  payload: Record<string, unknown>, { forcePrivacyRounding = false }: { forcePrivacyRounding?: boolean } = {},
): ProxyValidation<CamsRelayCoordinates> {
  const allowedKeys = new Set(['meteo', 'latitude', 'longitude', 'time']);
  if (!Object.keys(payload).every(key => allowedKeys.has(key))) {
    return { ok: false, error: 'CAMS request contains unsupported fields' };
  }
  const latitude = payload.latitude;
  const longitude = payload.longitude;
  if (typeof latitude !== 'number' || typeof longitude !== 'number'
      || !Number.isFinite(latitude) || !Number.isFinite(longitude)
      || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    return { ok: false, error: 'Invalid latitude/longitude' };
  }
  const time = payload.time == null ? '' : payload.time;
  if (typeof time !== 'string' || time.length > 40 || /[\r\n]/.test(time)
      || (time && !Number.isFinite(Date.parse(time)))) {
    return { ok: false, error: 'Invalid CAMS time' };
  }
  const round = (value: number) => {
    const rounded = Math.round(value * 10) / 10;
    return Object.is(rounded, -0) ? 0 : rounded;
  };
  return {
    ok: true,
    latitude: forcePrivacyRounding ? round(latitude) : latitude,
    longitude: forcePrivacyRounding ? round(longitude) : longitude,
    time,
  };
}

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
    if (addr.endsWith(':')) addr += ':'; // preserve '::' when v4 followed '::'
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

function ipv4FromWords(hi: number, lo: number) {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isProxyHostBlocked(host: string | null | undefined): boolean {
  if (!host) return true;
  const raw = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  const h = raw.toLowerCase().replace(/\.+$/, '');
  if (!h) return true;
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true;
  if ([
    '.home',
    '.internal',
    '.invalid',
    '.lan',
    '.local',
    '.localdomain',
    '.localhost',
    '.test',
  ].some(suffix => h.endsWith(suffix))) return true;
  if (h === '168.63.129.16') return true;
  if (h.includes(':')) {
    const words = parseIPv6Words(h);
    if (!words) return true;
    const [w0, w1, w2, w3, w4, w5, w6, w7] = words as [number, number, number, number, number, number, number, number];
    // IPv4-mapped (::ffff:0:0/96) or IPv4-compatible (::/96)
    if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && (w5 === 0xffff || w5 === 0)) {
      if (w5 === 0 && w6 === 0 && (w7 === 0 || w7 === 1)) return true;
      return isProxyHostBlocked(ipv4FromWords(w6, w7));
    }
    // 6to4 (2002::/16) — always validate embedded IPv4 (handles compressed 2002:7f00::1 too)
    if (w0 === 0x2002) return isProxyHostBlocked(ipv4FromWords(w1, w2));
    // Teredo (2001:0000::/32), Benchmarking (2001:0002::/48), ORCHID (2001:0010::/28, 2001:0020::/28), Documentation (2001:0db8::/32, 3fff::/20)
    if (w0 === 0x2001 && (w1 === 0x0000 || w1 === 0x0002 || w1 === 0x0db8 || (w1 >= 0x0010 && w1 <= 0x002f))) return true;
    if (w0 === 0x3fff && w1 <= 0x0fff) return true;
    // Reject IPv6 zone identifiers (link-local scope IDs are never valid global unicast hosts)
    if (h.includes('%')) return true;
    // Allow only global unicast 2000::/3 (0x2000..0x3fff)
    return w0 < 0x2000 || w0 > 0x3fff;
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  for (let i = 1; i <= 4; i++) {
    const octet = m[i]!;
    if (octet.length > 1 && octet[0] === '0') return true;
    const n = +octet;
    if (n > 255) return true;
  }
  const a = +m[1]!, b = +m[2]!, c = +m[3]!;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

export function isAllowedProxyUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    if (isProxyHostBlocked(u.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

export function normalizeProxyMethod(method: unknown) {
  const normalized = String(method || 'POST').trim().toUpperCase();
  return PROXY_ALLOWED_METHODS.has(normalized) ? normalized : null;
}

export function sanitizeProxyHeaders(headers: unknown = {}): ProxyValidation<{ headers: Record<string, string> }> {
  if (headers == null) return { ok: true, headers: {} };
  if (typeof headers !== 'object' || Array.isArray(headers)) {
    return { ok: false, error: 'Proxy headers must be an object' };
  }
  const out: Record<string, string> = {};
  const seenLower = new Set<string>();
  for (const [rawName, rawValue] of Object.entries(headers as Record<string, unknown>)) {
    if (rawValue == null) continue;
    const name = String(rawName || '').trim();
    const lower = name.toLowerCase();
    if (!name || !HEADER_NAME_RE.test(name)) return { ok: false, error: `Proxy header not allowed: ${name || '(empty)'}` };
    if (seenLower.has(lower)) return { ok: false, error: `Duplicate proxy header not allowed: ${name}` };
    if (PROXY_BLOCKED_HEADER_NAMES.has(lower) || lower.startsWith('x-forwarded-')) {
      return { ok: false, error: `Proxy header not allowed: ${name}` };
    }
    if (!PROXY_ALLOWED_HEADER_NAMES.has(lower)) {
      return { ok: false, error: `Proxy header not allowed: ${name}` };
    }
    const value = String(rawValue);
    if (/[\r\n\0]/.test(value)) return { ok: false, error: `Proxy header has invalid value: ${name}` };
    seenLower.add(lower);
    out[name] = value;
  }
  return { ok: true, headers: out };
}

const HOSTED_OURA_PATHS = new Set([
  '/v2/usercollection/personal_info',
  '/v2/usercollection/sleep',
  '/v2/usercollection/daily_sleep',
  '/v2/usercollection/daily_readiness',
  '/v2/usercollection/daily_spo2',
  '/v2/usercollection/daily_activity',
  '/v2/usercollection/daily_stress',
  '/v2/usercollection/daily_resilience',
  '/v2/usercollection/daily_cardiovascular_age',
  '/v2/usercollection/vO2_max',
  '/v2/usercollection/heartrate',
]);

function lowerCaseHeaders(headers: Record<string, unknown> | null | undefined) {
  return Object.fromEntries(Object.entries(headers || {}).map(([name, value]) => [name.toLowerCase(), value]));
}

function onlyHeaderNames(headers: Record<string, unknown>, allowed: ReadonlySet<string>) {
  return Object.keys(headers).every(name => allowed.has(name));
}

function hasBearerAuthorization(headers: Record<string, unknown>) {
  return typeof headers.authorization === 'string'
    && /^Bearer [^\s\r\n]{1,8192}$/.test(headers.authorization);
}

function hasNoBody(body: unknown) {
  return body == null || body === '';
}

function hasOnlyQueryKeys(url: Pick<URL, 'searchParams'>, allowed: ReadonlySet<string>) {
  const seen = new Set<string>();
  for (const [key, value] of url.searchParams) {
    if (!allowed.has(key) || seen.has(key) || value.length > 4096) return false;
    seen.add(key);
  }
  return true;
}

function isHostedOuraQuery(url: URL) {
  const allowed = url.pathname === '/v2/usercollection/heartrate'
    ? new Set(['start_datetime', 'end_datetime', 'next_token'])
    : new Set(['start_date', 'end_date', 'next_token']);
  return hasOnlyQueryKeys(url, allowed) && !url.hash;
}

function isHostedWithingsBody(url: URL, body: string) {
  if (url.search || url.hash) return false;
  const expectedAction = new Map([
    ['/measure', 'getmeas'],
    ['/v2/sleep', 'getsummary'],
  ]).get(url.pathname);
  if (!expectedAction) return false;
  const allowed = new Set([
    'action', 'startdate', 'enddate', 'lastupdate', 'category',
    'startdateymd', 'enddateymd', 'data_fields', 'offset',
  ]);
  const params = new URLSearchParams(body);
  if (params.get('action') !== expectedAction || !hasOnlyQueryKeys({ searchParams: params }, allowed)) return false;
  return [...params.values()].every(value => value.length <= 4096);
}

function isHostedFitbitTokenBody(body: string) {
  const params = new URLSearchParams(body);
  const grantType = params.get('grant_type');
  const allowed = grantType === 'authorization_code'
    ? new Set(['grant_type', 'code', 'redirect_uri', 'client_id', 'code_verifier'])
    : grantType === 'refresh_token'
      ? new Set(['grant_type', 'refresh_token', 'client_id'])
      : null;
  if (!allowed || !hasOnlyQueryKeys({ searchParams: params }, allowed)) return false;
  if (![...allowed].every(key => params.has(key) && params.get(key)!.length > 0 && params.get(key)!.length <= 8192)) return false;
  if (params.get('client_id') !== '23VBN8') return false;
  if (grantType === 'authorization_code' && !new Set([
    'https://app.getbased.health',
    'https://getbased.health/app',
    'https://beta.getbased.health/',
  ]).has(params.get('redirect_uri')!)) return false;
  return true;
}

function isHostedPolarRequest(url: URL, method: string | null, headers: Record<string, unknown>, body: unknown) {
  if (url.origin !== 'https://www.polaraccesslink.com' || url.search || url.hash) return false;
  const segment = '[A-Za-z0-9._~-]+';
  const apiHeaders = new Set(['accept', 'authorization', 'content-type']);
  if (!hasBearerAuthorization(headers) || !onlyHeaderNames(headers, apiHeaders)) return false;

  if (method === 'POST' && url.pathname === '/v3/users') {
    try {
      const parsed: unknown = typeof body === 'string' ? JSON.parse(body) : body;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        && Object.keys(parsed).length === 1
        && typeof (parsed as Record<string, unknown>)['member-id'] === 'string'
        && (parsed as { 'member-id': string })['member-id'].length > 0
        && (parsed as { 'member-id': string })['member-id'].length <= 255;
    } catch {
      return false;
    }
  }
  if (method === 'GET' && hasNoBody(body)) {
    return new RegExp(`^/v3/users/${segment}(?:/nights/sleep)?$`).test(url.pathname)
      || new RegExp(`^/v3/users/${segment}/(?:activity-transactions/${segment}/activities/${segment}|exercise-transactions/${segment}/exercises/${segment}|activity/${segment}|exercises/${segment})$`).test(url.pathname);
  }
  if (method === 'POST' && hasNoBody(body)) {
    return new RegExp(`^/v3/users/${segment}/(?:activity-transactions|exercise-transactions)$`).test(url.pathname);
  }
  if (method === 'PUT' && hasNoBody(body)) {
    return new RegExp(`^/v3/users/${segment}/(?:activity-transactions|exercise-transactions)/${segment}$`).test(url.pathname);
  }
  return false;
}

/**
 * Classify the legacy generic envelope on a getbased-operated deployment.
 * Only the exact compatibility calls still used by the hosted product are
 * admitted. Arbitrary authenticated or body-bearing forwarding is reserved
 * for infrastructure controlled by a self-hoster.
 */
export function classifyHostedProxyRequest(
  { url: rawUrl, method, headers: rawHeaders, body, purpose }: HostedProxyRequest,
): ProxyValidation<{ operation: HostedProxyOperation }> {
  let url;
  try { url = new URL(rawUrl); } catch { return { ok: false, error: 'Hosted proxy URL is invalid' }; }
  const headers = lowerCaseHeaders(rawHeaders);

  if (url.href === 'https://nras.attestation.nvidia.com/v3/attest/gpu'
      && method === 'POST'
      && typeof body === 'string'
      && body.length > 0
      && onlyHeaderNames(headers, new Set(['accept', 'content-type']))) {
    return { ok: true, operation: 'nvidia-nras-attestation' };
  }

  if (url.origin === 'https://api.ouraring.com'
      && method === 'GET'
      && HOSTED_OURA_PATHS.has(url.pathname)
      && isHostedOuraQuery(url)
      && hasNoBody(body)
      && hasBearerAuthorization(headers)
      && onlyHeaderNames(headers, new Set(['accept', 'authorization']))) {
    return { ok: true, operation: 'oura-data' };
  }

  if (isHostedPolarRequest(url, method, headers, body)) {
    return { ok: true, operation: 'polar-data' };
  }

  if (url.origin === 'https://wbsapi.withings.net'
      && method === 'POST'
      && typeof body === 'string'
      && isHostedWithingsBody(url, body)
      && hasBearerAuthorization(headers)
      && headers['content-type'] === 'application/x-www-form-urlencoded'
      && onlyHeaderNames(headers, new Set(['accept', 'authorization', 'content-type']))) {
    return { ok: true, operation: 'withings-data' };
  }

  if (url.origin === 'https://api.fitbit.com'
      && method === 'GET'
      && !url.search
      && !url.hash
      && /^\/(?:1|1\.2)\/user\/-\/(?:profile\.json|hrv\/date\/\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}\.json|activities\/(?:heart|steps)\/date\/\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}\.json|sleep\/date\/\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}\.json|spo2\/date\/\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}\.json|temp\/skin\/date\/\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}\.json|body\/log\/weight\/date\/\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}\.json)$/.test(url.pathname)
      && hasNoBody(body)
      && hasBearerAuthorization(headers)
      && onlyHeaderNames(headers, new Set(['accept', 'authorization']))) {
    return { ok: true, operation: 'fitbit-data' };
  }

  if (url.href === 'https://api.fitbit.com/oauth2/token'
      && method === 'POST'
      && typeof body === 'string'
      && isHostedFitbitTokenBody(body)
      && headers['content-type'] === 'application/x-www-form-urlencoded'
      && onlyHeaderNames(headers, new Set(['accept', 'content-type']))) {
    return { ok: true, operation: 'fitbit-oauth' };
  }

  // Product/device URL import needs an arbitrary public page, but never user
  // credentials, a request body, or non-standard ports. Redirect and DNS validation still apply.
  if (purpose === 'public-page'
      && method === 'GET'
      && (!url.port || url.port === '443')
      && hasNoBody(body)
      && onlyHeaderNames(headers, new Set(['accept']))) {
    return { ok: true, operation: 'public-page' };
  }

  return {
    ok: false,
    error: 'This hosted proxy operation is not available. Use browser-direct access or a proxy on infrastructure you control.',
  };
}
