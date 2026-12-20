import { createOAuthTokenForm } from './oauth-token-form.js';
import type { OAuthGrant, OAuthTokenFields, OAuthTokenFormSpec } from './oauth-token-form.js';
import type { IncomingMessage, ServerResponse, ClientRequest } from 'node:http';
import type { ProxyValidation } from './proxy-policy.js';

import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import {
  PROXY_MAX_REQUEST_BYTES,
  PROXY_MAX_RESPONSE_BYTES,
  isAllowedProxyUrl,
  normalizeCamsRelayPayload,
  normalizeProxyMethod,
  sanitizeProxyHeaders,
} from './proxy-policy.js';
import { createPinnedProxyLookup, resolveProxyAddresses } from './proxy-network.js';

const DEV_PROXY_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DEV_PROXY_MAX_REDIRECTS = 5;

const devProxyDnsLookup: LookupFunction = (hostname, options, callback) => {
  void resolveProxyAddresses(hostname).then(
    addresses => createPinnedProxyLookup(addresses)(
      hostname,
      typeof options === 'object' ? options : { family: options },
      callback as Parameters<ReturnType<typeof createPinnedProxyLookup>>[2],
    ),
    error => (callback as (err: NodeJS.ErrnoException | null) => void)(error as NodeJS.ErrnoException),
  );
};

type DevCorsHeaders = (req: IncomingMessage) => Record<string, string>;
interface DevProxyOptions {
  corsHeaders: DevCorsHeaders;
  env?: Record<string, string | undefined>;
}
interface PostalRow {
  address?: { postcode?: unknown } | null;
  name?: unknown; lat?: unknown; lon?: unknown; display_name?: unknown;
}

// Used only to recognize an operator's explicit UVDATA_UPSTREAM choice and
// select the private POST contract. Merely running the public source never
// opts a self-hoster into getbased infrastructure.
export const DEFAULT_UVDATA_UPSTREAM = 'https://uvdata.getbased.health';
export const WEARABLE_CLIENT_ID_VARS = [
  ['OURA_CLIENT_ID', 'oura'],
  ['WITHINGS_CLIENT_ID', 'withings'],
  ['ULTRAHUMAN_CLIENT_ID', 'ultrahuman'],
  ['POLAR_CLIENT_ID', 'polar'],
  ['WHOOP_CLIENT_ID', 'whoop'],
  ['FITBIT_CLIENT_ID', 'fitbit'],
  ['GOOGLE_HEALTH_CLIENT_ID', 'google_health'],
] as const;

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function collectWearableOverrides(env: unknown) {
  const out: Record<string, string> = {};
  if (!env || typeof env !== 'object') return out;
  for (const [key, id] of WEARABLE_CLIENT_ID_VARS) {
    const value = (env as Record<string, unknown>)[key];
    if (typeof value === 'string' && value.trim()) out[id] = value.trim();
  }
  return out;
}

export function collectWearableConfigured(env: Record<string, unknown> | null | undefined) {
  const hasEnv = (key: string) => typeof env?.[key] === 'string' && (env[key] as string).trim();
  return {
    google_health: env?.GOOGLE_HEALTH_ENABLED === 'true'
      && Boolean(hasEnv('GOOGLE_HEALTH_CLIENT_ID') && hasEnv('GOOGLE_HEALTH_CLIENT_SECRET')),
    ultrahuman: env?.ULTRAHUMAN_ENABLED === 'true'
      && Boolean(hasEnv('ULTRAHUMAN_CLIENT_ID') && hasEnv('ULTRAHUMAN_CLIENT_SECRET')),
    whoop: env?.WHOOP_ENABLED === 'true'
      && Boolean(hasEnv('WHOOP_CLIENT_ID') && hasEnv('WHOOP_CLIENT_SECRET')),
  };
}

