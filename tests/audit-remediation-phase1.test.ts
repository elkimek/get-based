// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { isAllowedProxyCallerOrigin } from '../lib/proxy-policy.js';
import { handleProfileShareRequest } from '../lib/profile-share-service.js';
import { eraseAllLocalAppData } from '../js/data-wipe.js';
import { maybeShowAnalyticsConsent, setAnalyticsEnabled } from '../js/utils.js';
import { isRecommendedModel, supportsVision } from '../js/api-models.js';
import { OPTIMAL_RANGES } from '../js/schema.js';
import { TIER1_BIOLOGY_SCORE_DEFINITIONS } from '../js/biology-score-tier1-definitions.js';
import { TIER2_BIOLOGY_SCORE_DEFINITIONS } from '../js/biology-score-tier2-definitions.js';

const originalIndexedDB = globalThis.indexedDB;
const originalCaches = globalThis.caches;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  document.body.innerHTML = '';
  document.head.querySelectorAll('script[src*="umami"]').forEach(el => el.remove());
  globalThis.indexedDB = originalIndexedDB;
  if (originalCaches === undefined) delete (globalThis as { caches?: CacheStorage }).caches;
  else globalThis.caches = originalCaches;
});

describe('Phase 1 audit remediation regressions', () => {
  it('blocks official cross-origin callers on self-hosted proxy and profile-share servers', async () => {
    expect(isAllowedProxyCallerOrigin(new Request('https://my-getbased.example.com/api/proxy', {
      headers: { Origin: 'https://app.getbased.health' },
    }))).toBe(false);
    expect(isAllowedProxyCallerOrigin(new Request('https://my-getbased.example.com/api/proxy', {
      headers: { Origin: 'https://my-getbased.example.com' },
    }))).toBe(true);
    expect(isAllowedProxyCallerOrigin(new Request('https://integrations.getbased.health/api/proxy', {
      headers: { Origin: 'https://app.getbased.health' },
    }))).toBe(true);

    const selfHostRes = await handleProfileShareRequest(new Request('https://my-share.example.com/api/share', {
      method: 'OPTIONS',
      headers: { Origin: 'https://app.getbased.health' },
    }), null);
    expect(selfHostRes.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('skips analytics consent banner on third-party self-hosted origins and disables Umami in-session', () => {
    vi.stubGlobal('location', { protocol: 'https:', hostname: 'my-getbased.vercel.app' });
    maybeShowAnalyticsConsent();
    expect(document.getElementById('analytics-consent-banner')).toBeNull();
    expect(localStorage.getItem('labcharts-analytics-consent-seen')).toBe('1');

    const script = document.createElement('script');
    script.src = 'https://umami-iota-olive.vercel.app/script.js';
    document.head.appendChild(script);
    const track = vi.fn();
    (globalThis as { umami?: { track: typeof track } }).umami = { track };

    expect(setAnalyticsEnabled(false)).toBe(true);
    expect(document.querySelector('script[src*="umami"]')).toBeNull();
    (globalThis as { umami?: { track: () => void } }).umami?.track();
    expect(track).not.toHaveBeenCalled();
  });

  it('erases residual getbased-*, nutrition/wearable view keys, transformers-cache, and evolu* IDBs', async () => {
    globalThis.indexedDB = new IDBFactory();
    localStorage.setItem('getbased-chat-controls', '1:abc');
    localStorage.setItem('getbased-hosted-demo-session', '1');
    localStorage.setItem('nutrition-history-range', '30d');
    localStorage.setItem('nutrition-history-view', 'list');
    localStorage.setItem('wearable-detail-range', '14d');
    localStorage.setItem('unrelated-keep', 'yes');

    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('evolu-legacy-test', 1);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => { req.result.close(); resolve(); };
    });

    const deleteCache = vi.fn<CacheStorage['delete']>(async () => true);
    globalThis.caches = ({
      keys: vi.fn(async () => ['labcharts-v1', 'transformers-cache', 'other-cache']),
      delete: deleteCache,
    } as unknown as CacheStorage);

    await eraseAllLocalAppData();

    expect(localStorage.getItem('getbased-chat-controls')).toBeNull();
    expect(localStorage.getItem('getbased-hosted-demo-session')).toBeNull();
    expect(localStorage.getItem('nutrition-history-range')).toBeNull();
    expect(localStorage.getItem('nutrition-history-view')).toBeNull();
    expect(localStorage.getItem('wearable-detail-range')).toBeNull();
    expect(localStorage.getItem('unrelated-keep')).toBe('yes');
    expect(deleteCache.mock.calls.map(([key]) => key).sort()).toEqual(['labcharts-v1', 'transformers-cache']);
    const remainingDbs = (await indexedDB.databases()).map(d => d.name);
    expect(remainingDbs).not.toContain('evolu-legacy-test');
  });

  it('includes vitamins.vitaminD3 in Biology Scores & OPTIMAL_RANGES and stores demo-female Vitamin D override in nmol/L', () => {
    const bone = TIER1_BIOLOGY_SCORE_DEFINITIONS.find(def => def.id === 'boneMineralSignal');
    const immune = TIER2_BIOLOGY_SCORE_DEFINITIONS.find(def => def.id === 'immuneCellBalance');
    expect(bone?.inputs.find(i => i.key === 'vitaminD')?.paths).toEqual(['vitamins.vitaminD', 'vitamins.vitaminD3']);
    expect(immune?.inputs.find(i => i.key === 'vitaminD')?.paths).toEqual(['vitamins.vitaminD', 'vitamins.vitaminD3']);
    expect(OPTIMAL_RANGES['vitamins.vitaminD3']).toEqual(OPTIMAL_RANGES['vitamins.vitaminD']);

    const demoFemale = JSON.parse(readFileSync('data/demo-female.json', 'utf8')) as {
      refOverrides?: Record<string, { low?: number; high?: number }>;
    };
    expect(demoFemale.refOverrides?.['vitamins.vitaminD']).toMatchObject({ low: 125, high: 200 });
  });

  it('supports multimodal Routstr Tinfoil vision, modern Local AI recommendations, and drops PPQ Private identifying header', () => {
    localStorage.setItem('labcharts-routstr-vision-models', JSON.stringify(['tinfoil-gemma4-31b', 'tinfoil-kimi-k2-6']));
    expect(supportsVision('routstr', 'tinfoil-gemma4-31b')).toBe(true);
    expect(supportsVision('routstr', 'tinfoil-kimi-k2-6')).toBe(true);
    expect(supportsVision('routstr', 'tinfoil-deepseek-v4-1-flash')).toBe(false);

    expect(isRecommendedModel('ollama', 'qwen4:32b')).toBe(true);
    expect(isRecommendedModel('ollama', 'gemma4:31b')).toBe(true);
    expect(isRecommendedModel('ollama', 'gpt-oss:120b')).toBe(true);
    expect(isRecommendedModel('ollama', 'qwen/qwen4-max')).toBe(false);

    const ppqSrc = readFileSync('js/api-ppq.ts', 'utf8');
    expect(ppqSrc).not.toContain('x-query-source');

    const uvSrc = readFileSync('js/sun-uvdata.ts', 'utf8');
    expect(uvSrc).toContain("if (cfg.mode === 'selfhost') return availableProviders([PROVIDERS.selfhost], ctx);");
  });
});
