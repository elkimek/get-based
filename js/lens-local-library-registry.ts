// Lens Local library-registry lifecycle and OPFS recovery.

import { getErrorMessage } from './caught-error.js';
import { createUniqueId } from './unique-id.js';
import {
  DEFAULT_LIBRARY_NAME,
  FILE_CHUNKS,
  FILE_LIBRARIES,
  FILE_LIBRARIES_BACKUP,
  FILE_MANIFEST,
  FILE_VECTORS,
  fallbackLibraryName,
  isSafeLibraryId,
  modelKeyFromManifest,
  normaliseLibraryRegistry,
  readBinaryFrom,
  readLatestCorpusManifest,
  readOpfsFileFrom,
  sameLibraryRegistry,
  writeBinaryTo,
} from './lens-local-store.js';

import type { CorpusManifest, LibraryRecord, OpfsDirectory } from './lens-local-store.js';
export interface LibraryDirectory extends OpfsDirectory {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<LibraryDirectory>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  entries?: () => AsyncIterable<[string, { kind: 'file' } | (LibraryDirectory & { kind: 'directory' })]>;
}
type ModelCatalog = Record<string, { id: string; dim: number }>;
function unconfirmedWrite(cause?: unknown) {
  return Object.assign(new Error('Library save could not be confirmed. Reopen Knowledge Base to review it before retrying.', { cause }), { requiresReload: true as const });
}

function registryEntry(library: LibraryRecord) {
  return { id: library.id, name: library.name, createdAt: library.createdAt, model: library.model };
}

export class LensLocalLibraryRegistry {
  declare rootDir: LibraryDirectory;
  declare models: ModelCatalog;
  declare defaultModelKey: string;
  declare libraries: LibraryRecord[];
  declare activeId: string | null;
  declare revision: number;
  declare failNextPersistForTest: boolean;
  declare failNextPrimaryPersistForTest: boolean;
  declare failNextConfirmationForTest: boolean;
  declare extensions: Record<string, unknown>;
  declare needsReload: boolean;
  constructor(rootDir: LibraryDirectory, models: ModelCatalog, defaultModelKey: string) {
    this.rootDir = rootDir;
    this.models = models;
    this.defaultModelKey = defaultModelKey;
    this.libraries = [];
    this.activeId = null;
    this.revision = 0;
    this.failNextPersistForTest = false;
    this.failNextPrimaryPersistForTest = false;
    this.failNextConfirmationForTest = false;
    this.extensions = {};
    this.needsReload = false;
  }

  failNextPersist() {
    this.failNextPersistForTest = true;
  }
  failNextPrimaryPersist() { this.failNextPrimaryPersistForTest = true; }
  failNextConfirmation() { this.failNextConfirmationForTest = true; }

  modelKey(libOrId: string | Pick<LibraryRecord, 'model'> | null | undefined) {
    const lib = typeof libOrId === 'string'
      ? this.libraries.find((item) => item.id === libOrId)
      : libOrId;
    const key = lib?.model;
    return (key && this.models[key]) ? key : this.defaultModelKey;
  }

  async loadOrMigrate(options: { repair?: boolean } = {}) {
    this.needsReload = false; this.extensions = {}; this.libraries = []; this.activeId = null; this.revision = 0;
    try { await this.loadCurrentState(options); } catch (error) { this.needsReload = true; throw error; }
  }

