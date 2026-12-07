import type { EvoluIdentity, EvoluIdentityStorage } from './sync-evolu8-identity-vault.js';
import type { createSyncSchema as buildSyncSchema, SyncQueryClient } from './sync-schema.js';
import type { SyncRuntimeClient } from './sync-runtime.js';
import type { DevicePersistenceStatus, OwnerReplicationStatus } from './sync-state.js';

interface LegacyIdentityClient {
  restoreAppOwner(mnemonic: string, options?: { reload?: boolean }): unknown;
  resetAppOwner(options?: { reload?: boolean }): unknown;
}
interface BridgeOwner { id?: string; mnemonic?: string }
interface LegacyEvoluClient extends SyncRuntimeClient, SyncQueryClient<unknown> {
  appOwner: Promise<BridgeOwner>;
  __evoluClientVersion?: number;
}
interface IdentityVault {
  invalidate(): Promise<void> | void;
  write(identity: EvoluIdentity): Promise<void>;
}
interface SyncClientOptions {
  createSyncSchema: typeof buildSyncSchema;
  relay: string;
  reloadUrl: string;
  enableLogging: boolean;
}
type SyncSchema = ReturnType<typeof buildSyncSchema>;
interface DisposableResource { [Symbol.asyncDispose]?: () => unknown; [Symbol.dispose]?: () => unknown }
interface EvoluDataClient extends DisposableResource, Pick<SyncRuntimeClient, 'insert' | 'update' | 'loadQuery' | 'getQueryRows' | 'subscribeQuery'> {
  name: string;
  appOwner: BridgeOwner;
  upsert(table: 'profileData' | 'itemRow', args: unknown): unknown;
  loadQueries(queries: readonly unknown[]): unknown;
  exportDatabase(): Promise<unknown>;
  devicePersistence: Promise<DevicePersistenceStatus>;
}
type EvoluError = { type?: string } | null | undefined;
interface EvoluDeps extends DisposableResource {
  evoluError: { get(): EvoluError; subscribe(listener: () => void): () => void };
  syncState: {get(): unknown; subscribe(listener: () => void): () => void};
}
interface EvoluRun extends DisposableResource { ok(task: unknown): Promise<EvoluDataClient> }
interface ModernEvoluModule {
  id(name: string): unknown;
  nullOr(definition: unknown): unknown;
  EvoluString: unknown;
  Mnemonic: { orThrow(value: string): string };
  AppName: { orThrow(value: string): string };
  mnemonicToOwnerSecret(mnemonic: string): unknown;
  createAppOwner(secret: unknown): { id: string; mnemonic?: string };
  installPolyfills?(): void;
  createQueryBuilder(schema: SyncSchema): SyncQueryClient<unknown>['createQuery'];
  createEvoluDeps(options: { onSharedWorkerUnsupported?: (() => void) | undefined; reloadApp: () => void }): EvoluDeps;
  createRun(deps: EvoluDeps): EvoluRun;
  createEvolu(schema: SyncSchema, options: { appName: string; appOwner: BridgeOwner; transports: { type: 'WebSocket'; url: string }[] }): unknown;
  syncStateToOwnerSyncStatus(state: unknown, name: string, ownerId: string): OwnerReplicationStatus;
}
interface LegacyEvoluModule {
  id(name: string): unknown;
  nullOr(definition: unknown): unknown;
  NonEmptyString: unknown;
  evoluWebDeps: unknown;
  SimpleName: { orThrow(value: string): string };
  createEvolu(deps: unknown): (schema: SyncSchema, options: { name: string; reloadUrl: string; enableLogging: boolean; externalAppOwner?: BridgeOwner; transports: { type: 'WebSocket'; url: string }[] }) => LegacyEvoluClient;
}
interface OpfsDirectory {
  entries(): AsyncIterable<[string, { kind: string }]>;
  removeEntry(name: string, options: { recursive: boolean }): Promise<void>;
}
interface CleanupOptions {
  activeDatabaseName: string;
  storageManager?: { getDirectory?: () => Promise<OpfsDirectory> } | null;
  lockManager?: { request?: (name: string, options: { ifAvailable: boolean; mode: 'exclusive' }, callback: (lock: Lock | null) => Promise<boolean>) => Promise<boolean> } | null;
}
interface CandidateOptions {
  legacyEvolu?: Pick<LegacyEvoluClient, 'appOwner' | 'restoreAppOwner' | 'resetAppOwner'> | null;
  getLegacyEvolu?: () => Promise<Pick<LegacyEvoluClient, 'appOwner' | 'restoreAppOwner' | 'resetAppOwner'>>;
  initialIdentity?: EvoluIdentity | null;
  identityVault?: IdentityVault;
  modern: ModernEvoluModule;
  schema: SyncSchema;
  relay: string;
  storage?: EvoluIdentityStorage | null;
  onSharedWorkerUnsupported?: () => void;
}
interface QuerySubscription { query: unknown; listener: () => void; unsubscribe: (() => void) | null }
interface ErrorSubscription { listener: (error: EvoluError) => void; unsubscribe: (() => void) | null }
interface ReplicationSubscription {listener: (status: OwnerReplicationStatus) => void; unsubscribe: (() => void) | null}

