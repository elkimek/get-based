export interface HardwareModel {
  name: string;
  size?: unknown;
  executionLocation?: unknown;
  vramAllocated?: unknown;
  contextLength?: unknown;
}
export interface HardwareFit {
  gpu: { vram: number | null; unified?: boolean };
}
interface GPUDescription {
  name: string | null;
  vram: number | null;
  unified: boolean;
  renderer: string | null;
  source: string;
}
interface Fitness { tier: string; note: string }

// hardware.js — GPU detection + model advisor for Local AI settings
// Pure functions, no DOM manipulation, no app imports

// GPU database — sorted by match length descending at init for specificity
const GPU_DB = [
  // Apple Silicon — unified memory (values = minimum config per chip)
  { match: 'Apple M5 Ultra',    vram: 96, unified: true },
  { match: 'Apple M5 Max',      vram: 48, unified: true },
  { match: 'Apple M5 Pro',      vram: 24, unified: true },
  { match: 'Apple M5',          vram: 16, unified: true },
  { match: 'Apple M1 Ultra',    vram: 64, unified: true },
  { match: 'Apple M1 Max',      vram: 32, unified: true },
  { match: 'Apple M1 Pro',      vram: 16, unified: true },
  { match: 'Apple M1',          vram: 8,  unified: true },
  { match: 'Apple M2 Ultra',    vram: 64, unified: true },
  { match: 'Apple M2 Max',      vram: 32, unified: true },
  { match: 'Apple M2 Pro',      vram: 16, unified: true },
  { match: 'Apple M2',          vram: 8,  unified: true },
  { match: 'Apple M3 Ultra',    vram: 64, unified: true },
  { match: 'Apple M3 Max',      vram: 36, unified: true },
  { match: 'Apple M3 Pro',      vram: 18, unified: true },
  { match: 'Apple M3',          vram: 8,  unified: true },
  { match: 'Apple M4 Ultra',    vram: 64, unified: true },
  { match: 'Apple M4 Max',      vram: 36, unified: true },
  { match: 'Apple M4 Pro',      vram: 24, unified: true },
  { match: 'Apple M4',          vram: 16, unified: true },
  // NVIDIA RTX 50xx
  { match: 'RTX 5090',          vram: 32 },
  { match: 'RTX 5080',          vram: 16 },
  { match: 'RTX 5070 Ti',       vram: 16 },
  { match: 'RTX 5070',          vram: 12 },
  { match: 'RTX 5060 Ti',       vram: 16 },
  { match: 'RTX 5060',          vram: 8  },
  // NVIDIA RTX 40xx
  { match: 'RTX 4090',          vram: 24 },
  { match: 'RTX 4080 SUPER',    vram: 16 },
  { match: 'RTX 4080',          vram: 16 },
  { match: 'RTX 4070 Ti SUPER', vram: 16 },
  { match: 'RTX 4070 Ti',       vram: 12 },
  { match: 'RTX 4070 SUPER',    vram: 12 },
  { match: 'RTX 4070',          vram: 12 },
  { match: 'RTX 4060 Ti',       vram: 8  },
  { match: 'RTX 4060',          vram: 8  },
  // NVIDIA RTX 30xx
  { match: 'RTX 3090 Ti',       vram: 24 },
  { match: 'RTX 3090',          vram: 24 },
  { match: 'RTX 3080 Ti',       vram: 12 },
  { match: 'RTX 3080',          vram: 10 },
  { match: 'RTX 3070 Ti',       vram: 8  },
  { match: 'RTX 3070',          vram: 8  },
  { match: 'RTX 3060 Ti',       vram: 8  },
  { match: 'RTX 3060',          vram: 12 },
  // NVIDIA GTX (older but still common)
  { match: 'GTX 1660 Ti',       vram: 6  },
  { match: 'GTX 1660 SUPER',    vram: 6  },
  { match: 'GTX 1660',          vram: 6  },
  { match: 'GTX 1650',          vram: 4  },
  { match: 'GTX 1080 Ti',       vram: 11 },
  { match: 'GTX 1080',          vram: 8  },
  // NVIDIA RTX 50xx Laptop
  { match: 'RTX 5090 Laptop',   vram: 24 },
  { match: 'RTX 5080 Laptop',   vram: 16 },
  { match: 'RTX 5070 Ti Laptop',vram: 12 },
  { match: 'RTX 5070 Laptop',   vram: 8  },
  { match: 'RTX 5060 Laptop',   vram: 8  },
  // NVIDIA RTX laptop
  { match: 'RTX 4090 Laptop',   vram: 16 },
  { match: 'RTX 4080 Laptop',   vram: 12 },
  { match: 'RTX 4070 Laptop',   vram: 8  },
  { match: 'RTX 4060 Laptop',   vram: 8  },
  { match: 'RTX 3080 Laptop',   vram: 8  },
  { match: 'RTX 3070 Laptop',   vram: 8  },
  { match: 'RTX 3060 Laptop',   vram: 6  },
  // AMD Ryzen AI Max (Strix Halo — unified memory)
  { match: 'Radeon 8060S',      vram: 64, unified: true },
  { match: 'Radeon 8050S',      vram: 32, unified: true },
  // AMD RX 9000
  { match: 'RX 9070 XT',        vram: 16 },
  { match: 'RX 9070',           vram: 16 },
  { match: 'RX 9060 XT',        vram: 16 },
  // AMD RX 7000
  { match: 'RX 7900 XTX',       vram: 24 },
  { match: 'RX 7900 XT',        vram: 20 },
  { match: 'RX 7800 XT',        vram: 16 },
  { match: 'RX 7700 XT',        vram: 12 },
  { match: 'RX 7600',           vram: 8  },
  // AMD RX 6000
  { match: 'RX 6950 XT',        vram: 16 },
  { match: 'RX 6900 XT',        vram: 16 },
  { match: 'RX 6800 XT',        vram: 16 },
  { match: 'RX 6800',           vram: 16 },
  { match: 'RX 6700 XT',        vram: 12 },
  { match: 'RX 6600 XT',        vram: 8  },
  // Intel Arc
  { match: 'Arc B580',          vram: 12 },
  { match: 'Arc B570',          vram: 10 },
  { match: 'Arc A770',          vram: 16 },
  { match: 'Arc A750',          vram: 8  },
  { match: 'Arc A580',          vram: 8  },
  // AMD Vega (older/hybrid)
  { match: 'Vega M GH',         vram: 4  },
  { match: 'Vega M GL',         vram: 4  },
  { match: 'Vega 56',           vram: 8  },
  { match: 'Vega 64',           vram: 8  },
];