const DEV_PROXY_OPERATION_FIELDS = new Map([
  ['wearable_runtime_config', 'wearable-runtime-config'],
  ['oura_token_exchange', 'oura-exchange'],
  ['oura_token_refresh', 'oura-refresh'],
  ['ultrahuman_token_exchange', 'ultrahuman-exchange'],
  ['ultrahuman_token_refresh', 'ultrahuman-refresh'],
  ['whoop_token_exchange', 'whoop-exchange'],
  ['whoop_token_refresh', 'whoop-refresh'],
  ['withings_token_exchange', 'withings-exchange'],
  ['withings_token_refresh', 'withings-refresh'],
  ['polar_token_exchange', 'polar-exchange'],
  ['polar_token_refresh', 'polar-refresh'],
  ['google_health_token_exchange', 'google-health-exchange'],
  ['google_health_token_refresh', 'google-health-refresh'],
]);

export function classifyDevProxyOperation(payload: unknown): ProxyValidation<{ operation: string }> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: 'Proxy request body must be an object' };
  }
  const requested: string[] = [];
  for (const [field, operation] of DEV_PROXY_OPERATION_FIELDS) {
    if (field === 'wearable_runtime_config' ? (payload as Record<string, unknown>)[field] === true : Boolean((payload as Record<string, unknown>)[field])) {
      requested.push(operation);
    }
  }
  if ((payload as Record<string, unknown>).meteo === 'cams') requested.push('cams');
  if ((payload as Record<string, unknown>).meteo === 'postal_geocode') requested.push('postal-geocode');
  if (requested.length > 1 || (requested.length === 1 && Object.prototype.hasOwnProperty.call(payload, 'url'))) {
    return { ok: false, error: 'Proxy request must select exactly one operation' };
  }
  return { ok: true, operation: requested[0] || 'generic' };
}

