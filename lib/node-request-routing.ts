import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';

export function boundedInteger(value: unknown, fallback: number, min: number, max: number) {
  const parsed = Number.parseInt(String(value || ''), 10);
  return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

function firstForwardedValue(value: unknown) {
  return String(value || '').split(',')[0]!.trim();
}

export class InvalidRequestTargetError extends Error {
  constructor(message = 'Invalid request target') {
    super(message);
    this.name = 'InvalidRequestTargetError';
  }
}

export function parseOriginFormRequestTarget(rawUrl: unknown, origin = 'http://localhost') {
  const target = rawUrl == null || rawUrl === '' ? '/' : String(rawUrl);
  if (!target.startsWith('/') || target.startsWith('//') || target.startsWith('/\\') || /[\u0000-\u001f\u007f\s]/.test(target)) {
    throw new InvalidRequestTargetError();
  }
  const base = new URL(origin);
  let parsed: URL;
  try {
    parsed = new URL(target, base);
  } catch {
    throw new InvalidRequestTargetError();
  }
  if (parsed.origin !== base.origin) {
    throw new InvalidRequestTargetError();
  }
  return parsed;
}

export function requestUrl(incoming: IncomingMessage, trustForwarded = true) {
  const rawProto = trustForwarded ? String(incoming.headers['x-forwarded-proto'] || '') : '';
  const forwardedProto = firstForwardedValue(rawProto).toLowerCase();
  const protocol = forwardedProto === 'https' ? 'https' : 'http';
  const rawForwardedHost = trustForwarded ? String(incoming.headers['x-forwarded-host'] || '') : '';
  const rawHeaderHost = String(incoming.headers.host || '');
  if (/[\r\n\0]/.test(rawForwardedHost) || /[\r\n\0]/.test(rawHeaderHost)) {
    throw new InvalidRequestTargetError('Invalid Host header');
  }
  const forwardedHost = trustForwarded ? firstForwardedValue(rawForwardedHost) : '';
  const rawHost = forwardedHost || firstForwardedValue(rawHeaderHost) || 'localhost';
  if (/[\s/@\\?#\u0000-\u001f\u007f]/.test(rawHost)) throw new InvalidRequestTargetError('Invalid Host header');
  return parseOriginFormRequestTarget(incoming.url, `${protocol}://${rawHost}`).toString();
}

export function nodeRelayHeaders(incoming: IncomingMessage, trustForwarded: boolean) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (value == null) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
    } else {
      headers.set(name, value);
    }
  }
  const forwarded = (headers.get('x-forwarded-for') || '').split(',').map(item => item.trim()).filter(Boolean).at(-1);
  for (const name of ['x-forwarded-for', 'x-vercel-forwarded-for', 'x-real-ip', 'cf-connecting-ip']) headers.delete(name);
  if (!trustForwarded) {
    headers.delete('x-forwarded-host');
    headers.delete('x-forwarded-proto');
  }
  const peer = incoming.socket.remoteAddress || 'unknown-client';
  headers.set('x-forwarded-for', (trustForwarded && forwarded && isIP(forwarded) ? forwarded : peer).slice(0, 128));
  return headers;
}