// Sort by match length descending — "RTX 4070 Ti SUPER" must match before "RTX 4070"
GPU_DB.sort((a, b) => b.match.length - a.match.length);

const LS_KEY = 'labcharts-hw-vram-override';

export function getHardwareOverride() {
  try {
    const v = parseFloat(localStorage.getItem(LS_KEY) || '');
    return !Number.isFinite(v) || v <= 0 ? null : v;
  } catch { return null; }
}

export function saveHardwareOverride(vram: unknown) {
  try {
    if (vram === null || vram === undefined) {
      localStorage.removeItem(LS_KEY);
      return;
    }
    const parsed = Number(vram);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      localStorage.removeItem(LS_KEY);
      return;
    }
    localStorage.setItem(LS_KEY, String(parsed));
  } catch {}
}

function detectGPU(): GPUDescription {
  let gl: WebGLRenderingContext | WebGL2RenderingContext | null = null;
  try {
    if (typeof document === 'undefined') return { name: null, vram: null, unified: false, renderer: null, source: 'unavailable' };
    const canvas = document.createElement('canvas');
    gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return { name: null, vram: null, unified: false, renderer: null, source: 'unavailable' };
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (!ext) return { name: null, vram: null, unified: false, renderer: null, source: 'blocked' };
    const renderer = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) as string || '';
    const upper = renderer.toUpperCase();
    for (const entry of GPU_DB) {
      if (upper.includes(entry.match.toUpperCase())) {
        return { name: entry.match, vram: entry.vram, unified: !!entry.unified, renderer, source: 'webgl' };
      }
    }
    // No DB match — return raw renderer string
    return { name: renderer, vram: null, unified: false, renderer, source: 'webgl-unmatched' };
  } catch {
    return { name: null, vram: null, unified: false, renderer: null, source: 'error' };
  } finally {
    try { gl?.getExtension('WEBGL_lose_context')?.loseContext(); } catch {}
  }
}