// Evolu 8 compatibility adapter with an explicit Evolu 7 rollback.
//
// Evolu 8 intentionally cannot open Evolu 7's local SQLite format and its
// released web API does not yet implement deleteDatabase/resetAppOwner. A
// durable browser vault avoids opening the v7 worker after the first identity
// handoff; destructive identity changes load v7 lazily to preserve rollback.

import { setSyncAppOwnerError } from './sync-runtime.js';
import { createEvolu8IdentityVault } from './sync-evolu8-identity-vault.js';
import { showNotification } from './utils.js';
import { getSyncStatus, getSyncStatusNotice, updateSyncStatus } from './sync-state.js';

export const EVOLU8_CLIENT_QUERY_PARAM = 'evolu-client';
export const EVOLU8_GENERATION_KEY = 'labcharts-sync-evolu8-generation';
const EVOLU_BUNDLE_URL = new URL('../vendor/evolu/evolu-bundle.js', import.meta.url).href;
const EVOLU8_VENDOR_DIRECTORY = '../vendor/evolu8/v8.24.1-web3.6.5/';
const EVOLU8_BUNDLE_URL = new URL(`${EVOLU8_VENDOR_DIRECTORY}evolu-bundle.js`, import.meta.url).href;

const OWNER_INIT_LOCK = 'getbased-sync-owner-initialization';

// The v7 OPFS SAH pool defaults to `.` + the configured VFS name. Only
// a confirmed absence permits a fresh owner. Unavailable storage takes the
// ordinary offline legacy migration path, which never replaces an unknown owner.
async function readOwnerStoreState(): Promise<'legacy' | 'modern' | 'empty' | 'unknown'> {
  try {
    const root = await navigator.storage.getDirectory() as unknown as OpfsDirectory;
    let modern = false;
    for await (const [name, handle] of root.entries()) {
      if (handle.kind !== 'directory') continue;
      if (name === '.getbased4') return 'legacy';
      if (isEvolu8DatabaseDirectory(name)) modern = true;
    }
    return modern ? 'modern' : 'empty';
  } catch { return 'unknown'; }
}

export function shouldUseEvolu8Client(locationLike: { href?: string; search?: string } | null | undefined = globalThis.location) {
  try {
    const search = typeof locationLike?.search === 'string'
      ? locationLike.search
      : new URL(String(locationLike?.href || ''), 'https://getbased.invalid/').search;
    return new URLSearchParams(search).get(EVOLU8_CLIENT_QUERY_PARAM) !== 'v7';
  } catch {
    return true;
  }
}

export function readEvolu8Generation(storage: EvoluIdentityStorage | null | undefined = globalThis.localStorage) {
  try {
    const parsed = Number.parseInt(String(storage?.getItem?.(EVOLU8_GENERATION_KEY) || ''), 10);
    return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : 1;
  } catch {
    return 1;
  }
}

function isEvolu8DatabaseDirectory(directoryName: string) {
  // Current Evolu derives a tenant suffix from the owner ID. Accept the
  // unsuffixed appName as well so cleanup remains correct if the web driver
  // uses the configured name directly (or an earlier candidate already did).
  return /^\.getbased8g[1-9]\d*(?:-[A-Za-z0-9_-]+)?$/.test(directoryName);
}

