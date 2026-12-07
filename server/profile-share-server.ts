// Minimal Node adapter for the SQLite-backed encrypted profile-share service.
// It never logs request URLs, identifiers, headers, bodies, or responses.

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProfileShareObjectStore, ProfileShareHandler } from '../lib/profile-share-service.js';

import {
  InvalidRequestTargetError,
  boundedInteger,
  nodeRelayHeaders,
  parseOriginFormRequestTarget,
  requestUrl,
} from '../lib/node-request-routing.js';

import { createServer } from 'node:http';
import { realpathSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  handleProfileShareRequest,
  maintainProfileShareStorage,
} from '../lib/profile-share-service.js';
import { createSqliteProfileShareStore } from '../lib/profile-share-sqlite-store.js';

export interface ServerOptions {
  store?: ProfileShareObjectStore & {
    check?: () => void;
    close?: () => void;
  };
  handler?: ProfileShareHandler;
  maxRequestBytes?: number;
  trustForwarded?: boolean;
}

const DEFAULT_BIND_HOST = '0.0.0.0';
const DEFAULT_PORT = 8790;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_REQUEST_BYTES = 4 * 1024 * 1024;
const MAINTENANCE_INTERVAL_MS = 60 * 60 * 1000;

class RequestTooLargeError extends Error {}

async function readRequestBody(incoming: IncomingMessage, maxBytes: number) {
  const declared = Number.parseInt(String(incoming.headers['content-length'] || ''), 10);
  if (Number.isFinite(declared) && declared > maxBytes) throw new RequestTooLargeError();
  return new Promise<Buffer<ArrayBuffer>>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = <T>(callback: (value: T) => unknown, value: T) => {
      if (settled) return;
      settled = true;
      callback(value);
    };
    incoming.on('data', (chunk: string | Uint8Array) => {
      if (settled) return;
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += bytes.byteLength;
      if (total > maxBytes) {
        chunks.length = 0;
        incoming.pause();
        finish(reject, new RequestTooLargeError());
        return;
      }
      chunks.push(bytes);
    });
    incoming.once('end', () => finish(resolve, Buffer.concat(chunks, total)));
    incoming.once('aborted', () => finish(reject, new Error('Client disconnected')));
    incoming.once('error', error => finish(reject, error));
  });
}

async function webRequest(incoming: IncomingMessage, outgoing: ServerResponse, maxBytes: number, trustForwarded: boolean) {
  const method = String(incoming.method || 'GET').toUpperCase();
  const controller = new AbortController();
  const abortClient = () => {
    if (!controller.signal.aborted) controller.abort(new Error('Client disconnected'));
  };
  incoming.once('aborted', abortClient);
  outgoing.once('close', () => { if (!outgoing.writableEnded) abortClient(); });
  const init: RequestInit = {
    method,
    headers: nodeRelayHeaders(incoming, trustForwarded),
    signal: controller.signal,
  };
  if (method !== 'GET' && method !== 'HEAD') {
    const body = await readRequestBody(incoming, maxBytes);
    if (body.byteLength) init.body = body;
  }
  return new Request(requestUrl(incoming, trustForwarded), init);
}

async function writeWebResponse(outgoing: ServerResponse, response: Response, headOnly = false) {
  outgoing.statusCode = response.status;
  response.headers.forEach((value, name) => outgoing.setHeader(name, value));
  outgoing.setHeader('X-Content-Type-Options', 'nosniff');
  outgoing.setHeader('Referrer-Policy', 'no-referrer');
  if (!outgoing.hasHeader('content-security-policy')) outgoing.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  const body = response.body ? Buffer.from(await response.arrayBuffer()) : null;
  if (body) outgoing.setHeader('Content-Length', String(body.byteLength));
  outgoing.end(headOnly ? undefined : body);
}

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json',
    },
  });
}