export async function detectHardware() {
  const gpu = detectGPU();
  const override = getHardwareOverride();
  if (override !== null) {
    gpu.vram = override;
    gpu.source = 'manual';
  }
  const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { deviceMemory?: number }) : null;
  return {
    gpu,
    ram: { gb: nav?.deviceMemory || null, source: nav?.deviceMemory ? 'deviceMemory' : 'unknown' },
    cpuThreads: nav?.hardwareConcurrency || null,
  };
}

export function assessModel(modelObj: HardwareModel, hardware: HardwareFit) {
  // Cloud models run on Ollama's servers — no local VRAM needed
  if (modelObj.executionLocation === 'cloud' || /(?:^|[/:_.-])cloud(?:$|[/:_.-])/i.test(modelObj.name || '')) {
    return { tier: 'cloud', badge: '\u2601', vramNeeded: 0, label: 'Cloud' };
  }
  // Prefer observed runtime allocation. Otherwise include model weights plus a
  // conservative context/KV-cache allowance; disk size alone understates fit.
  const observedVramRaw = Number(modelObj.vramAllocated) / 1e9;
  const observedVram = Number.isFinite(observedVramRaw) && observedVramRaw > 0 ? observedVramRaw : 0;
  const sizeBytes = Number(modelObj.size);
  const hasSize = Number.isFinite(sizeBytes) && sizeBytes > 0;
  const contextTokensRaw = Number(modelObj.contextLength);
  const contextTokens = Number.isFinite(contextTokensRaw) && contextTokensRaw > 0 ? contextTokensRaw : 0;
  const contextOverhead = contextTokens > 0 ? Math.min(8, (contextTokens / 8192) * 0.5) : 0.75;
  const vramNeeded = observedVram > 0
    ? observedVram
    : hasSize
      ? (sizeBytes / 1e9) * 1.1 + contextOverhead
      : 0;
  const available = hardware.gpu.vram;
  if (!available || !Number.isFinite(available) || available <= 0 || !(observedVram > 0 || hasSize)) {
    return { tier: 'unknown', badge: '?', vramNeeded, label: 'Unknown' };
  }
  // Apple Silicon unified memory — Ollama can use ~75% of total
  const usable = hardware.gpu.unified ? available * 0.75 : available;
  if (vramNeeded <= usable * 0.85) {
    return { tier: 'fits', badge: '\u25CF', vramNeeded, label: 'Fits well' };
  }
  if (vramNeeded <= usable) {
    return { tier: 'tight', badge: '\u25D1', vramNeeded, label: 'Tight fit' };
  }
  return { tier: 'toobig', badge: '\u25CB', vramNeeded, label: 'Too large' };
}