  async loadCurrentState({ repair = true } = {}) {
    const registry = await this.readRegistry();

    if (registry?.payload) {
      this.extensions = Object.fromEntries(Object.entries(registry.payload).filter(([key]) => !['activeId', 'libraries', 'revision', 'updatedAt'].includes(key)));
      this.revision = registry.payload.revision || 0;
      this.libraries = registry.payload.libraries;
      this.activeId = registry.payload.activeId;
      if (!repair) return;

      let migrated = false;
      for (const lib of this.libraries) {
        if (!lib.model || !this.models[lib.model]) {
          lib.model = this.defaultModelKey;
          migrated = true;
        }
      }

      // A valid registry is authoritative. A newer backup may intentionally
      // omit a library deleted just before the worker stopped, so disk-only
      // directories are recovered only when both registry files are absent.
      const recovered = await this.reconcileWithDisk({ recoverOrphans: false });
      if (registry.source !== 'primary' || registry.needsPersist || migrated || recovered.changed) {
        if (registry.source !== 'primary') {
          console.warn(`[lens-local] Restored library registry from ${registry.source}.`);
        }
        await this.persist();
      }
      return;
    }

    if (!repair) throw new Error('Library metadata needs review. Reopen Knowledge Base before continuing.');
    let hasLegacy = false;
    try {
      await this.rootDir.getFileHandle(FILE_MANIFEST);
      hasLegacy = true;
    } catch {}

    if (hasLegacy) {
      console.log('[lens-local] Migrating legacy single-library store to /default/');
      const defaultDir = await this.rootDir.getDirectoryHandle('default', { create: true });
      for (const filename of [FILE_MANIFEST, FILE_VECTORS, FILE_CHUNKS]) {
        try {
          const sourceBytes = await readBinaryFrom(this.rootDir, filename);
          await writeBinaryTo(defaultDir, filename, new Uint8Array(sourceBytes));
          await this.rootDir.removeEntry(filename);
        } catch (error) {
          console.warn(`[lens-local] Migration: ${filename} skip — ${getErrorMessage(error)}`);
        }
      }
      this.libraries = [this.defaultLibrary()];
      this.activeId = 'default';
      await this.persist();
      return;
    }

    const recoveredLibraries = await this.discoverDirectories();
    if (recoveredLibraries.length > 0) {
      this.libraries = recoveredLibraries.map((lib) => registryEntry(lib));
      this.activeId = this.libraries.find((lib) => lib.id === 'default')?.id || this.libraries[0]!.id;
      console.warn(`[lens-local] Recovered ${this.libraries.length} library registry entries from OPFS directories.`);
      await this.persist();
      return;
    }

    this.libraries = [this.defaultLibrary()];
    this.activeId = 'default';
    await this.rootDir.getDirectoryHandle('default', { create: true });
    await this.persist();
  }

  async activate(libraryId: string) {
    if (this.needsReload) throw unconfirmedWrite();
    if (!this.libraries.some((lib) => lib.id === libraryId)) {
      throw new Error(`No library with id "${libraryId}"`);
    }
    if (libraryId === this.activeId) return false;
    await this.persistState(this.libraries, libraryId);
    this.activeId = libraryId;
    return true;
  }

  async create(name: unknown, modelKey?: string) {
    if (this.needsReload) throw unconfirmedWrite();
    const label = String(name || '').trim() || 'Untitled library';
    const id = createUniqueId('lib-');
    const model = (modelKey && this.models[modelKey]) ? modelKey : this.defaultModelKey;
    const library = { id, name: label, createdAt: Date.now(), model };
    const nextLibraries = this.libraries.concat(library);
    await this.persistState(nextLibraries, this.activeId);
    this.libraries = nextLibraries;
    return library;
  }

  async rename(libraryId: string, name: unknown) {
    if (this.needsReload) throw unconfirmedWrite();
    const library = this.libraries.find((lib) => lib.id === libraryId);
    if (!library) throw new Error(`No library with id "${libraryId}"`);
    const nextName = String(name || '').trim() || library.name;
    const nextLibraries = this.libraries.map((lib) =>
      lib.id === libraryId ? { ...lib, name: nextName } : lib);
    await this.persistState(nextLibraries, this.activeId);
    this.libraries = nextLibraries;
    return nextName;
  }

