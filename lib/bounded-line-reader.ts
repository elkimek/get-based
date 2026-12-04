// Bounded UTF-8 newline splitter for CLI stdio streams.

export const DEFAULT_MAX_LINE_BYTES = 4 * 1024 * 1024;
export const DEFAULT_MAX_QUEUED_LINES = 16;

export interface BoundedLineReaderOptions {
  maxLineBytes?: number;
  maxQueuedLines?: number;
  onOverflow?: () => void;
}

export interface BoundedLineHandle {
  close(): void;
}

export interface BoundedLineIterable extends AsyncIterable<string>, BoundedLineHandle {}

function trimCarriageReturn(buffer: Buffer): Buffer {
  return buffer.byteLength > 0 && buffer[buffer.byteLength - 1] === 0x0d
    ? buffer.subarray(0, buffer.byteLength - 1)
    : buffer;
}

export function attachBoundedLineReader(
  stream: NodeJS.ReadableStream,
  onLine: (line: string) => void,
  options: BoundedLineReaderOptions = {},
): BoundedLineHandle {
  const maxLineBytes = options.maxLineBytes && options.maxLineBytes > 0
    ? options.maxLineBytes
    : DEFAULT_MAX_LINE_BYTES;
  const pendingChunks: Buffer[] = [];
  let pendingBytes = 0;
  let discarding = false;
  let closed = false;

  const flushLine = (tail: Buffer) => {
    const raw = pendingChunks.length
      ? Buffer.concat([...pendingChunks, tail], pendingBytes + tail.byteLength)
      : tail;
    pendingChunks.length = 0;
    pendingBytes = 0;
    onLine(trimCarriageReturn(raw).toString('utf8'));
  };

  const onData = (chunk: string | Buffer | Uint8Array) => {
    if (closed) return;
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk);
    let offset = 0;
    while (offset < buffer.byteLength && !closed) {
      const nl = buffer.indexOf(0x0a, offset);
      if (nl === -1) {
        const rest = buffer.subarray(offset);
        if (!discarding && rest.byteLength > 0) {
          if (pendingBytes + rest.byteLength > maxLineBytes) {
            pendingChunks.length = 0;
            pendingBytes = 0;
            discarding = true;
            options.onOverflow?.();
          } else {
            pendingChunks.push(Buffer.from(rest));
            pendingBytes += rest.byteLength;
          }
        }
        break;
      }
      const segment = buffer.subarray(offset, nl);
      offset = nl + 1;
      if (discarding) {
        discarding = false;
        continue;
      }
      if (pendingBytes + segment.byteLength > maxLineBytes) {
        pendingChunks.length = 0;
        pendingBytes = 0;
        options.onOverflow?.();
        continue;
      }
      flushLine(segment);
    }
  };

  const onEnd = () => {
    if (closed) return;
    if (!discarding && pendingBytes > 0) {
      flushLine(Buffer.alloc(0));
    }
    pendingChunks.length = 0;
    pendingBytes = 0;
    discarding = false;
  };

  stream.on('data', onData);
  stream.once('end', onEnd);

  return {
    close() {
      if (closed) return;
      closed = true;
      pendingChunks.length = 0;
      pendingBytes = 0;
      discarding = false;
      stream.off('data', onData);
      stream.off('end', onEnd);
    },
  };
}

export function readBoundedLines(
  stream: NodeJS.ReadableStream,
  options: BoundedLineReaderOptions = {},
): BoundedLineIterable {
  const maxQueuedLines = options.maxQueuedLines && options.maxQueuedLines > 0
    ? options.maxQueuedLines
    : DEFAULT_MAX_QUEUED_LINES;
  const resumeThreshold = Math.max(0, Math.floor(maxQueuedLines / 2));
  const queue: string[] = [];
  let paused = false;
  let ended = false;
  let failure: unknown = null;
  let hasFailure = false;
  let waiter: { resolve: (result: IteratorResult<string>) => void; reject: (error: unknown) => void } | null = null;

  const maybeResume = () => {
    if (paused && !ended && queue.length <= resumeThreshold) {
      paused = false;
      if (typeof stream.resume === 'function') stream.resume();
    }
  };

  const wake = () => {
    if (!waiter) return;
    if (queue.length > 0) {
      const next = waiter;
      waiter = null;
      const value = queue.shift()!;
      maybeResume();
      next.resolve({ value, done: false });
      return;
    }
    if (hasFailure) {
      const next = waiter;
      waiter = null;
      const err = failure;
      failure = null;
      hasFailure = false;
      next.reject(err);
      return;
    }
    if (ended) {
      const next = waiter;
      waiter = null;
      next.resolve({ value: undefined, done: true });
    }
  };

  const reader = attachBoundedLineReader(stream, line => {
    if (waiter && queue.length === 0) {
      const next = waiter;
      waiter = null;
      next.resolve({ value: line, done: false });
      return;
    }
    queue.push(line);
    if (!paused && queue.length >= maxQueuedLines && typeof stream.pause === 'function') {
      paused = true;
      stream.pause();
    }
    wake();
  }, options);

  const onDone = () => {
    ended = true;
    paused = false;
    wake();
  };
  const onError = (error: unknown) => {
    if (!ended && !hasFailure) {
      failure = error;
      hasFailure = true;
    }
    ended = true;
    paused = false;
    wake();
  };

  stream.once('end', onDone);
  stream.once('close', onDone);
  stream.once('error', onError);

  const close = () => {
    reader.close();
    stream.off('end', onDone);
    stream.off('close', onDone);
    stream.off('error', onError);
    queue.length = 0;
    paused = false;
    ended = true;
    wake();
  };

  return {
    close,
    [Symbol.asyncIterator](): AsyncIterator<string> {
      return {
        next(): Promise<IteratorResult<string>> {
          if (queue.length > 0) {
            const value = queue.shift()!;
            maybeResume();
            return Promise.resolve({ value, done: false });
          }
          if (hasFailure) {
            const err = failure;
            failure = null;
            hasFailure = false;
            return Promise.reject(err);
          }
          if (ended) return Promise.resolve({ value: undefined, done: true });
          maybeResume();
          return new Promise<IteratorResult<string>>((resolve, reject) => {
            waiter = { resolve, reject };
          });
        },
        return(): Promise<IteratorResult<string>> {
          close();
          return Promise.resolve({ value: undefined, done: true });
        },
      };
    },
  };
}