// ═══════════════════════════════════════════════
// MODEL FITNESS for getbased use case
// ═══════════════════════════════════════════════
// Reference: Sonnet 4.6 via API. Local models are rated against that bar.
// getbased needs: strict JSON extraction from messy lab PDFs (dozens of markers,
// units, reference ranges), long system prompts (~2k tokens), medical knowledge,
// and interpretive chat. Most models under 14B will struggle.
//
// Tiers:  recommended — closest to cloud quality, reliable for all lab reports
//         capable     — handles most reports, occasional JSON issues on complex ones
//         underpowered — will frequently miss markers or break JSON structure
//         inadequate   — don't use for lab analysis
// ── UPDATE when new model generations launch (same cadence as OPENROUTER_RECOMMENDED in api.js)
//    Also update MODEL_CATALOG below.
const MODEL_FITNESS = [
  // Qwen 2.5 — best family for structured extraction
  { match: 'qwen2.5:72b',     tier: 'recommended', note: 'Cloud-grade quality' },
  { match: 'qwen2.5:32b',     tier: 'recommended', note: 'Excellent structured extraction' },
  { match: 'qwen2.5:14b',     tier: 'recommended', note: 'Best value — reliable lab parsing at moderate size' },
  { match: 'qwen2.5:7b',      tier: 'capable',     note: 'Handles simple reports, may struggle with complex ones' },
  { match: 'qwen2.5:3b',      tier: 'underpowered', note: 'Frequent JSON errors on multi-page reports' },
  { match: 'qwen2.5:1.5b',    tier: 'inadequate',  note: 'Cannot reliably parse lab reports' },
  { match: 'qwen2.5:0.5b',    tier: 'inadequate',  note: 'Cannot parse lab reports' },
  // Qwen 4
  { match: 'qwen4:35b-a3b',   tier: 'recommended', note: 'Fast MoE — strong structured extraction and vision' },
  { match: 'qwen4:35b',       tier: 'recommended', note: 'Fast MoE — strong structured extraction and vision' },
  { match: 'qwen4:27b',       tier: 'recommended', note: 'Latest dense Qwen — strong structured extraction and vision' },
  { match: 'qwen4:14b',       tier: 'recommended', note: 'Reliable parsing + strong medical knowledge' },
  { match: 'qwen4:9b',        tier: 'capable',     note: 'Good for most reports, may miss edge cases' },
  // Qwen 3.8 / 3.6
  { match: 'qwen3.8:27b',     tier: 'recommended', note: 'Strong dense Qwen — reliable structured extraction and vision' },
  { match: 'qwen3.6:27b',     tier: 'recommended', note: 'Latest dense Qwen — strong structured extraction and vision' },
  // Qwen 3.5
  { match: 'qwen3.5:72b',     tier: 'recommended', note: 'Cloud-grade, latest generation' },
  { match: 'qwen3.5:35b-a3b', tier: 'recommended', note: 'Fast MoE — reliable structured extraction and vision' },
  { match: 'qwen3.5:32b',     tier: 'recommended', note: 'Excellent for all lab report types' },
  { match: 'qwen3.5:27b',     tier: 'recommended', note: 'Strong dense model for structured lab parsing' },
  { match: 'qwen3.5:14b',     tier: 'recommended', note: 'Reliable parsing + strong medical knowledge' },
  { match: 'qwen3.5:9b',      tier: 'capable',     note: 'Good for most reports, may miss edge cases' },
  { match: 'qwen3.5:4b',      tier: 'underpowered', note: 'Misses markers on complex reports' },
  { match: 'qwen3.5:1.5b',    tier: 'inadequate',  note: 'Cannot reliably parse lab reports' },
  // Qwen 3
  { match: 'qwen3:30b',       tier: 'recommended', note: 'Strong reasoning + structured output' },
  { match: 'qwen3:14b',       tier: 'recommended', note: 'Reliable for lab analysis' },
  { match: 'qwen3:8b',        tier: 'capable',     note: 'Decent but verbose, may need retries' },
  { match: 'qwen3:4b',        tier: 'underpowered', note: 'Struggles with strict JSON format' },
  { match: 'qwen3:1.7b',      tier: 'inadequate',  note: 'Cannot parse lab reports' },
  { match: 'qwen3:0.6b',      tier: 'inadequate',  note: 'Cannot parse lab reports' },
  { match: 'qwq:',            tier: 'capable',     note: 'Strong reasoning but very verbose output' },
  // Llama 3.x
  { match: 'llama3.3:70b',    tier: 'recommended', note: 'Top-tier instruction following' },
  { match: 'llama3.1:70b',    tier: 'recommended', note: 'Reliable for complex lab reports' },
  { match: 'llama3.1:8b',     tier: 'capable',     note: 'Handles basic reports, weaker on specialty labs' },
  { match: 'llama3.2:3b',     tier: 'underpowered', note: 'Misses markers, inconsistent JSON' },
  { match: 'llama3.2:1b',     tier: 'inadequate',  note: 'Cannot parse lab reports' },
  // Gemma
  { match: 'gemma4:31b',      tier: 'recommended', note: 'Strong dense multimodal medical & scientific reasoning' },
  { match: 'gemma4:26b',      tier: 'recommended', note: 'Fast MoE — strong structured extraction and vision' },
  { match: 'gemma4:12b',      tier: 'recommended', note: 'Good balance of quality, vision, and speed' },
  { match: 'gemma4:4b',       tier: 'underpowered', note: 'Limited medical knowledge at this size' },
  { match: 'gemma3:27b',      tier: 'recommended', note: 'Strong scientific understanding' },
  { match: 'gemma3:12b',      tier: 'recommended', note: 'Good balance of quality and speed' },
  { match: 'gemma3:4b',       tier: 'underpowered', note: 'Limited medical knowledge at this size' },
  { match: 'gemma3:1b',       tier: 'inadequate',  note: 'Cannot parse lab reports' },
  { match: 'gemma2:27b',      tier: 'recommended', note: 'Strong scientific/medical text' },
  { match: 'gemma2:9b',       tier: 'capable',     note: 'Decent structured extraction' },
  { match: 'gemma2:2b',       tier: 'inadequate',  note: 'Cannot parse lab reports' },
  // GPT-OSS
  { match: 'gpt-oss:120b',    tier: 'recommended', note: 'Large open-weight reasoning model — strong medical analysis' },
  { match: 'gpt-oss:20b',     tier: 'capable',     note: 'Fast reasoning MoE — handles most lab reports' },
  // Mistral
  { match: 'mistral-small3',  tier: 'recommended', note: '24B — strong instruction following and structured output' },
  { match: 'mistral-small:',  tier: 'capable',     note: '22B — decent medical comprehension' },
  { match: 'mistral:7b',      tier: 'underpowered', note: 'Weak at structured JSON output' },
  { match: 'mistral-nemo:',   tier: 'capable',     note: 'Reasonable instruction following' },
  { match: 'mixtral:',        tier: 'capable',     note: 'MoE — fast but inconsistent on complex reports' },
  // DeepSeek
  { match: 'deepseek-r1:70b', tier: 'recommended', note: 'Excellent reasoning for complex cases' },
  { match: 'deepseek-r1:32b', tier: 'recommended', note: 'Strong reasoning at reasonable size' },
  { match: 'deepseek-r1:14b', tier: 'capable',     note: 'Decent but very verbose, slow' },
  { match: 'deepseek-r1:8b',  tier: 'underpowered', note: 'Reasoning too limited for reliable parsing' },
  { match: 'deepseek-r1:1.5b',tier: 'inadequate',  note: 'Cannot parse lab reports' },
  { match: 'deepseek-v2:',    tier: 'capable',     note: 'MoE, decent at structured tasks' },
  { match: 'deepseek-v3:',    tier: 'recommended', note: 'Strong across all tasks' },
  // Phi
  { match: 'phi4:14b',        tier: 'capable',     note: 'Decent at 14B but weaker JSON compliance' },
  { match: 'phi4:',           tier: 'underpowered', note: 'Struggles with strict JSON format' },
  { match: 'phi3:',           tier: 'inadequate',  note: 'Cannot handle getbased prompts reliably' },
  // Command R
  { match: 'command-r-plus:', tier: 'recommended', note: 'Designed for structured extraction' },
  { match: 'command-r:',      tier: 'capable',     note: 'Good at format instructions' },
  // Ollama Cloud models (free tier — no local VRAM needed)
  { match: 'deepseek-v3.2:cloud', tier: 'recommended', note: 'Cloud — clean JSON extraction, strong medical reasoning' },
  { match: 'nemotron-3-super:cloud', tier: 'recommended', note: 'Cloud — 120B MoE, reliable structured output' },
  { match: 'kimi-k2.5:cloud', tier: 'recommended', note: 'Cloud — 256K context, multimodal, thinking model' },
  { match: 'qwen3.5:cloud',   tier: 'recommended', note: 'Cloud — up to 122B, thinking model' },
  { match: 'glm-5:cloud',     tier: 'capable',     note: 'Cloud — 744B MoE, thinking model' },
  { match: 'gemini-3-flash-preview:cloud', tier: 'capable', note: 'Cloud — fast, may truncate on complex reports' },
  { match: 'qwen3-coder-next:cloud', tier: 'capable', note: 'Cloud — code-focused, decent at structured extraction' },
  { match: ':cloud',           tier: 'capable',     note: 'Cloud model — runs on Ollama servers, no GPU required' },
  { match: '-cloud',           tier: 'capable',     note: 'Cloud model — runs on Ollama servers, no GPU required' },
  // Others
  { match: 'solar:',          tier: 'underpowered', note: 'Inconsistent JSON output' },
  { match: 'yi:',             tier: 'underpowered', note: 'Weak at strict structured output' },
  { match: 'codellama:',      tier: 'inadequate',  note: 'Code-specialized, no medical knowledge' },
  { match: 'tinyllama:',      tier: 'inadequate',  note: 'Far too small' },
  { match: 'orca-mini:',      tier: 'inadequate',  note: 'Outdated, unreliable' },
];
// Sort by match length descending for specificity
MODEL_FITNESS.sort((a, b) => b.match.length - a.match.length);

