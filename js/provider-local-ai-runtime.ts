import type { PrivacyConnectionView } from './settings-privacy-contract.js';
import { getPrivacyConnectionView } from './settings-privacy-view.js';
import type { LocalAiModel } from './local-ai-provider-shared.js';
import { getOllamaConfig } from './api-provider-storage.js';
type LocalAiRuntimeWindow = Window & {
  _lastOllamaModelDetails?: LocalAiModel[];
  _lastIsOllamaServer?: unknown;
  CustomEvent: typeof CustomEvent;
};

// provider-local-ai-runtime.js - Browser runtime adapters for Local AI settings hooks.

import { getSettingsModuleFunction } from './settings-runtime-bridge.js';

function getRuntimeWindow() {
  return typeof window !== 'undefined'
    ? (window as LocalAiRuntimeWindow)
    : null;
}

export function updatePrivacyStatusCardFromRuntime(isAvailable?: boolean) {
  const update = getSettingsModuleFunction('updatePrivacyStatusCard');
  if (!update) return;
  if (typeof isAvailable === 'boolean') update(isAvailable);
  else update();
}

const LOCAL_AI_MODELS_STORAGE_KEY = 'labcharts-ollama-models';

/** Non-reversible fingerprint of the configured endpoint URL (no raw URL persisted). */
function currentLocalAiEndpointKey(): string {
  const normalized = String(getOllamaConfig().url || '').trim().replace(/\/+$/, '').toLowerCase();
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5 ^ 0x9e3779b9;
  for (let i = 0; i < normalized.length; i++) {
    const c = normalized.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ (c + i), 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/** Persist only non-secret model metadata so reload retains vision/reasoning/context hints. */
function sanitizeLocalAiModelForStorage(model: LocalAiModel): LocalAiModel | null {
  if (!model || typeof model.name !== 'string' || !model.name) return null;
  const out: LocalAiModel = { name: model.name };
  if (typeof model.displayName === 'string' && model.displayName) out.displayName = model.displayName;
  for (const key of ['type', 'task', 'sizeSource', 'paramSize', 'quantLevel', 'family', 'format', 'executionLocation', 'source'] as const) {
    if (typeof model[key] === 'string' && model[key]) out[key] = model[key];
  }
  for (const key of ['size', 'contextLength', 'maxContextLength'] as const) {
    const num = Number(model[key]);
    if (Number.isFinite(num) && num >= 0) out[key] = num;
  }
  if (typeof model.vision === 'boolean' || model.vision === null) out.vision = model.vision;
  if (typeof model.supportsTools === 'boolean') out.supportsTools = model.supportsTools;
  if (model.reasoning && typeof model.reasoning === 'object') {
    const allowed = Array.isArray(model.reasoning.allowedOptions)
      ? model.reasoning.allowedOptions.filter((value): value is string => typeof value === 'string')
      : [];
    out.reasoning = {
      allowedOptions: allowed,
      default: typeof model.reasoning.default === 'string' ? model.reasoning.default : null,
    };
  } else if (model.reasoning === null) {
    out.reasoning = null;
  }
  out.loaded = null;
  out.runningStatusKnown = false;
  return out;
}

function writePersistedLocalAiModels(modelDetails: LocalAiModel[], isOllamaServer: boolean, endpointKey: string) {
  try {
    if (typeof localStorage === 'undefined') return;
    const sanitized = modelDetails
      .map(sanitizeLocalAiModelForStorage)
      .filter((item): item is LocalAiModel => item !== null)
      .slice(0, 200);
    if (sanitized.length) {
      localStorage.setItem(LOCAL_AI_MODELS_STORAGE_KEY, JSON.stringify({
        endpointKey,
        isOllamaServer,
        models: sanitized,
      }));
    } else {
      localStorage.removeItem(LOCAL_AI_MODELS_STORAGE_KEY);
    }
  } catch {}
}

function readPersistedLocalAiModels(expectedEndpointKey: string): { modelDetails: LocalAiModel[]; isOllamaServer: boolean } {
  try {
    if (typeof localStorage === 'undefined') return { modelDetails: [], isOllamaServer: false };
    const raw = localStorage.getItem(LOCAL_AI_MODELS_STORAGE_KEY);
    if (!raw) return { modelDetails: [], isOllamaServer: false };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { modelDetails: [], isOllamaServer: false };
    }
    const record = parsed as { endpointKey?: unknown; isOllamaServer?: unknown; models?: unknown };
    if (record.endpointKey !== expectedEndpointKey || !Array.isArray(record.models)) {
      return { modelDetails: [], isOllamaServer: false };
    }
    const modelDetails = record.models.filter(
      (item): item is LocalAiModel => !!item && typeof item === 'object' && typeof (item as LocalAiModel).name === 'string',
    );
    return {
      modelDetails,
      isOllamaServer: record.isOllamaServer === true,
    };
  } catch {
    return { modelDetails: [], isOllamaServer: false };
  }
}

export function cacheLocalAiModelDetails(modelDetails: LocalAiModel[], isOllamaServer: boolean) {
  const runtime = getRuntimeWindow();
  if (!runtime) return;
  runtime._lastOllamaModelDetails = modelDetails;
  runtime._lastIsOllamaServer = isOllamaServer;
  writePersistedLocalAiModels(modelDetails, isOllamaServer, currentLocalAiEndpointKey());
  if (typeof runtime.dispatchEvent === 'function' && typeof runtime.CustomEvent === 'function') {
    runtime.dispatchEvent(new runtime.CustomEvent('labcharts-ai-settings-local-changed'));
  }
}

export function getCachedLocalAiModelDetails() {
  const runtime = getRuntimeWindow();
  if (!runtime) return { modelDetails: [], isOllamaServer: false };
  if (runtime._lastOllamaModelDetails !== undefined) {
    const modelDetails = Array.isArray(runtime._lastOllamaModelDetails)
      ? runtime._lastOllamaModelDetails
      : [];
    return {
      modelDetails,
      isOllamaServer: !!runtime._lastIsOllamaServer,
    };
  }
  return readPersistedLocalAiModels(currentLocalAiEndpointKey());
}

export function clearCachedLocalAiModelDetails() {
  const runtime = getRuntimeWindow();
  if (runtime) {
    runtime._lastOllamaModelDetails = [];
    runtime._lastIsOllamaServer = false;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(LOCAL_AI_MODELS_STORAGE_KEY);
    }
  } catch {}
}

// The application uses the component view. The DOM adapter retains the public
// provider control contract for callers that supply their own native form.
export function getPIIConnectionViewFromRuntime(): PrivacyConnectionView | null {
  const component = getPrivacyConnectionView();
  if (component) return component;
  const dot = document.getElementById('pii-local-dot');
  const text = document.getElementById('pii-local-status-text');
  const dropdown = document.getElementById('pii-model-dropdown');
  const select = document.getElementById('pii-model-select') as HTMLSelectElement | null;
  if (!dot || !text) return null;
  return {
    isCurrent: () => document.getElementById('pii-local-dot') === dot && document.getElementById('pii-local-status-text') === text,
    update(next) {
      if (next.message !== undefined) text.textContent = next.message;
      if (next.status !== undefined) {
        dot.className = 'local-ai-status-dot';
        if (next.status === 'connected' || next.status === 'disconnected') dot.classList.add(next.status);
      }
      if (next.models !== undefined && dropdown && select) {
        dropdown.style.display = next.models.length ? 'block' : 'none';
        select.replaceChildren(...next.models.map(model => {
          const option = document.createElement('option'); option.value = model; option.textContent = model;
          option.selected = model === next.selectedModel; return option;
        }));
      }
    },
  };
}