  async delete(libraryId: string) {
    if (this.needsReload) throw unconfirmedWrite();
    const index = this.libraries.findIndex((lib) => lib.id === libraryId);
    if (index === -1) throw new Error(`No library with id "${libraryId}"`);
    const wasActive = libraryId === this.activeId;

    let nextLibraries = this.libraries.filter((lib) => lib.id !== libraryId);
    let nextActiveId = this.activeId;
    if (nextLibraries.length === 0) {
      // Never reuse the removed directory. Cleanup can fail or the worker can
      // stop after the registry commit; neither may revive the old corpus.
      const replacement = { ...this.defaultLibrary(), id: createUniqueId('lib-') };
      nextLibraries = [replacement];
      nextActiveId = replacement.id;
    } else if (wasActive) {
      nextActiveId = nextLibraries[0]!.id;
    }

    await this.persistState(nextLibraries, nextActiveId);
    this.libraries = nextLibraries;
    this.activeId = nextActiveId;

    const cleanupPending = await this.cleanupLibraryFiles(libraryId);
    return { wasActive, cleanupPending };
  }

  async cleanupLibraryFiles(libraryId: string) {
    if (!isSafeLibraryId(libraryId)) throw new Error('Invalid library identity');
    try { await this.rootDir.removeEntry(libraryId, { recursive: true }); return false; }
    catch (error) { return !(error instanceof DOMException && error.name === 'NotFoundError'); }
  }

  async purgeAll() {
    if (this.needsReload) throw unconfirmedWrite();
    const targets = new Set<string>(this.libraries.map((lib) => lib.id));
    for (const legacyFile of [FILE_MANIFEST, FILE_VECTORS, FILE_CHUNKS]) targets.add(legacyFile);
    let scanIncomplete = typeof this.rootDir.entries !== 'function';
    if (typeof this.rootDir.entries === 'function') {
      try {
        for await (const [name] of this.rootDir.entries()) {
          if (name === FILE_LIBRARIES || name === FILE_LIBRARIES_BACKUP) continue;
          targets.add(name);
        }
      } catch {
        scanIncomplete = true;
      }
    }
    const replacement = { ...this.defaultLibrary(), id: createUniqueId('lib-') };
    await this.persistState([replacement], replacement.id, { extensions: {} });
    this.libraries = [replacement];
    this.activeId = replacement.id;
    this.extensions = {};
    let cleanupPending = scanIncomplete;
    for (const name of targets) {
      if (name === replacement.id || name === FILE_LIBRARIES || name === FILE_LIBRARIES_BACKUP) continue;
      try { await this.rootDir.removeEntry(name, { recursive: true }); }
      catch (error) { if (!(error instanceof DOMException && error.name === 'NotFoundError')) cleanupPending = true; }
    }
    return { cleanupPending };
  }

  async commitState(libraries: LibraryRecord[], activeId: string, extensions: Record<string, unknown>, beforeCommit: () => Promise<void>) {
    await this.persistState(libraries, activeId, { extensions, beforeCommit });
    this.libraries = libraries; this.activeId = activeId; this.extensions = extensions;
  }

  async persist() {
    return this.persistState(this.libraries, this.activeId);
  }

  async persistState(libraries: LibraryRecord[], activeId: string | null, options: { extensions?: Record<string, unknown>; beforeCommit?: () => Promise<void> } = {}) {
    if (this.needsReload) throw unconfirmedWrite();
    if (this.failNextPersistForTest) {
      this.failNextPersistForTest = false;
      throw new Error('Test registry persist failure');
    }
    const nextRevision = this.revision + 1;
    const payload = { ...(options.extensions ?? this.extensions), activeId, libraries, revision: nextRevision, updatedAt: Date.now() };
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    // Write backup first. If the worker dies before the primary write,
    // startup chooses the newer revision and repairs the stale copy.
    try { await writeBinaryTo(this.rootDir, FILE_LIBRARIES_BACKUP, bytes, options.beforeCommit); }
    catch (error) { if (error instanceof Error && 'noChangeApplied' in error && error.noChangeApplied === true) throw error; this.needsReload = true; throw unconfirmedWrite(error); }
    if (this.failNextConfirmationForTest) { this.failNextConfirmationForTest = false; this.needsReload = true; throw unconfirmedWrite(new Error('Test registry confirmation lost')); }
    try {
      if (this.failNextPrimaryPersistForTest) { this.failNextPrimaryPersistForTest = false; throw new Error('Test primary registry persist failure'); }
      await writeBinaryTo(this.rootDir, FILE_LIBRARIES, bytes);
    }
    catch (error) {
      try {
        const accepted = await this.readRegistry();
        if (!sameLibraryRegistry(accepted?.payload, normaliseLibraryRegistry(payload))) throw error;
      } catch (verificationError) { this.needsReload = true; throw unconfirmedWrite(verificationError); }
      console.warn('[lens-local] Library change saved in recovery copy; primary copy needs repair.');
    }
    this.revision = nextRevision;
  }