/**
 * Reclaim candidate databases from superseded generations without depending
 * on Evolu 8's currently-unimplemented public deleteDatabase method.
 *
 * Evolu's web driver stores an encrypted database for instance `name` in the
 * OPFS directory `.${name}` and holds `evolu-leaderlock-${name}` for as long
 * as its worker has the database open. Taking that same lock with
 * `ifAvailable` makes deletion safe across tabs and crashed/lingering workers:
 * active databases are skipped and retried on a later startup.
 *
 */
export async function cleanupSupersededEvolu8Databases({
  activeDatabaseName,
  storageManager = globalThis.navigator?.storage,
  lockManager = globalThis.navigator?.locks,
}: CleanupOptions) {
  const activeDirectoryName = `.${String(activeDatabaseName || '')}`;
  if (!isEvolu8DatabaseDirectory(activeDirectoryName)
      || typeof storageManager?.getDirectory !== 'function'
      || typeof lockManager?.request !== 'function') {
    return { deleted: [], skipped: [] };
  }

  const root = await storageManager.getDirectory();
  if (!root || typeof root.entries !== 'function' || typeof root.removeEntry !== 'function') {
    return { deleted: [], skipped: [] };
  }

  const deleted: string[] = [];
  const skipped: string[] = [];
  for await (const [directoryName, handle] of root.entries()) {
    if (handle?.kind !== 'directory'
        || directoryName === activeDirectoryName
        || !isEvolu8DatabaseDirectory(directoryName)) continue;

    const databaseName = directoryName.slice(1);
    let didDelete = false;
    try {
      didDelete = await lockManager.request(
        `evolu-leaderlock-${databaseName}`,
        { ifAvailable: true, mode: 'exclusive' },
        async lock => {
          if (!lock) return false;
          await root.removeEntry(directoryName, { recursive: true });
          return true;
        },
      );
    } catch (error) {
      console.warn('[sync] Could not reclaim superseded Evolu 8 database:', error);
    }
    (didDelete ? deleted : skipped).push(databaseName);
  }

  return { deleted, skipped };
}

/**
 * Load Evolu 8 by default while keeping `?evolu-client=v7` as a deliberate
 * operational rollback. Both implementations remain lazy so only the selected
 * startup path executes or connects to the relay.
 */
export async function createSyncEvoluClient({
  createSyncSchema,
  relay,
  reloadUrl,
  enableLogging,
}: SyncClientOptions) {
  const identityVault = createEvolu8IdentityVault();
  if (shouldUseEvolu8Client()) {
    const evolu = await createEvolu8SyncClient({
      relay,
      reloadUrl,
      enableLogging,
      createSyncSchema,
      identityVault,
    });
    return evolu;
  }
  const openRollback = async () => {
    let externalAppOwner: BridgeOwner | undefined;
    const stores = await readOwnerStoreState();
    if (stores === 'empty' || stores === 'modern') {
      const identity = await identityVault.read();
      if (!identity && stores === 'modern') throw new Error('Restore the Sync recovery phrase to reopen the existing database.');
      if (identity) {
        const modern = await import(EVOLU8_BUNDLE_URL) as ModernEvoluModule;
        externalAppOwner = createModernOwner(modern, identity.mnemonic);
        if (externalAppOwner.id !== identity.ownerId) throw new Error('The stored Sync identity could not be verified.');
      }
    }
    const legacyEvolu = await createLegacyEvoluClient({
      createSyncSchema, reloadUrl, enableLogging, transports: [{ type: 'WebSocket', url: relay }],
      ...(externalAppOwner ? { externalAppOwner } : {}),
    });
    // A newly initialized v7 owner must exist on disk before a competing v8
    // tab decides whether its store is empty. Existing stores use normal startup.
    if (stores === 'empty' && !externalAppOwner) await waitForLegacyOwner(legacyEvolu);
    return guardLegacyIdentityChanges(legacyEvolu, identityVault);
  };
  return navigator.locks ? navigator.locks.request(OWNER_INIT_LOCK, openRollback) : openRollback();
}

async function waitForLegacyOwner(legacy: Pick<LegacyEvoluClient, 'appOwner'>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([legacy.appOwner, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Evolu 7 identity bridge timed out')), 30_000);
    })]);
  } finally { clearTimeout(timer); }
}

