// Minimal runtime-neutral Vercel Blob REST client used by hosted functions.
// Keeping this boundary on platform fetch avoids loading the Node-oriented
// @vercel/blob SDK before lightweight preflight and health responses.

// Minimal runtime-neutral Vercel Blob REST client used by hosted functions.
// Keeping this boundary on platform fetch avoids loading the Node-oriented
// @vercel/blob SDK before lightweight preflight and health responses.
export interface BlobRestOptions extends Record<string, unknown> {
  token: unknown;
  storeId?: string;
  access?: string;
  abortSignal?: AbortSignal | undefined;
  addRandomSuffix?: boolean;
  allowOverwrite?: boolean;
  contentType?: string;
  cacheControlMaxAge?: number;
  prefix?: string | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}
interface BlobListItem extends Record<string, unknown> {
  pathname: string;
  uploadedAt?: unknown;
}
interface BlobListBody {
  blobs?: BlobListItem[];
  cursor?: string | undefined;
  hasMore?: unknown;
}
type BlobFetchInit = Omit<RequestInit, 'signal' | 'headers'> & {
  signal?: AbortSignal | undefined;
  headers?: Record<string, string>;
};
type BlobFetch = (url: string, init: BlobFetchInit) => Promise<Response>;

const VERCEL_BLOB_API_URL = 'https://vercel.com/api/blob';
const VERCEL_BLOB_API_VERSION = '12';
const VALID_BLOB_STORE_ID = /^[A-Za-z0-9-]+$/;
const VALID_BLOB_ACCESS = new Set(['private', 'public']);

export class BlobNotFoundError extends Error {}
export class BlobPreconditionFailedError extends Error {}

export function parseBlobStoreId(token: unknown) {
  const candidate = String(token || '').split('_')[3] || '';
  return VALID_BLOB_STORE_ID.test(candidate) ? candidate : '';
}

export function blobStoreOptions(token: unknown, extra: Record<string, unknown> = {}): BlobRestOptions | null {
  const storeId = parseBlobStoreId(token);
  if (!token || !storeId) return null;
  return { token, storeId, ...extra };
}

function validatedStoreId(options: BlobRestOptions) {
  const raw = options.storeId != null ? String(options.storeId) : parseBlobStoreId(options.token);
  if (!raw || !VALID_BLOB_STORE_ID.test(raw)) throw new Error('Vercel Blob store id is missing or invalid.');
  return raw;
}

function encodeBlobPathname(pathname: string) {
  const trimmed = String(pathname || '').replace(/^\/+/, '');
  if (!trimmed || /[\r\n\0?#\\]/.test(trimmed)) throw new Error('Vercel Blob pathname is invalid.');
  const segments = trimmed.split('/');
  if (segments.some(segment => !segment || segment === '.' || segment === '..')) {
    throw new Error('Vercel Blob pathname is invalid.');
  }
  return segments.map(segment => encodeURIComponent(segment)).join('/');
}

function blobUrl(pathname: string, options: BlobRestOptions, access = 'private') {
  const storeId = validatedStoreId(options);
  if (!VALID_BLOB_ACCESS.has(access)) throw new Error('Vercel Blob access mode is invalid.');
  return `https://${storeId}.${access}.blob.vercel-storage.com/${encodeBlobPathname(pathname)}`;
}

async function parseBlobError(response: Response) {
  let code = '';
  let message = '';
  try {
    const body = await response.json();
    code = body?.error?.code || '';
    message = body?.error?.message || '';
  } catch {}
  if (response.status === 404 || code === 'not_found') {
    return new BlobNotFoundError(message || 'Blob not found.');
  }
  if (response.status === 412 || code === 'precondition_failed') {
    return new BlobPreconditionFailedError(message || 'Blob precondition failed.');
  }
  return new Error(message || `Vercel Blob request failed (${response.status}).`);
}

async function blobApi<T = unknown>(path: string, init: BlobFetchInit, options: BlobRestOptions): Promise<T | null> {
  const storeId = validatedStoreId(options);
  const response = await (fetch as BlobFetch)(`${VERCEL_BLOB_API_URL}${path}`, {
    ...init,
    redirect: 'error',
    signal: options.abortSignal,
    headers: {
      'x-api-version': VERCEL_BLOB_API_VERSION,
      'x-vercel-blob-store-id': storeId,
      'authorization': `Bearer ${options.token}`,
      ...(init.headers || {}),
    },
  });
  if (!response.ok) throw await parseBlobError(response);
  return response.status === 204 ? null : response.json();
}

export async function getBlob(pathname: string, options: BlobRestOptions) {
  const storeId = validatedStoreId(options);
  const url = new URL(blobUrl(pathname, { ...options, storeId }, options.access || 'private'));
  url.searchParams.set('cache', '0');
  const response = await (fetch as BlobFetch)(url.toString(), {
    method: 'GET',
    redirect: 'error',
    signal: options.abortSignal,
    headers: { 'authorization': `Bearer ${options.token}` },
  });
  if (response.status === 404) {
    await response.body?.cancel?.().catch(() => {});
    return null;
  }
  if (!response.ok) throw await parseBlobError(response);
  return { stream: response.body };
}

export async function putBlob(pathname: string, body: string, options: BlobRestOptions) {
  const params = new URLSearchParams({ pathname });
  return blobApi(`/?${params.toString()}`, {
    method: 'PUT',
    headers: {
      'x-vercel-blob-access': options.access || 'private',
      'x-add-random-suffix': options.addRandomSuffix ? '1' : '0',
      'x-allow-overwrite': options.allowOverwrite ? '1' : '0',
      ...(options.contentType ? { 'x-content-type': options.contentType } : {}),
      ...(options.cacheControlMaxAge != null
        ? { 'x-cache-control-max-age': String(options.cacheControlMaxAge) }
        : {}),
    },
    body,
  }, options);
}

export async function listBlobs(options: BlobRestOptions) {
  const params = new URLSearchParams();
  if (options.limit) params.set('limit', String(options.limit));
  if (options.prefix) params.set('prefix', options.prefix);
  if (options.cursor) params.set('cursor', options.cursor);
  const body = await blobApi<BlobListBody>(`?${params.toString()}`, { method: 'GET' }, options);
  return {
    blobs: (body?.blobs || []).map(blob => ({
      ...blob,
      uploadedAt: new Date(blob.uploadedAt as string),
    })),
    cursor: body?.cursor,
    hasMore: !!body?.hasMore,
  };
}

export async function deleteBlobs(pathOrPaths: string | string[], options: BlobRestOptions) {
  const urls = Array.isArray(pathOrPaths) ? pathOrPaths : [pathOrPaths];
  await blobApi('/delete', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ urls }),
  }, options);
}

export function isBlobPreconditionFailure(error: unknown) {
  return error instanceof BlobPreconditionFailedError
    || /precondition|already exists|overwrite/i.test(String((error as { message?: unknown } | null)?.message || ''));
}