  defaultLibrary() {
    return {
      id: 'default',
      name: DEFAULT_LIBRARY_NAME,
      createdAt: Date.now(),
      model: this.defaultModelKey,
    };
  }

  async readRegistry() {
    const primary = await this.readRegistryFile(FILE_LIBRARIES);
    const backup = await this.readRegistryFile(FILE_LIBRARIES_BACKUP);
    if (primary && backup) {
      if (backup.revision > primary.revision) {
        return { source: 'backup', payload: backup, needsPersist: true };
      }
      return {
        source: 'primary',
        payload: primary,
        needsPersist: !sameLibraryRegistry(primary, backup),
      };
    }
    if (primary) return { source: 'primary', payload: primary, needsPersist: true };
    if (backup) return { source: 'backup', payload: backup, needsPersist: true };
    return null;
  }

  async readRegistryFile(name: string) {
    try {
      const text = await readOpfsFileFrom(this.rootDir, name);
      return normaliseLibraryRegistry(JSON.parse(text));
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof DOMException && error.name === 'NotFoundError') return null;
      throw error;
    }
  }

  async discoverDirectories() {
    if (!this.rootDir || typeof this.rootDir.entries !== 'function') return [];

    const libraries: Array<LibraryRecord & { manifest: CorpusManifest | null }> = [];
    for await (const [id, handle] of this.rootDir.entries()) {
      if (handle?.kind !== 'directory' || !isSafeLibraryId(id)) continue;

      let manifest: CorpusManifest | null = null;
      try {
        manifest = await readLatestCorpusManifest(handle);
      } catch {}

      const model = modelKeyFromManifest(manifest, this.models) || this.defaultModelKey;
      const indexedAt = Number(manifest?.indexedAt);
      libraries.push({
        id,
        name: fallbackLibraryName(id),
        createdAt: Number.isFinite(indexedAt) && indexedAt > 0 ? indexedAt : Date.now(),
        model,
        manifest,
      });
    }

    libraries.sort((a, b) => {
      if (a.id === 'default') return -1;
      if (b.id === 'default') return 1;
      return a.createdAt - b.createdAt || a.id.localeCompare(b.id);
    });
    return libraries;
  }

  async reconcileWithDisk({ recoverOrphans = false } = {}) {
    const discovered = await this.discoverDirectories();
    if (discovered.length === 0) return { changed: false };

    const byId = new Map(discovered.map((lib) => [lib.id, lib]));
    const next: LibraryRecord[] = [];
    let changed = false;

    for (const lib of this.libraries) {
      const disk = byId.get(lib.id);
      if (!disk) {
        next.push(lib);
        continue;
      }
      byId.delete(lib.id);

      const diskModel = modelKeyFromManifest(disk.manifest, this.models);
      if ((!lib.model || !this.models[lib.model]) && diskModel) {
        lib.model = diskModel;
        changed = true;
      }
      next.push(lib);
    }

    if (recoverOrphans) {
      for (const disk of byId.values()) {
        next.push(registryEntry(disk));
        changed = true;
      }
    }

    if (next.length > 0) {
      this.libraries = next;
      if (!this.libraries.some((lib) => lib.id === this.activeId)) {
        this.activeId = this.libraries[0]!.id;
        changed = true;
      }
    }
    return { changed };
  }
}