async function createLegacyEvoluClient({
  createSyncSchema,
  reloadUrl,
  enableLogging,
  transports, externalAppOwner,
}: Omit<SyncClientOptions, 'relay'> & { transports: { type: 'WebSocket'; url: string }[]; externalAppOwner?: BridgeOwner }) {
  const legacy = await import(EVOLU_BUNDLE_URL) as LegacyEvoluModule;
  const schema = createSyncSchema({
    id: legacy.id,
    nullOr: legacy.nullOr,
    NonEmptyString: legacy.NonEmptyString,
  });
  return legacy.createEvolu(legacy.evoluWebDeps)(schema, {
    name: legacy.SimpleName.orThrow('getbased4'),
    reloadUrl,
    enableLogging,
    transports,
    ...(externalAppOwner ? { externalAppOwner } : {}),
  });
}

/**
 * Invalidate the v8 identity commit before v7 changes its owner. Run the IDB
 * deletion alongside the v7 mutation; token removal itself is synchronous.
 */
export function guardLegacyIdentityChanges<Client extends LegacyIdentityClient>(legacyEvolu: Client, identityVault: Pick<IdentityVault, 'invalidate'>) {
  const restoreAppOwner = (...args: Parameters<LegacyIdentityClient['restoreAppOwner']>) => {
    const invalidation = identityVault.invalidate();
    return Promise.all([
      Promise.resolve(invalidation),
      Promise.resolve(legacyEvolu.restoreAppOwner(...args)),
    ]).then(([, result]) => result);
  };
  const resetAppOwner = (...args: Parameters<LegacyIdentityClient['resetAppOwner']>) => {
    const invalidation = identityVault.invalidate();
    return Promise.all([
      Promise.resolve(invalidation),
      Promise.resolve(legacyEvolu.resetAppOwner(...args)),
    ]).then(([, result]) => result);
  };
  return new Proxy(legacyEvolu, {
    get(target, property, receiver) {
      if (property === 'restoreAppOwner') return restoreAppOwner;
      if (property === 'resetAppOwner') return resetAppOwner;
      return Reflect.get(target, property, receiver);
    },
  });
}

/**
 * Keep all candidate-only initialization out of the default startup bundle.
 */
export async function createEvolu8SyncClient({
  relay,
  reloadUrl,
  enableLogging,
  createSyncSchema,
  identityVault = createEvolu8IdentityVault(),
}: SyncClientOptions & { identityVault?: IdentityVault & { read(): Promise<EvoluIdentity | null> } }) {
  const modern = await import(EVOLU8_BUNDLE_URL) as ModernEvoluModule;
  const modernSchema = createSyncSchema({
    id: modern.id,
    nullOr: modern.nullOr,
    // v8 removed the old NonEmptyString convenience type. The base String
    // type preserves the v7 wire schema without rejecting legacy values.
    NonEmptyString: modern.EvoluString,
  });
  let initialIdentity = await identityVault.read();
  if (initialIdentity) {
    try {
      const owner = createModernOwner(modern, initialIdentity.mnemonic);
      if (owner.id !== initialIdentity.ownerId) throw new Error('owner mismatch');
    } catch {
      await identityVault.invalidate();
      initialIdentity = null;
    }
  }
  if (!initialIdentity && navigator.locks) {
    initialIdentity = await navigator.locks.request(OWNER_INIT_LOCK, async () => {
      const committed = await identityVault.read();
      if (committed) {
        if (createModernOwner(modern, committed.mnemonic).id !== committed.ownerId) throw new Error('The stored Sync identity could not be verified.');
        return committed;
      }
      const stores = await readOwnerStoreState();
      if (stores === 'modern') throw new Error('Restore the Sync recovery phrase to reopen the existing database.');
      if (stores !== 'empty') return null;
      // A clean installation needs only the maintained SQLite runtime. Persist
      // the owner before starting its database so a retry always opens the same one.
      const owner = modern.createAppOwner(crypto.getRandomValues(new Uint8Array(32)));
      if (!owner.mnemonic) throw new Error('Could not create a recoverable Sync identity.');
      const next = { ownerId: owner.id, mnemonic: owner.mnemonic };
      await identityVault.write(next);
      if ((await identityVault.read())?.ownerId !== next.ownerId) throw new Error('Could not persist the new Sync identity.');
      return next;
    });
  }
  let legacyEvoluPromise: Promise<LegacyEvoluClient> | null = null;
  const getLegacyEvolu = () => {
    legacyEvoluPromise ??= createLegacyEvoluClient({
      createSyncSchema,
      reloadUrl,
      enableLogging,
      transports: [],
    });
    return legacyEvoluPromise;
  };
  return createEvolu8Candidate({
    getLegacyEvolu,
    initialIdentity,
    identityVault,
    modern,
    schema: modernSchema,
    relay,
    onSharedWorkerUnsupported: () => {
      setSyncAppOwnerError('Evolu 8 requires this app to stay open in only one tab in this browser');
    },
  });
}