export function createProfileShareServer(options: ServerOptions = {}) {
  const trustForwarded = options.trustForwarded ?? process.env.PROFILE_SHARE_TRUST_PROXY === '1';
  const store = options.store || createSqliteProfileShareStore({
    databasePath: process.env.PROFILE_SHARE_SQLITE_PATH || '',
    rateLimitHmacKey: process.env.PROFILE_SHARE_RATE_LIMIT_KEY || '',
    maxDatabaseBytes: process.env.PROFILE_SHARE_DATABASE_MAX_BYTES,
  });
  const handler = options.handler || handleProfileShareRequest;
  const maxRequestBytes = boundedInteger(
    options.maxRequestBytes,
    DEFAULT_MAX_REQUEST_BYTES,
    64 * 1024,
    DEFAULT_MAX_REQUEST_BYTES,
  );

  const server = createServer(async (incoming, outgoing) => {
    const headOnly = String(incoming.method || '').toUpperCase() === 'HEAD';
    try {
      const url = parseOriginFormRequestTarget(incoming.url);
      if (incoming.method === 'GET' && url.pathname === '/health') {
        store.check?.();
        await writeWebResponse(outgoing, jsonResponse(200, { status: 'ok' }));
        return;
      }
      if (url.pathname !== '/api/share') {
        await writeWebResponse(outgoing, jsonResponse(404, { error: 'Not found' }), headOnly);
        return;
      }
      const request = await webRequest(incoming, outgoing, maxRequestBytes, trustForwarded);
      await writeWebResponse(outgoing, await handler(request, store), headOnly);
    } catch (error) {
      if (!outgoing.headersSent) {
        const tooLarge = error instanceof RequestTooLargeError;
        const invalidTarget = error instanceof InvalidRequestTargetError;
        if (tooLarge) outgoing.setHeader('Connection', 'close');
        await writeWebResponse(outgoing, jsonResponse(
          tooLarge ? 413 : invalidTarget ? 400 : 500,
          {
            error: tooLarge
              ? 'Encrypted profile share is too large.'
              : invalidTarget
                ? 'Invalid request target.'
                : 'Profile sharing is temporarily unavailable.',
          },
        ), headOnly);
      } else if (!outgoing.destroyed) {
        outgoing.destroy();
      }
    }
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = boundedInteger(
    process.env.PROFILE_SHARE_REQUEST_TIMEOUT_MS,
    DEFAULT_REQUEST_TIMEOUT_MS,
    1_000,
    DEFAULT_REQUEST_TIMEOUT_MS,
  );
  server.keepAliveTimeout = 5_000;
  server.maxRequestsPerSocket = 1_000;
  server.on('clientError', (_error, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  });
  return { server, store };
}

export async function startProfileShareServer() {
  const { server, store } = createProfileShareServer();
  const host = process.env.PROFILE_SHARE_BIND || DEFAULT_BIND_HOST;
  const port = boundedInteger(process.env.PROFILE_SHARE_PORT, DEFAULT_PORT, 1, 65_535);
  let maintenanceTimer: ReturnType<typeof setInterval> | undefined;
  try {
    store.check?.();
    await maintainProfileShareStorage(store).catch(() => {});
    maintenanceTimer = setInterval(() => {
      maintainProfileShareStorage(store).catch(() => {});
    }, MAINTENANCE_INTERVAL_MS);
    maintenanceTimer.unref();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => resolve(undefined));
    });
  } catch (error) {
    clearInterval(maintenanceTimer);
    try { store.close?.(); } catch {}
    throw error;
  }
  process.stdout.write(`Encrypted profile-share service listening on ${host}:${port}\n`);
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdout.write(`Encrypted profile-share service stopping after ${signal}\n`);
    clearInterval(maintenanceTimer);
    const shutdownTimer = setTimeout(() => process.exit(1), 10_000);
    shutdownTimer.unref();
    server.close(() => {
      clearTimeout(shutdownTimer);
      try { store.close?.(); } catch {}
      process.exit(0);
    });
    server.closeIdleConnections?.();
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  return { server, store };
}

function realOrResolved(candidate: string) {
  try { return realpathSync(candidate); } catch { return resolvePath(candidate); }
}

if (process.argv[1] && realOrResolved(fileURLToPath(import.meta.url)) === realOrResolved(process.argv[1])) {
  startProfileShareServer().catch(() => {
    process.stderr.write('Encrypted profile-share service failed to start\n');
    process.exit(1);
  });
}