export function assessFitness(modelName: string | null | undefined): Fitness | null {
  if (!modelName) return null;
  // Normalize: strip full filesystem paths / org prefixes, GGUF extensions, and "-" → ":" before parameter sizes
  const stripped = modelName
    .toLowerCase()
    .replace(/^.*[\\/]/, '')
    .replace(/\.(?:gguf|bin|safetensors)$/i, '')
    .replace(/-\d{5}-of-\d{5}$/i, '');
  const lower = stripped.replace(/([a-z0-9.]+)[-:](\d+\.?\d*b)/g, '$1:$2');
  // Exact/specific match first (sorted by length descending)
  for (const entry of MODEL_FITNESS) {
    if (lower.includes(entry.match.replace(/:$/, '')) || lower.startsWith(entry.match)) {
      return { tier: entry.tier, note: entry.note };
    }
  }
  // Extract parameter count from name if present (e.g. "qwen3.5:0.8b", "Jan-v3-4b")
  const paramMatch = lower.match(/[\-:_](\d+\.?\d*)b(?:$|[^a-z0-9]|[-_])/);
  const params = paramMatch ? parseFloat(paramMatch[1]!) : 0;
  // Fallback: if model has :latest or unknown size tag, try matching just the family
  // e.g. "qwen3.5:latest" → look for any qwen3.5 entry
  const family = lower.split(':')[0];
  const familyEntries = MODEL_FITNESS.filter(e => e.match.startsWith(family + ':'));
  if (familyEntries.length > 0 && !params) {
    const bestTier = Math.max(...familyEntries.map(e => TIER_RANK[e.tier] || 0));
    // Cap at "capable" since we don't know the actual size
    const cappedRank = Math.min(bestTier, TIER_RANK.capable!);
    const tierName = Object.entries(TIER_RANK).find(([, v]) => v === cappedRank)?.[0] || 'capable';
    return { tier: tierName, note: 'Depends on model size — pull a specific variant (e.g. :14b) for best results' };
  }
  // Rate by parameter count — works for any model family
  if (params) {
    if (params >= 30) return { tier: 'recommended', note: `${params}B parameters — large enough for reliable lab parsing` };
    if (params >= 14) return { tier: 'capable', note: `${params}B parameters — handles most reports` };
    if (params >= 7) return { tier: 'underpowered', note: `${params}B parameters — may struggle with complex reports` };
    return { tier: 'inadequate', note: `${params}B parameters — too small for reliable lab analysis` };
  }
  return null; // unknown model family
}