function advanceEvolu8Generation(storage: EvoluIdentityStorage | null | undefined) {
  const current = readEvolu8Generation(storage);
  const next = current >= Number.MAX_SAFE_INTEGER ? 1 : current + 1;
  const serializedNext = String(next);
  try {
    if (typeof storage?.setItem !== 'function' || typeof storage?.getItem !== 'function') {
      throw new Error('browser storage is unavailable');
    }
    storage.setItem(EVOLU8_GENERATION_KEY, serializedNext);
    if (storage.getItem(EVOLU8_GENERATION_KEY) !== serializedNext) {
      throw new Error('browser storage did not retain the new generation');
    }
  } catch (error) {
    throw new Error('Evolu 8 could not safely persist a new database generation', { cause: error });
  }
  return next;
}

function createModernOwner(modern: ModernEvoluModule, mnemonic: string) {
  const validatedMnemonic = modern.Mnemonic.orThrow(mnemonic);
  return modern.createAppOwner(modern.mnemonicToOwnerSecret(validatedMnemonic));
}

async function disposeResource(resource: DisposableResource | null | undefined) {
  if (!resource) return;
  const SymbolWithDispose = (Symbol);
  const asyncDispose: typeof Symbol.asyncDispose = SymbolWithDispose.asyncDispose;
  const dispose: typeof Symbol.dispose = SymbolWithDispose.dispose;
  if (asyncDispose && typeof resource[asyncDispose] === 'function') {
    await resource[asyncDispose]!();
  } else if (dispose && typeof resource[dispose] === 'function') {
    resource[dispose]!();
  }
}