export function _sendCappedProxyResponse(
  req: IncomingMessage, res: ServerResponse, proxyRes: IncomingMessage,
  corsHeaders: DevCorsHeaders,
) {
  const contentType = proxyRes.headers?.['content-type'] || 'application/json';
  const contentLength = parseInt(proxyRes.headers?.['content-length'] || '0', 10);
  const proxyCorsHeaders = {
    ...corsHeaders(req),
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
  let finished = false;
  const fail = (message: string) => {
    if (finished) return;
    finished = true;
    try { proxyRes.destroy?.(); } catch {}
    writeJson(req, res, corsHeaders, 502, { error: message });
  };
  proxyRes.on('error', error => fail(`Upstream error: ${errorMessage(error)}`));
  if (contentLength > PROXY_MAX_RESPONSE_BYTES) {
    fail('Proxy response exceeds size cap');
    return;
  }
  const chunks: Buffer[] = [];
  let responseBytes = 0;
  proxyRes.on('data', chunk => {
    if (finished) return;
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    responseBytes += buffer.length;
    if (responseBytes > PROXY_MAX_RESPONSE_BYTES) {
      fail('Proxy response exceeds size cap');
      return;
    }
    chunks.push(buffer);
  });
  proxyRes.on('end', () => {
    if (finished) return;
    finished = true;
    if (res.writableEnded || res.destroyed) return;
    res.writeHead(proxyRes.statusCode || 200, {
      'Content-Type': contentType,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      ...proxyCorsHeaders,
    });
    res.end(Buffer.concat(chunks, responseBytes));
  });
  proxyRes.on('aborted', () => fail('Upstream response interrupted'));
  proxyRes.on('close', () => { if (!finished) fail('Upstream response interrupted'); });
}

function writeJson(
  req: IncomingMessage, res: ServerResponse, corsHeaders: DevCorsHeaders,
  status: number, body: unknown,
) {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json', ...corsHeaders(req) });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function boundUpstreamTimeout(
  upstream: ClientRequest, req: IncomingMessage, res: ServerResponse,
  corsHeaders: DevCorsHeaders,
) {
  upstream.setTimeout?.(180_000, () => {
    writeJson(req, res, corsHeaders, 504, { error: 'Proxy upstream timed out' });
    upstream.destroy();
  });
}

function bindClientDisconnect(req: IncomingMessage, res: ServerResponse, onDisconnect: () => void) {
  const onClose = () => { if (!res.writableEnded) onDisconnect(); };
  req.once?.('aborted', onDisconnect);
  res.once?.('close', onClose);
  return () => {
    req.removeListener?.('aborted', onDisconnect);
    res.removeListener?.('close', onClose);
  };
}

function normalizeRoundedCoord(value: number) {
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function handleDevPostalGeocode(
  payload: Record<string, unknown>, req: IncomingMessage,
  res: ServerResponse, corsHeaders: DevCorsHeaders,
) {
  const country = typeof payload.country === 'string' ? payload.country.trim() : '';
  const postalCode = typeof payload.postalCode === 'string' ? payload.postalCode.trim() : '';
  if (!country || !postalCode || country.length > 80 || postalCode.length > 24
      || !/^[\p{L}\p{N} .'-]+$/u.test(country)
      || !/^[\p{L}\p{N} .-]+$/u.test(postalCode)) {
    writeJson(req, res, corsHeaders, 400, { error: 'Invalid country/postal code' });
    return;
  }
  const qs = new URLSearchParams({
    country,
    postalcode: postalCode,
    format: 'jsonv2',
    limit: '3',
    addressdetails: '1',
  });
  const endpoint = `https://nominatim.openstreetmap.org/search?${qs.toString()}`;
  let finished = false;
  let cleanupDisconnect = () => {};
  const fail = (status: number, message: string) => {
    if (finished) return;
    finished = true;
    cleanupDisconnect();
    writeJson(req, res, corsHeaders, status, { error: message });
  };
  const upstream = https.get(endpoint, {
    lookup: devProxyDnsLookup,
    headers: {
      'Accept': 'application/json',
      'User-Agent': 'getbased-health-location-proxy/1.0 (+https://getbased.health)',
    },
  }, upstreamRes => {
    const declaredBytes = Number.parseInt(String(upstreamRes.headers?.['content-length'] || '0'), 10);
    if (Number.isFinite(declaredBytes) && declaredBytes > 64 * 1024) {
      fail(502, 'Location response exceeds size cap');
      upstreamRes.destroy?.();
      return;
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    upstreamRes.on('data', chunk => {
      if (finished) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      bytes += buf.byteLength;
      if (bytes > 64 * 1024) {
        fail(502, 'Location response exceeds size cap');
        upstreamRes.destroy?.();
        return;
      }
      chunks.push(buf);
    });
    upstreamRes.on('end', () => {
      if (finished) return;
      const status = upstreamRes.statusCode || 500;
      if (status >= 300) {
        fail(status >= 400 ? status : 502, 'Location lookup unavailable');
        return;
      }
      try {
        const json: unknown = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'));
        const results: (PostalRow | null)[] = Array.isArray(json) ? json : [];
        const normalizedPostal = postalCode.replace(/\s+/g, '').toLowerCase();
        const match = results.find(item => String(item?.address?.postcode || item?.name || '').replace(/\s+/g, '').toLowerCase() === normalizedPostal)
          || results[0];
        const latitude = Number(match?.lat);
        const longitude = Number(match?.lon);
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
          fail(404, 'Location not found');
          return;
        }
        finished = true;
        cleanupDisconnect();
        writeJson(req, res, corsHeaders, 200, {
          latitude: normalizeRoundedCoord(latitude),
          longitude: normalizeRoundedCoord(longitude),
          accuracyKm: 11,
          timezone: null,
          label: typeof match!.display_name === 'string' ? match!.display_name : `${postalCode}, ${country}`,
          source: 'postal-area',
          resolvedAt: Date.now(),
          attribution: '© OpenStreetMap contributors',
        });
      } catch {
        fail(502, 'Invalid location response');
      }
    });
    upstreamRes.on('error', error => fail(502, `Location lookup unavailable: ${errorMessage(error)}`));
  });
  cleanupDisconnect = bindClientDisconnect(req, res, () => upstream.destroy());
  boundUpstreamTimeout(upstream, req, res, corsHeaders);
  upstream.on('error', error => {
    const code = (error as { code?: unknown } | null)?.code;
    fail(code === 'PROXY_DNS_BLOCKED' ? 403 : 502, code === 'PROXY_DNS_BLOCKED' ? 'URL not allowed' : `Location lookup unavailable: ${errorMessage(error)}`);
  });
}

function proxyOAuthToken(
  req: IncomingMessage, res: ServerResponse, corsHeaders: DevCorsHeaders,
  endpoint: string, form: URLSearchParams, errorPrefix: string, headers: Record<string, string> = {},
) {
  let cleanupDisconnect = () => {};
  const tokenReq = https.request(endpoint, {
    method: 'POST',
    lookup: devProxyDnsLookup,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
  }, tokenRes => {
    tokenRes.once?.('end', cleanupDisconnect);
    tokenRes.once?.('close', cleanupDisconnect);
    _sendCappedProxyResponse(req, res, tokenRes, corsHeaders);
  });
  cleanupDisconnect = bindClientDisconnect(req, res, () => tokenReq.destroy());
  boundUpstreamTimeout(tokenReq, req, res, corsHeaders);
  tokenReq.on('error', error => {
    cleanupDisconnect();
    const code = (error as { code?: unknown } | null)?.code;
    writeJson(
      req, res, corsHeaders,
      code === 'PROXY_DNS_BLOCKED' ? 403 : 502,
      { error: code === 'PROXY_DNS_BLOCKED' ? 'URL not allowed' : `${errorPrefix}: ${errorMessage(error)}` },
    );
  });
  tokenReq.write(form.toString());
  tokenReq.end();
}

type DevOAuthTokenSpec = OAuthTokenFormSpec & {
  endpoint: string;
  errorPrefix: string;
  basicAuth?: boolean;
};

function relayDevOAuthToken(
  payload: Record<string, unknown>, grant: OAuthGrant,
  req: IncomingMessage, res: ServerResponse, corsHeaders: DevCorsHeaders, spec: DevOAuthTokenSpec,
) {
  const result = createOAuthTokenForm(payload[`${spec.provider}_token_${grant}`] as OAuthTokenFields, grant, spec);
  if (!result.ok) {
    writeJson(req, res, corsHeaders, 400, { error: result.error });
    return;
  }
  if (spec.basicAuth) {
    let clientIdStr: string;
    try { clientIdStr = String(result.clientId || ''); } catch {
      writeJson(req, res, corsHeaders, 400, { error: 'Invalid OAuth client_id' });
      return;
    }
    if (/[:\r\n\0]/.test(clientIdStr)) {
      writeJson(req, res, corsHeaders, 400, { error: 'Invalid OAuth client_id' });
      return;
    }
    const headers = {
      Accept: 'application/json;charset=UTF-8',
      Authorization: `Basic ${Buffer.from(`${clientIdStr}:${spec.secret}`).toString('base64')}`,
    };
    proxyOAuthToken(req, res, corsHeaders, spec.endpoint, result.form, spec.errorPrefix, headers);
    return;
  }
  proxyOAuthToken(req, res, corsHeaders, spec.endpoint, result.form, spec.errorPrefix, {});
}

export function handleDevApiProxy(req: IncomingMessage, res: ServerResponse, options: DevProxyOptions) {
  const corsHeaders = options.corsHeaders;
  const env = options.env ?? process.env;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      ...corsHeaders(req),
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    res.end();
    return true;
  }
  if (req.method !== 'POST') return false;

  const declaredBytes = Number.parseInt(String(req.headers?.['content-length'] || ''), 10);
  if (Number.isFinite(declaredBytes) && declaredBytes > PROXY_MAX_REQUEST_BYTES) {
    writeJson(req, res, corsHeaders, 413, '{"error":"Proxy request body too large"}');
    req.pause?.();
    return true;
  }
  const bodyChunks: Buffer[] = [];
  let bytes = 0;
  let aborted = false;
  req.on('data', chunk => {
    if (aborted) return;
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    bytes += buf.byteLength;
    if (bytes > PROXY_MAX_REQUEST_BYTES) {
      aborted = true;
      bodyChunks.length = 0;
      writeJson(req, res, corsHeaders, 413, '{"error":"Proxy request body too large"}');
      req.destroy();
      return;
    }
    bodyChunks.push(buf);
  });
  req.on('error', () => { aborted = true; bodyChunks.length = 0; });
  req.on('end', () => {
    if (aborted) return;
    const body = bytes ? Buffer.concat(bodyChunks, bytes).toString('utf8') : '';
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(body);
    } catch (error) {
      writeJson(req, res, corsHeaders, 400, { error: `Invalid JSON: ${errorMessage(error)}` });
      return;
    }
    try {
      const classified = classifyDevProxyOperation(payload);
      if (!classified.ok) {
        writeJson(req, res, corsHeaders, 400, { error: classified.error });
        return;
      }
      const operation = classified.operation;

      if (operation === 'wearable-runtime-config') {
        writeJson(req, res, corsHeaders, 200, {
          overrides: collectWearableOverrides(env),
          configured: collectWearableConfigured(env),
        });
        return;
      }

      if (operation === 'postal-geocode') {
        handleDevPostalGeocode(payload, req, res, corsHeaders);
        return;
      }

      if (operation === 'oura-exchange' || operation === 'oura-refresh') {
        const secret = env.OURA_CLIENT_SECRET;
        if (!secret) {
          writeJson(req, res, corsHeaders, 500, { error: 'OURA_CLIENT_SECRET not set — export it before `node dev-server.js`' });
          return;
        }
        relayDevOAuthToken(payload, operation === 'oura-exchange' ? 'exchange' : 'refresh', req, res, corsHeaders, {
          provider: 'oura', secret,
          endpoint: 'https://api.ouraring.com/oauth/token',
          errorPrefix: 'Token endpoint unreachable',
        });
        return;
      }

      if (operation === 'ultrahuman-exchange' || operation === 'ultrahuman-refresh') {
        const clientId = typeof env.ULTRAHUMAN_CLIENT_ID === 'string' ? env.ULTRAHUMAN_CLIENT_ID.trim() : '';
        const secret = env.ULTRAHUMAN_CLIENT_SECRET;
        if (env.ULTRAHUMAN_ENABLED !== 'true' || !clientId || typeof secret !== 'string' || !secret.trim()) {
          writeJson(req, res, corsHeaders, 503, { error: 'Ultrahuman is disabled on this deployment' });
          return;
        }
        relayDevOAuthToken(payload, operation === 'ultrahuman-exchange' ? 'exchange' : 'refresh', req, res, corsHeaders, {
          provider: 'ultrahuman', secret,
          endpoint: 'https://partner.ultrahuman.com/api/partners/oauth/token',
          errorPrefix: 'Ultrahuman token endpoint unreachable', clientId, clientMismatch: 'Ultrahuman client_id does not match this deployment',
        });
        return;
      }

      if (operation === 'whoop-exchange' || operation === 'whoop-refresh') {
        const clientId = typeof env.WHOOP_CLIENT_ID === 'string' ? env.WHOOP_CLIENT_ID.trim() : '';
        const secret = env.WHOOP_CLIENT_SECRET;
        if (env.WHOOP_ENABLED !== 'true' || !clientId || typeof secret !== 'string' || !secret.trim()) {
          writeJson(req, res, corsHeaders, 503, { error: 'WHOOP is disabled on this deployment' });
          return;
        }
        relayDevOAuthToken(payload, operation === 'whoop-exchange' ? 'exchange' : 'refresh', req, res, corsHeaders, {
          provider: 'whoop', secret,
          endpoint: 'https://api.prod.whoop.com/oauth/oauth2/token',
          errorPrefix: 'WHOOP token endpoint unreachable', clientId, clientMismatch: 'WHOOP client_id does not match this deployment', scope: 'offline',
          refreshFields: ['grant_type', 'refresh_token', 'client_id', 'client_secret', 'scope'],
        });
        return;
      }

      if (operation === 'withings-exchange' || operation === 'withings-refresh') {
        const secret = env.WITHINGS_CLIENT_SECRET;
        if (!secret) {
          writeJson(req, res, corsHeaders, 500, { error: 'WITHINGS_CLIENT_SECRET not set — export it before `node dev-server.js`' });
          return;
        }
        relayDevOAuthToken(payload, operation === 'withings-exchange' ? 'exchange' : 'refresh', req, res, corsHeaders, {
          provider: 'withings', secret,
          endpoint: 'https://wbsapi.withings.net/v2/oauth2',
          errorPrefix: 'Withings token endpoint unreachable',
          action: 'requesttoken',
          exchangeFields: ['action', 'grant_type', 'client_id', 'client_secret', 'code', 'redirect_uri'],
          refreshFields: ['action', 'grant_type', 'client_id', 'client_secret', 'refresh_token'],
        });
        return;
      }

      if (operation === 'polar-exchange' || operation === 'polar-refresh') {
        const secret = env.POLAR_CLIENT_SECRET;
        if (!secret) {
          writeJson(req, res, corsHeaders, 500, { error: 'POLAR_CLIENT_SECRET not set — add it to .env.local before `node dev-server.js`' });
          return;
        }
        relayDevOAuthToken(payload, operation === 'polar-exchange' ? 'exchange' : 'refresh', req, res, corsHeaders, {
          provider: 'polar', secret,
          endpoint: 'https://polarremote.com/v2/oauth2/token',
          errorPrefix: 'Polar token endpoint unreachable', basicAuth: true,
          exchangeFields: ['grant_type', 'code', 'redirect_uri'], refreshFields: ['grant_type', 'refresh_token'],
        });
        return;
      }

      if (operation === 'google-health-exchange' || operation === 'google-health-refresh') {
        const secret = env.GOOGLE_HEALTH_CLIENT_SECRET;
        const clientId = typeof env.GOOGLE_HEALTH_CLIENT_ID === 'string' ? env.GOOGLE_HEALTH_CLIENT_ID.trim() : '';
        if (env.GOOGLE_HEALTH_ENABLED !== 'true' || !secret || !clientId) {
          writeJson(req, res, corsHeaders, 503, { error: 'Google Health is disabled — set GOOGLE_HEALTH_ENABLED=true and configure both Google OAuth credentials' });
          return;
        }
        relayDevOAuthToken(payload, operation === 'google-health-exchange' ? 'exchange' : 'refresh', req, res, corsHeaders, {
          provider: 'google_health', secret,
          clientId, clientMismatch: 'Google Health client_id does not match this deployment',
          endpoint: 'https://oauth2.googleapis.com/token',
          errorPrefix: 'Google Health token endpoint unreachable',
        });
        return;
      }

      if (operation === 'cams') {
        const configuredUpstream = env.UVDATA_UPSTREAM ? env.UVDATA_UPSTREAM.replace(/\/+$/, '') : '';
        const bearer = env.UVDATA_BEARER || '';
        const upstream = configuredUpstream;
        if (!upstream) {
          writeJson(req, res, corsHeaders, 503, {
            error: 'CAMS relay upstream is empty. Set UVDATA_UPSTREAM or switch Sun Data Source to Open-Meteo.',
          });
          return;
        }
        const usePrivateRoute = upstream === DEFAULT_UVDATA_UPSTREAM;
        if (usePrivateRoute && !bearer) {
          writeJson(req, res, corsHeaders, 503, { error: 'CAMS relay bearer is not configured.' });
          return;
        }
        const normalized = normalizeCamsRelayPayload(payload, { forcePrivacyRounding: usePrivateRoute });
        if (!normalized.ok) {
          writeJson(req, res, corsHeaders, 400, { error: normalized.error });
          return;
        }
        const upstreamHeaders: Record<string, string> = { Accept: 'application/json' };
        if (bearer) upstreamHeaders.Authorization = `Bearer ${bearer}`;
        let requestBody = '';
        let upstreamUrl;
        if (usePrivateRoute) {
          upstreamUrl = `${upstream}/v1/uv`;
          upstreamHeaders['Content-Type'] = 'application/json';
          requestBody = JSON.stringify({
            latitude: normalized.latitude,
            longitude: normalized.longitude,
            ...(normalized.time ? { time: normalized.time } : {}),
          });
          upstreamHeaders['Content-Length'] = String(Buffer.byteLength(requestBody));
        } else {
          const query = new URLSearchParams({
            latitude: String(normalized.latitude),
            longitude: String(normalized.longitude),
          });
          if (normalized.time) query.set('time', normalized.time);
          upstreamUrl = `${upstream}/uv?${query.toString()}`;
        }
        let parsedUpstream: URL;
        try {
          parsedUpstream = new URL(upstreamUrl);
        } catch {
          writeJson(req, res, corsHeaders, 502, { error: 'CAMS relay upstream URL is invalid.' });
          return;
        }
        if (parsedUpstream.protocol !== 'https:' && parsedUpstream.protocol !== 'http:') {
          writeJson(req, res, corsHeaders, 502, { error: 'CAMS relay upstream URL must use HTTP or HTTPS.' });
          return;
        }
        const transport = parsedUpstream.protocol === 'https:' ? https : http;
        const responseCapBytes = 256 * 1024;
        let cleanupCamsDisconnect = () => {};
        const camsReq = transport.request(upstreamUrl, {
          method: usePrivateRoute ? 'POST' : 'GET',
          headers: upstreamHeaders,
        }, camsRes => {
          const contentType = camsRes.headers['content-type'] || 'application/json';
          if (usePrivateRoute && !/^application\/json(?:;|$)/i.test(contentType)) {
            cleanupCamsDisconnect();
            try { camsRes.destroy(); } catch {}
            writeJson(req, res, corsHeaders, 502, { error: 'CAMS relay returned an invalid content type' });
            return;
          }
          const declaredBytes = Number.parseInt(camsRes.headers['content-length'] || '0', 10);
          if (declaredBytes > responseCapBytes) {
            cleanupCamsDisconnect();
            try { camsRes.destroy(); } catch {}
            writeJson(req, res, corsHeaders, 502, { error: 'CAMS response exceeds size cap' });
            return;
          }
          const chunks: Buffer[] = [];
          let bytesPiped = 0;
          let finished = false;
          const fail = (message: string) => {
            if (finished) return;
            finished = true;
            cleanupCamsDisconnect();
            try { camsRes.destroy(); } catch {}
            writeJson(req, res, corsHeaders, 502, { error: message });
          };
          camsRes.on('data', chunk => {
            if (finished) return;
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
            bytesPiped += buffer.length;
            if (bytesPiped > responseCapBytes) {
              fail('CAMS response exceeds size cap');
              return;
            }
            chunks.push(buffer);
          });
          camsRes.on('end', () => {
            if (finished) return;
            finished = true;
            cleanupCamsDisconnect();
            res.writeHead(camsRes.statusCode || 502, {
              'Content-Type': contentType,
              'X-Content-Type-Options': 'nosniff',
              'Content-Security-Policy': "default-src 'none'; sandbox",
              ...corsHeaders(req),
              'Access-Control-Allow-Methods': 'POST, OPTIONS',
              'Access-Control-Allow-Headers': 'Content-Type',
            });
            res.end(Buffer.concat(chunks, bytesPiped));
          });
          camsRes.on('error', () => fail('CAMS upstream response failed'));
          camsRes.on('aborted', () => fail('CAMS upstream response aborted'));
          camsRes.on('close', () => { if (!finished) fail('CAMS upstream connection closed prematurely'); });
        });
        cleanupCamsDisconnect = bindClientDisconnect(req, res, () => camsReq.destroy());
        boundUpstreamTimeout(camsReq, req, res, corsHeaders);
        camsReq.on('error', error => {
          cleanupCamsDisconnect();
          writeJson(req, res, corsHeaders, 502, { error: `CAMS upstream unreachable: ${errorMessage(error)}` });
        });
        if (requestBody) camsReq.write(requestBody);
        camsReq.end();
        return;
      }

      const { url: targetUrl, headers: forwardHeaders, body: forwardBody, method: upstreamMethod } = payload;
      if (!targetUrl) {
        writeJson(req, res, corsHeaders, 400, '{"error":"missing url"}');
        return;
      }
      if (!isAllowedProxyUrl(targetUrl)) {
        writeJson(req, res, corsHeaders, 403, '{"error":"URL not allowed"}');
        return;
      }
      const fetchMethod = normalizeProxyMethod(upstreamMethod);
      if (!fetchMethod) {
        writeJson(req, res, corsHeaders, 405, '{"error":"Proxy method not allowed"}');
        return;
      }
      const safeHeaders = sanitizeProxyHeaders(forwardHeaders);
      if (!safeHeaders.ok) {
        writeJson(req, res, corsHeaders, 400, { error: safeHeaders.error });
        return;
      }
      const requestHeaders = { ...safeHeaders.headers };
      const hasContentType = Object.keys(requestHeaders).some(key => key.toLowerCase() === 'content-type');
      if (fetchMethod !== 'GET' && !hasContentType) requestHeaders['Content-Type'] = 'application/json';
      const initialBody = fetchMethod !== 'GET' && forwardBody
        ? (typeof forwardBody === 'string' ? forwardBody : JSON.stringify(forwardBody))
        : undefined;

      const sendProxyRequest = (
        currentUrl: string,
        currentMethod: string,
        currentHeaders: Record<string, string>,
        currentBody: string | undefined,
        redirects: number,
      ) => {
        const parsedCurrent = new URL(currentUrl);
        if (parsedCurrent.protocol !== 'https:') {
          writeJson(req, res, corsHeaders, 403, '{"error":"URL not allowed"}');
          return;
        }
        let redirected = false;
        let cleanupDisconnect = () => {};
        const proxyReq = https.request(
          currentUrl,
          { method: currentMethod, headers: currentHeaders, lookup: devProxyDnsLookup },
          proxyRes => {
            const status = proxyRes.statusCode || 200;
            const rawLocation = proxyRes.headers?.location;
            const location = Array.isArray(rawLocation) ? rawLocation[0] : rawLocation;
            if (DEV_PROXY_REDIRECT_STATUSES.has(status) && location) {
              redirected = true;
              cleanupDisconnect();
              try { proxyRes.destroy?.(); } catch {}
              try { proxyReq.destroy?.(); } catch {}
              if (redirects >= DEV_PROXY_MAX_REDIRECTS) {
                writeJson(req, res, corsHeaders, 502, { error: 'Proxy redirect limit exceeded' });
                return;
              }
              let nextUrl: string;
              try { nextUrl = new URL(location, currentUrl).toString(); } catch {
                writeJson(req, res, corsHeaders, 403, { error: 'Proxy redirect target not allowed' });
                return;
              }
              if (!isAllowedProxyUrl(nextUrl)) {
                writeJson(req, res, corsHeaders, 403, { error: 'Proxy redirect target not allowed' });
                return;
              }
              let nextMethod = currentMethod;
              let nextBody = currentBody;
              const nextHeaders = { ...currentHeaders };
              if (nextMethod !== 'HEAD' && (status === 303 || ((status === 301 || status === 302) && nextMethod === 'POST'))) {
                nextMethod = 'GET';
                nextBody = undefined;
                for (const name of Object.keys(nextHeaders)) {
                  if (['content-length', 'content-type'].includes(name.toLowerCase())) delete nextHeaders[name];
                }
              }
              if (new URL(nextUrl).origin !== parsedCurrent.origin) {
                for (const name of Object.keys(nextHeaders)) {
                  if (['api-key', 'authorization', 'x-api-key', 'xi-api-key'].includes(name.toLowerCase())) delete nextHeaders[name];
                }
                if (nextBody !== undefined) {
                  writeJson(req, res, corsHeaders, 403, { error: 'Cross-origin proxy redirects with a request body are not allowed' });
                  return;
                }
              }
              sendProxyRequest(nextUrl, nextMethod, nextHeaders, nextBody, redirects + 1);
              return;
            }
            proxyRes.once?.('end', cleanupDisconnect);
            proxyRes.once?.('close', cleanupDisconnect);
            _sendCappedProxyResponse(req, res, proxyRes, corsHeaders);
          },
        );
        cleanupDisconnect = bindClientDisconnect(req, res, () => proxyReq.destroy());
        boundUpstreamTimeout(proxyReq, req, res, corsHeaders);
        proxyReq.on('error', error => {
          cleanupDisconnect();
          if (redirected) return;
          const code = (error as { code?: unknown } | null)?.code;
          writeJson(
            req, res, corsHeaders,
            code === 'PROXY_DNS_BLOCKED' ? 403 : 502,
            { error: code === 'PROXY_DNS_BLOCKED' ? 'URL not allowed' : `Upstream error: ${errorMessage(error)}` },
          );
        });
        if (currentBody !== undefined) proxyReq.write(currentBody);
        proxyReq.end();
      };

      sendProxyRequest(targetUrl, fetchMethod, requestHeaders, initialBody, 0);
    } catch (error) {
      writeJson(req, res, corsHeaders, 502, { error: `Proxy dispatch failed: ${errorMessage(error)}` });
    }
  });
  return true;
}