const TIER_RANK: Record<string, number> = { recommended: 4, capable: 3, underpowered: 2, inadequate: 1 };

export function getBestModel(modelDetails: readonly HardwareModel[], hardware: HardwareFit | null | undefined) {
  const candidates = modelDetails.map(m => {
    const fitness = assessFitness(m.name);
    const vram = hardware ? assessModel(m, hardware) : null;
    const fitsInVram = !vram || vram.tier === 'fits' || vram.tier === 'tight' || vram.tier === 'unknown';
    return { name: m.name, fitness, fitsInVram, rank: fitness ? TIER_RANK[fitness.tier] || 0 : 0 };
  });
  const fitting = candidates.filter(c => c.fitsInVram).sort((a, b) => b.rank - a.rank);
  return fitting.length > 0 ? fitting[0] : null;
}

// Known model catalog — approximate file sizes (Q4_K_M) for VRAM estimation.
// Used to suggest the best pullable model for a given VRAM budget.
// sizeGb = approximate file size at default quantization. VRAM ≈ sizeGb * 1.15
// quality = getbased-specific quality rank (higher = better for lab analysis).
//   Within the same fitness tier, quality determines which model to suggest.
//   Latest gen + best at structured JSON + medical knowledge = highest quality.
// ── UPDATE when new model generations launch (same cadence as OPENROUTER_RECOMMENDED in api.js)
//    Also update MODEL_FITNESS above.
const MODEL_CATALOG = [
  // Qwen 3.6 — newest dense generation
  { model: 'qwen3.6:27b',  sizeGb: 17,  tier: 'recommended', quality: 105 },
  // Qwen 3.5
  { model: 'qwen3.5:72b',  sizeGb: 43,  tier: 'recommended', quality: 100 },
  { model: 'qwen3.5:32b',  sizeGb: 20,  tier: 'recommended', quality: 95 },
  { model: 'qwen3.5:14b',  sizeGb: 9,   tier: 'recommended', quality: 90 },
  { model: 'qwen3.5:9b',   sizeGb: 6.6, tier: 'capable',     quality: 70 },
  { model: 'qwen3.5:4b',   sizeGb: 2.8, tier: 'underpowered', quality: 30 },
  // Qwen 2.5 — proven, slightly older
  { model: 'qwen2.5:72b',  sizeGb: 43,  tier: 'recommended', quality: 92 },
  { model: 'qwen2.5:32b',  sizeGb: 20,  tier: 'recommended', quality: 88 },
  { model: 'qwen2.5:14b',  sizeGb: 9,   tier: 'recommended', quality: 85 },
  { model: 'qwen2.5:7b',   sizeGb: 4.7, tier: 'capable',     quality: 60 },
  // Qwen 3
  { model: 'qwen3:30b',    sizeGb: 18,  tier: 'recommended', quality: 86 },
  { model: 'qwen3:14b',    sizeGb: 9,   tier: 'recommended', quality: 82 },
  { model: 'qwen3:8b',     sizeGb: 5,   tier: 'capable',     quality: 58 },
  // Llama
  { model: 'llama3.3:70b', sizeGb: 43,  tier: 'recommended', quality: 88 },
  { model: 'llama3.1:70b', sizeGb: 43,  tier: 'recommended', quality: 84 },
  { model: 'llama3.1:8b',  sizeGb: 4.7, tier: 'capable',     quality: 55 },
  // Gemma
  { model: 'gemma3:27b',   sizeGb: 17,  tier: 'recommended', quality: 83 },
  { model: 'gemma3:12b',   sizeGb: 8,   tier: 'recommended', quality: 78 },
  { model: 'gemma2:27b',   sizeGb: 16,  tier: 'recommended', quality: 76 },
  { model: 'gemma2:9b',    sizeGb: 5.4, tier: 'capable',     quality: 52 },
  // DeepSeek
  { model: 'deepseek-r1:70b', sizeGb: 43, tier: 'recommended', quality: 80 },
  { model: 'deepseek-r1:32b', sizeGb: 20, tier: 'recommended', quality: 75 },
  // Command R
  { model: 'command-r-plus',  sizeGb: 60, tier: 'recommended', quality: 72 },
  // Mistral
  { model: 'mistral-small',   sizeGb: 13, tier: 'capable',     quality: 50 },
];