export async function createEvolu8Candidate({
  legacyEvolu,
  getLegacyEvolu,
  initialIdentity = null,
  identityVault = {
    invalidate: () => Promise.resolve(),
    write: async () => {},
  },
  modern,
  schema,
  relay,
  storage = globalThis.localStorage,
  onSharedWorkerUnsupported,
}: CandidateOptions) {
  modern.installPolyfills?.();
  const asyncDisposeSymbol = (Symbol as SymbolConstructor & { asyncDispose: symbol; dispose: symbol }).asyncDispose;
  let resolvedLegacyEvolu: CandidateOptions['legacyEvolu'] = legacyEvolu || null;
  const resolveLegacyEvolu = async () => {
    resolvedLegacyEvolu ??= await getLegacyEvolu?.();
    if (!resolvedLegacyEvolu?.appOwner) throw new Error('Evolu 7 identity bridge is unavailable');
    return resolvedLegacyEvolu;
  };

  if (!initialIdentity) {
    const legacy = await resolveLegacyEvolu();
    const legacyOwner = await waitForLegacyOwner(legacy);
    if (!legacyOwner?.mnemonic) throw new Error('Evolu 7 identity has no recovery mnemonic');
    const modernOwner = createModernOwner(modern, legacyOwner.mnemonic);
    if (legacyOwner.id && modernOwner.id !== legacyOwner.id) {
      throw new Error('Evolu 8 derived a different owner ID from the Evolu 7 mnemonic');
    }
    initialIdentity = { ownerId: modernOwner.id, mnemonic: legacyOwner.mnemonic };
    try {
      await identityVault.invalidate();
      await identityVault.write(initialIdentity);
    } catch (error) {
      console.warn('[sync] Evolu 8 identity handoff could not be persisted:', error);
    }
  }

  const initialGeneration = readEvolu8Generation(storage);
  let current: { evolu: EvoluDataClient; deps: EvoluDeps; run: EvoluRun } | null = null;
  let disposed = false;
  let resetEpoch = 0;
  let preparedGeneration: number | null = null;
  let lifecycleQueue: Promise<void> = Promise.resolve();
  const serializeLifecycle = <T>(work: () => Promise<T>): Promise<T> => {
    const next = lifecycleQueue.then(work, work);
    lifecycleQueue = next.then(() => undefined, () => undefined);
    return next;
  };
  const querySubscriptions = new Set<QuerySubscription>();
  const errorSubscriptions = new Set<ErrorSubscription>();
  const replicationSubscriptions = new Set<ReplicationSubscription>();
  const persistenceSubscriptions = new Set<(value: DevicePersistenceStatus) => void>();
  const ownerReplicationStatus = (): OwnerReplicationStatus => current?.evolu.appOwner.id
    ? modern.syncStateToOwnerSyncStatus(current.deps.syncState.get(), current.evolu.name, current.evolu.appOwner.id)
    : {type: 'NoRelays'};
  const notifyPersistence = (listener: (value: DevicePersistenceStatus) => void) => {
    const runtime = current;
    listener('Unknown');
    void runtime?.evolu.devicePersistence.then(value => {
      if (!disposed && runtime === current && persistenceSubscriptions.has(listener)) listener(value);
    }).catch(() => { /* Unavailable persistence evidence remains Unknown. */ });
  };

  const prepareHistoryReset = () => {
    if (preparedGeneration !== null) return preparedGeneration;
    preparedGeneration = advanceEvolu8Generation(storage);
    return preparedGeneration;
  };

  const prepareHistoryResetForDisable = () => {
    try {
      prepareHistoryReset();
      return true;
    } catch {
      showNotification('Free browser storage before disabling Sync, then try again.', 'error');
      return false;
    }
  };

  const consumeHistoryResetGeneration = () => {
    const nextGeneration = preparedGeneration ?? advanceEvolu8Generation(storage);
    preparedGeneration = null;
    return nextGeneration;
  };

  const startRuntime = async (identity: EvoluIdentity, nextGeneration: number) => {
    const appOwner = createModernOwner(modern, identity.mnemonic);
    if (appOwner.id !== identity.ownerId) throw new Error('Evolu 8 identity vault owner mismatch');
    const deps = modern.createEvoluDeps({
      onSharedWorkerUnsupported,
      // Evolu's default reload can discard active form drafts. Surface a durable
      // blocked state instead; the user finishes edits and chooses Reload.
      reloadApp: () => {
        updateSyncStatus({databaseError: 'ReloadRequired'});
        setSyncAppOwnerError('Finish your edits, close the other app tabs, then reload to continue Sync.');
      },
    });
    const run = modern.createRun(deps);
    // Startup can wait for a held database before the facade exists. Report
    // that blocked state now, rather than hiding it behind owner readiness.
    let startupError: string | null = null;
    const unsubscribeStartupError = deps.evoluError.subscribe(() => {
      const type = deps.evoluError.get()?.type;
      if (type && ['DatabaseHeldError', 'OtherBuildRunningError', 'UnsupportedDbVersionError', 'UnknownError'].includes(type)) {
        startupError = type;
        updateSyncStatus({databaseError: type});
        setSyncAppOwnerError(getSyncStatusNotice(getSyncStatus()));
      } else if (!type && startupError) {
        startupError = null;
        updateSyncStatus({databaseError: null});
        setSyncAppOwnerError(null);
      }
    });
    try {
      const evolu = await run.ok(modern.createEvolu(schema, {
        appName: modern.AppName.orThrow(`getbased8g${nextGeneration}`),
        appOwner,
        transports: [{ type: 'WebSocket', url: relay }],
      }));
      return { evolu, deps, run };
    } catch (error) {
      await disposeResource(run).catch(() => {});
      await disposeResource(deps).catch(() => {});
      throw error;
    } finally {
      unsubscribeStartupError();
    }
  };

  const unbindSubscriptions = () => {
    for (const subscription of [...querySubscriptions, ...errorSubscriptions, ...replicationSubscriptions]) {
      try { subscription.unsubscribe?.(); } catch {}
      subscription.unsubscribe = null;
    }
  };

  const bindSubscriptions = async () => {
    const runtime = current;
    if (!runtime || disposed) return;
    // Errors and persistence must remain visible while a replacement database
    // waits for its first query, including a held/refused database on restore.
    for (const subscription of errorSubscriptions) {
      const notify = () => { if (current === runtime && !disposed) subscription.listener(runtime.deps.evoluError.get()); };
      subscription.unsubscribe = runtime.deps.evoluError.subscribe(notify);
      notify();
    }
    for (const subscription of replicationSubscriptions) {
      subscription.unsubscribe = runtime.deps.syncState.subscribe(() => {
        if (current === runtime && !disposed) subscription.listener(ownerReplicationStatus());
      });
      subscription.listener(ownerReplicationStatus());
    }
    for (const listener of persistenceSubscriptions) notifyPersistence(listener);
    await Promise.all([...querySubscriptions].map(subscription =>
      runtime.evolu.loadQuery(subscription.query).catch(() => [])));
    if (current !== runtime || disposed) return;
    for (const subscription of querySubscriptions) {
      subscription.unsubscribe = runtime.evolu.subscribeQuery(subscription.query)(subscription.listener);
    }
  };

  const replaceRuntime = async (identity: EvoluIdentity, nextGeneration: number, expectedResetEpoch = resetEpoch) => {
    if (disposed || resetEpoch !== expectedResetEpoch) return;
    const previous = current;
    unbindSubscriptions();
    current = null;
    if (previous) {
      await disposeResource(previous.evolu).catch(() => {});
      await disposeResource(previous.run).catch(() => {});
      await disposeResource(previous.deps).catch(() => {});
    }
    if (disposed || resetEpoch !== expectedResetEpoch) return;
    const started = await startRuntime(identity, nextGeneration);
    if (disposed || resetEpoch !== expectedResetEpoch) {
      await disposeResource(started.evolu).catch(() => {});
      await disposeResource(started.run).catch(() => {});
      await disposeResource(started.deps).catch(() => {});
      return;
    }
    current = started;
    await bindSubscriptions();
    if (current !== started || disposed || resetEpoch !== expectedResetEpoch) return;
    // Cleanup is best-effort and never delays owner/query readiness. A stale
    // database that is still open in another tab is protected by Evolu's lock
    // and will be retried on a later startup.
    void cleanupSupersededEvolu8Databases({
      activeDatabaseName: started.evolu.name,
    }).then(({ deleted }) => {
      if (deleted.length > 0) {
        console.info(`[sync] Reclaimed ${deleted.length} superseded Evolu 8 database(s)`);
      }
    }).catch(error => {
      console.warn('[sync] Evolu 8 database cleanup failed:', error);
    });
  };

  await replaceRuntime(initialIdentity, initialGeneration);
  const createQuery = modern.createQueryBuilder(schema);

  const facade = {
    __evoluClientVersion: 8,
    // Relay compaction and disable call this before their irreversible step.
    // restore/reset then consume the reservation without another storage write.
    prepareHistoryReset,
    prepareHistoryResetForDisable,
    get name() { return current?.evolu?.name; },
    get appOwner() { return Promise.resolve(current?.evolu?.appOwner); },
    get devicePersistence() { return current?.evolu.devicePersistence ?? Promise.resolve<DevicePersistenceStatus>('Unknown'); },
    subscribeDevicePersistence: (listener: (value: DevicePersistenceStatus) => void) => {
      persistenceSubscriptions.add(listener);
      notifyPersistence(listener);
      return () => {persistenceSubscriptions.delete(listener);};
    },
    subscribeOwnerSyncStatus: (listener: (status: OwnerReplicationStatus) => void) => {
      const runtime = current;
      const subscription: ReplicationSubscription = {
        listener,
        unsubscribe: runtime ? runtime.deps.syncState.subscribe(() => {
          if (current === runtime && !disposed) listener(ownerReplicationStatus());
        }) : null,
      };
      replicationSubscriptions.add(subscription);
      listener(ownerReplicationStatus());
      return () => {
        if (!replicationSubscriptions.delete(subscription)) return;
        subscription.unsubscribe?.(); subscription.unsubscribe = null;
      };
    },
    createQuery,
    insert: (...args: Parameters<EvoluDataClient['insert']>) => current!.evolu.insert(...args),
    update: (...args: Parameters<EvoluDataClient['update']>) => current!.evolu.update(...args),
    upsert: (...args: Parameters<EvoluDataClient['upsert']>) => current!.evolu.upsert(...args),
    loadQuery: (...args: Parameters<EvoluDataClient['loadQuery']>) => current!.evolu.loadQuery(...args),
    loadQueries: (...args: Parameters<EvoluDataClient['loadQueries']>) => current!.evolu.loadQueries(...args),
    getQueryRows: (...args: Parameters<EvoluDataClient['getQueryRows']>) => current?.evolu.getQueryRows(...args) ?? [],
    exportDatabase: (...args: Parameters<EvoluDataClient['exportDatabase']>) => current!.evolu.exportDatabase(...args),
    subscribeQuery: (query: unknown) => (listener: () => void) => {
      const subscription: QuerySubscription = { query, listener, unsubscribe: current ? current.evolu.subscribeQuery(query)(listener) : null };
      querySubscriptions.add(subscription);
      return () => {
        if (!querySubscriptions.delete(subscription)) return;
        try { subscription.unsubscribe?.(); } catch {}
        subscription.unsubscribe = null;
      };
    },
    subscribeError: (listener: (error: EvoluError) => void) => {
      const runtime = current;
      const notify = () => { if (current === runtime && !disposed) listener(runtime?.deps.evoluError.get() ?? null); };
      const subscription: ErrorSubscription = { listener, unsubscribe: runtime ? runtime.deps.evoluError.subscribe(notify) : null };
      errorSubscriptions.add(subscription);
      if (runtime) notify();
      return () => {
        if (!errorSubscriptions.delete(subscription)) return;
        try { subscription.unsubscribe?.(); } catch {}
        subscription.unsubscribe = null;
      };
    },
    restoreAppOwner: (mnemonic: string, _options: { reload?: boolean } = {}) => {
      const startResetEpoch = resetEpoch;
      return serializeLifecycle(async () => {
        if (disposed) throw new Error('Sync client has been disposed');
        if (resetEpoch !== startResetEpoch) return;
        const validatedMnemonic = modern.Mnemonic.orThrow(mnemonic);
        const appOwner = createModernOwner(modern, validatedMnemonic);
        const nextIdentity = { ownerId: appOwner.id, mnemonic: validatedMnemonic };
        const nextGeneration = consumeHistoryResetGeneration();
        // Keep the v7 rollback identity aligned, but load its worker only for an
        // actual identity change. Token invalidation happens synchronously.
        const invalidation = identityVault.invalidate();
        const legacy = await resolveLegacyEvolu();
        await Promise.all([
          Promise.resolve(invalidation),
          legacy.restoreAppOwner(validatedMnemonic, { reload: false }),
        ]);
        if (disposed || resetEpoch !== startResetEpoch) return;
        try {
          await identityVault.write(nextIdentity);
        } catch (error) {
          console.warn('[sync] Evolu 8 restored identity could not be persisted:', error);
        }
        await replaceRuntime(nextIdentity, nextGeneration, startResetEpoch);
      });
    },
    resetAppOwner: async (_options: { reload?: boolean } = {}) => {
      // Advance generation and invalidate the persisted identity immediately
      // when reset is requested, even if runtime cleanup must wait behind an
      // in-flight restore/database lock. Keeping this async ensures storage
      // quota failures reject as a Promise before invalidating the vault.
      consumeHistoryResetGeneration();
      resetEpoch += 1;
      const invalidation = Promise.resolve(identityVault.invalidate()).catch(() => {});
      return serializeLifecycle(async () => {
        const legacy = await resolveLegacyEvolu();
        await Promise.all([
          invalidation,
          legacy.resetAppOwner({ reload: false }),
        ]);
        unbindSubscriptions();
        const previous = current;
        current = null;
        if (previous) {
          await disposeResource(previous.evolu).catch(() => {});
          await disposeResource(previous.run).catch(() => {});
          await disposeResource(previous.deps).catch(() => {});
        }
      });
    },
    [asyncDisposeSymbol]: async () => {
      if (disposed) return;
      disposed = true;
      persistenceSubscriptions.clear();
      unbindSubscriptions();
      const previous = current;
      current = null;
      if (previous) {
        await disposeResource(previous.evolu).catch(() => {});
        await disposeResource(previous.run).catch(() => {});
        await disposeResource(previous.deps).catch(() => {});
      }
    },
  };

  return facade;
}
