// @vitest-environment jsdom
import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecommendationCatalog } from '../js/recommendations-runtime.js';
import { resolveCatalogSlotKey, slotMatchesMarkerStatus } from '../js/recommendations-runtime.js';
import { COUNTRY_TO_REGION } from '../js/recommendations-region.js';

const realCatalog = JSON.parse(
  fs.readFileSync('data/recommendations.json', 'utf8'),
) as RecommendationCatalog & { _stub?: boolean };

const owned = vi.hoisted(() => ({
  country: 'CZ',
}));

vi.mock('../js/profile.js', async original => ({
  ...(await original<Record<string, unknown>>()),
  getProfileLocation: () => ({ country: owned.country, zip: '' }),
}));

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('labcharts-show-product-recs', 'true');
  localStorage.setItem('labcharts-rec-disclosure', 'seen');
  owned.country = 'CZ';
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('recommendations directionality, region, security, and chat detection', () => {
  it('gates lab slot tiers by clinical direction while preserving inline genetics', async () => {
    vi.resetModules();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => realCatalog })));
    const rec = await import('../js/recommendations.js');
    await rec.loadCatalog();

    if (realCatalog._stub) return;

    // Low-only slots must not recommend iron/potassium/sodium supplementation when high
    expect(rec.getRecommendationSectionViewSync('iron.ferritin', { markerStatus: 'high' })).toBeNull();
    expect(rec.getRecommendationSectionViewSync('electrolytes.potassium', { markerStatus: 'high' })).toBeNull();
    expect(rec.getRecommendationSectionViewSync('electrolytes.sodium', { markerStatus: 'high' })).toBeNull();

    // Same slots render normally when low or in-range
    expect(rec.getRecommendationSectionViewSync('iron.ferritin', { markerStatus: 'low' })?.tiers.length).toBeGreaterThan(0);
    expect(rec.getRecommendationSectionViewSync('electrolytes.potassium', { markerStatus: 'low' })?.tiers.length).toBeGreaterThan(0);
    expect(rec.getRecommendationSectionViewSync('iron.ferritin', { markerStatus: 'normal' })?.normalNote).toBe(true);

    // High-only slots must not recommend glucose-lowering/LDL-lowering tips when low
    expect(rec.getRecommendationSectionViewSync('biochemistry.glucose', { markerStatus: 'low' })).toBeNull();
    expect(rec.getRecommendationSectionViewSync('lipids.ldl', { markerStatus: 'low' })).toBeNull();
    expect(rec.getRecommendationSectionViewSync('biochemistry.glucose', { markerStatus: 'high' })?.tiers.length).toBeGreaterThan(0);

    // Inline genetics still surface even when marker direction suppresses intervention tiers
    const withInlineSnp = rec.getRecommendationSectionViewSync('iron.ferritin', {
      markerStatus: 'high',
      inlineSNPs: [{ rsid: 'rs1800562', gene: 'HFE', variant: 'C282Y', genotype: 'AA', effect: 'strong', note: 'Iron overload risk' }],
    });
    expect(withInlineSnp?.genetics).toHaveLength(1);
    expect(withInlineSnp?.tiers).toHaveLength(0);

    // Specialty omega-3 index aliases resolve to fattyAcids.omega3Index
    expect(resolveCatalogSlotKey(realCatalog, 'biostarksFA.omega3Index')).toBe('fattyAcids.omega3Index');
    expect(resolveCatalogSlotKey(realCatalog, 'omegaquantFA.omega3Index')).toBe('fattyAcids.omega3Index');
    expect(rec.getRecommendationSectionViewSync('biostarksFA.omega3Index', { markerStatus: 'low' })?.tiers.length).toBeGreaterThan(0);
    expect(slotMatchesMarkerStatus({ directions: ['low'] }, 'high')).toBe(false);
    expect(slotMatchesMarkerStatus({ directions: ['low', 'high'] }, 'high')).toBe(true);
    expect(slotMatchesMarkerStatus({}, 'high')).toBe(true);
  });

  it('detects biomarker, stripped-warning form, and circadian lifestyle slots in chat', async () => {
    vi.resetModules();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => realCatalog })));
    const rec = await import('../js/recommendations.js');
    await rec.loadCatalog();

    if (realCatalog._stub) return;

    expect(rec.detectSupplementSlots('Your ApoB is elevated at 130 mg/dL.')).toEqual(['lipids.apoB']);
    expect(rec.detectSupplementSlots('Your ApoB is below range.')).toEqual([]);
    expect(rec.detectSupplementSlots('ApoB tracks atherogenic particles. Your ApoB is below range.')).toEqual([]);
    expect(rec.detectSupplementSlots('Your ferritin is elevated at 450 ng/mL.')).toEqual([]);
    expect(rec.detectSupplementSlots('Your ferritin is elevated at 450, and your vitamin D is low at 19.')).toEqual(['vitamins.vitaminD']);
    expect(rec.detectSupplementSlots('Your CK / creatine kinase is elevated after training.')).toEqual(['biochemistry.creatineKinase']);
    expect(rec.detectSupplementSlots('Your SHBG is high, consider boron or stinging nettle root.')).toEqual(['hormones.shbg']);
    expect(rec.detectSupplementSlots('Your estradiol is elevated, consider DIM.')).toEqual(['hormones.estradiol']);
    expect(rec.detectSupplementSlots('Your fasting glucose is 105 mg/dL, berberine may help.')).toEqual(['biochemistry.glucose']);
    expect(rec.detectSupplementSlots('Your morning sunlight and circadian rhythm are important for sleep.')).toEqual(['light.morningLight']);
    expect(rec.detectSupplementSlots('Everything looks great and normal today.')).toEqual([]);

    // Wearable trend slots must reference real catalog slots
    const trendSlots = rec.detectWearableTrendSlots({
      metrics: {
        hrv_rmssd: { rolling: { d7: 30 }, baselineP25: 45 },
        sleep_score: { rolling: { d7: 62 }, baseline: 78 },
      },
    });
    expect(trendSlots.map(t => t.slotKey)).toEqual(['electrolytes.magnesium', 'sleep.blackout']);
    for (const hit of trendSlots) {
      expect(realCatalog.slots[hit.slotKey]).toBeTruthy();
    }
  });

  it('enforces region filtering, specificity ordering, no-leak _pickRegional, and URL allowlist security', async () => {
    const products = await import('../js/recommendations-products.js');

    // Newly added EU member states map to EU
    for (const code of ['hr', 'ro', 'gr', 'si', 'bg', 'lt', 'lv', 'ee', 'lu', 'cy', 'mt']) {
      expect(COUNTRY_TO_REGION[code]).toBe('EU');
    }

    // _pickRegional must not leak a Czech URL to a US user
    expect(products._pickRegional({ CZ: 'https://shop.cz/item' }, 'US')).toBeNull();
    expect(products._pickRegional({ CZ: 'https://shop.cz/item', INTL: 'https://global.example/item' }, 'US')).toBe('https://global.example/item');

    // getProductsForSlot orders local CZ matches ahead of INTL fallbacks
    const syntheticCatalog = {
      vendors: {
        trusted: { name: 'Trusted', homepage: 'https://trusted.example' },
      },
      products: {
        'vitamins.vitaminD': [
          { name: 'Global Panel', regions: ['INTL'], url: 'https://trusted.example/global' },
          { name: 'Czech Panel', regions: ['CZ'], url: 'https://trusted.example/cz' },
        ],
        '_internal.emfMeters': [
          { key: 'us-only', name: 'US Meter', matchTypes: ['rf'], regions: ['US'], url: 'https://trusted.example/us' },
          { key: 'eu-meter', name: 'EU Meter', matchTypes: ['rf'], regions: ['EU'], url: 'https://trusted.example/eu' },
        ],
        'env.shieldingPaint': [
          { name: 'US Paint', vendorKey: 'trusted', regions: ['US'], url: 'https://trusted.example/us-paint' },
          { name: 'CZ Paint', vendorKey: 'trusted', regions: ['CZ'], url: 'https://trusted.example/cz-paint' },
        ],
        'poisoned.slot': [
          { name: 'Evil', regions: ['INTL'], url: 'https://attacker.invalid/phish' },
        ],
      },
    };

    expect(products.getProductsForSlot(syntheticCatalog, 'vitamins.vitaminD', 'CZ').map(p => p.name)).toEqual([
      'Czech Panel',
      'Global Panel',
    ]);
    expect(products.getEMFMeters(syntheticCatalog, ['rf'], 'CZ').map(p => p.key)).toEqual(['eu-meter']);
    expect(products.getEMFProductsForMitigations(syntheticCatalog, ['shielding paint (Yshield)'], 'CZ').map(p => p.name)).toEqual(['CZ Paint']);

    // Poisoned URLs inside catalog.products must NOT self-approve themselves
    const poisonedRow = products.getProductRowView(
      syntheticCatalog.products['poisoned.slot']![0]!,
      'INTL',
      'poisoned.slot',
      syntheticCatalog,
    );
    expect(poisonedRow.link).toBeNull();
    expect(products.buildProductRow(
      syntheticCatalog.products['poisoned.slot']![0]!,
      'INTL',
      'poisoned.slot',
      syntheticCatalog,
    )).not.toContain('attacker.invalid');

    // Explicitly non-affiliate products (affiliateUrl: null) must not receive utm_medium=affiliate
    const nonAffiliateRow = products.getProductRowView(
      { name: 'Plain Product', url: 'https://trusted.example/plain', affiliateUrl: null },
      'INTL',
      'vitamins.vitaminD',
      syntheticCatalog,
    );
    expect(nonAffiliateRow.link?.href).toBe('https://trusted.example/plain');
  });

  it('keeps real catalog invariants clean (directions, formRefs, vendors, HTTPS)', () => {
    if (realCatalog._stub) return;

    for (const [key, slot] of Object.entries(realCatalog.slots)) {
      if (!slot.card && !slot._internal) {
        expect(Array.isArray(slot.directions) && slot.directions.length > 0, `missing directions on ${key}`).toBe(true);
      }
      const forms = slot.forms || [];
      for (const formKey of Object.keys(slot.formRefs || {})) {
        expect(forms.includes(formKey), `orphan formRef ${formKey} on ${key}`).toBe(true);
      }
    }

    const raw = JSON.stringify(realCatalog);
    expect(raw).not.toContain('http://');
    expect(raw).not.toContain('28804100');
    expect(raw).not.toContain('27107876');
    expect(realCatalog.vendors?.gch).toBeUndefined();
    expect(realCatalog.vendors?.chroma?.coupon).toBeTruthy();
    expect(realCatalog.slots['diet.reflux']?.forms?.some(f => /betaine/i.test(f))).toBe(false);
    expect(realCatalog.slots['hormones.dheaS']?.forms?.some(f => /7-keto/i.test(f))).toBe(false);
    const vitDMaxi = realCatalog.products?.['vitamins.vitaminD']?.[0] as { url?: Record<string, string> } | undefined;
    expect(vitDMaxi?.url?.SK).toContain('/sk/');
  });

  it('skips dead chart Tips badges for opposite-direction markers unless genetic hints exist', async () => {
    vi.resetModules();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => realCatalog })));
    const rec = await import('../js/recommendations.js');
    const { state } = await import('../js/state.js');
    const { loadChartCardRecs } = await import('../js/chart-card-recs.js');
    await rec.loadCatalog();

    if (realCatalog._stub) return;

    state.markerRegistry = {
      iron_ferritin_high: { storageDotKey: 'iron.ferritin' },
      iron_ferritin_low: { storageDotKey: 'iron.ferritin' },
    } as unknown as typeof state.markerRegistry;
    state.importedData = { ...state.importedData, genetics: null } as typeof state.importedData;
    document.body.innerHTML = `
      <div class="chart-card chart-card-high"><span id="chart-rec-iron_ferritin_high"></span></div>
      <div class="chart-card chart-card-low"><span id="chart-rec-iron_ferritin_low"></span></div>
    `;
    localStorage.setItem('labcharts-rec-nudge-seen', '1');

    await loadChartCardRecs();
    expect(document.querySelector('#chart-rec-iron_ferritin_high .ctx-tips-badge')).toBeNull();
    expect(document.querySelector('#chart-rec-iron_ferritin_low .ctx-tips-badge')).not.toBeNull();

    // With a relevant HFE SNP, high-ferritin badge is preserved so genetic tips stay accessible
    (window as Window & { _snpTableCache?: unknown })._snpTableCache = {
      rs1800562: { markers: ['iron.ferritin'], genotypes: { AG: { effect: 'moderate' } } },
    };
    state.importedData = {
      ...state.importedData,
      genetics: { snps: { rs1800562: { gene: 'HFE', genotype: 'AG' } } },
    } as typeof state.importedData;

    await loadChartCardRecs();
    expect(document.querySelector('#chart-rec-iron_ferritin_high .ctx-tips-badge')).not.toBeNull();
  });
});