// Returns a suggestion to pull a better model, or null if the user already has a recommended one
export function getUpgradeSuggestion(modelDetails: readonly HardwareModel[], hardware: HardwareFit | null | undefined) {
  const best = getBestModel(modelDetails, hardware);
  // Already has a recommended model that fits? No upgrade needed
  if (best && best.fitness && best.fitness.tier === 'recommended') return null;
  const vram = hardware?.gpu?.vram;
  if (!vram) return null;
  const isUnified = hardware?.gpu?.unified;
  const usable = isUnified ? vram * 0.75 : vram;
  // Find the best catalog model that fits and is better than what user has
  const bestRank = best ? TIER_RANK[best.fitness?.tier!] || 0 : 0;
  const candidates = MODEL_CATALOG
    .filter(c => {
      const vramNeeded = c.sizeGb * 1.15;
      const fits = vramNeeded <= usable;
      const betterTier = TIER_RANK[c.tier]! > bestRank;
      return fits && betterTier;
    })
    .sort((a, b) => {
      // Prefer higher tier, then higher quality within same tier
      const tierDiff = TIER_RANK[b.tier]! - TIER_RANK[a.tier]!;
      return tierDiff !== 0 ? tierDiff : b.quality - a.quality;
    });
  if (candidates.length === 0) return null;
  const pick = candidates[0]!;
  // Don't suggest a model the user already has installed
  const pickFamily = pick.model.split(':')[0]!;
  const pickSize = pick.model.split(':')[1] || '';
  if (modelDetails.some(m => m.name.startsWith(pickFamily) && m.name.includes(pickSize))) return null;
  // Build a helpful note
  const tierLabel = pick.tier === 'recommended' ? 'Recommended' : 'Capable';
  const note = vramNeededNote(pick, usable, tierLabel);
  return { model: pick.model, note };
}

function vramNeededNote(pick: typeof MODEL_CATALOG[number], usableVram: number, tierLabel: string) {
  const vramNeeded = (pick.sizeGb * 1.15).toFixed(0);
  const headroom = Math.round(((usableVram - pick.sizeGb * 1.15) / usableVram) * 100);
  if (pick.tier === 'recommended' && headroom > 30) {
    return `${tierLabel} for lab analysis. Uses ~${vramNeeded} GB — runs comfortably on your hardware.`;
  }
  if (pick.tier === 'recommended') {
    return `${tierLabel} for lab analysis. Uses ~${vramNeeded} GB — fits your VRAM with some headroom.`;
  }
  return `${tierLabel} — best option for your VRAM. Consider a cloud provider for complex reports.`;
}

// Kept for backward compat with tests
export function getModelSuggestions(hardware: HardwareFit | null | undefined) {
  const vram = hardware?.gpu?.vram;
  if (!vram) return [];
  const suggestion = getUpgradeSuggestion([], hardware);
  return suggestion ? [{ model: suggestion.model, why: suggestion.note }] : [];
}
