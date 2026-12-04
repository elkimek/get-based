// chart-card-recs.js - Recommendation badges for marker chart cards

import { showNotification } from './utils.js';
import { showDetailModal } from './marker-detail-modal.js';
import {
  getRecommendationModuleFunction,
  getRecommendationsSnpTable,
  isRecommendationsProductRecsEnabled,
  loadRecommendationsCatalogRuntime,
  resolveCatalogSlotKey,
  slotMatchesMarkerStatus,
  type RecommendationCatalog,
  type RecommendationCatalogSlot,
} from './recommendations-runtime.js';
import { state } from './state.js';
import { getMarkerStorageDotKey } from './marker-placement.js';

function readChartCardStatus(el: Element): string | undefined {
  const card = el.closest('.chart-card');
  if (!card) return undefined;
  for (const status of ['low', 'high', 'normal', 'missing'] as const) {
    if (card.classList.contains(`chart-card-${status}`)) return status;
  }
  return undefined;
}

function markerHasGeneticTips(rawSlotKey: string, slotKey: string): boolean {
  const buildDNAHints = getRecommendationModuleFunction('buildDNAHints');
  if (typeof buildDNAHints === 'function') {
    const hints = buildDNAHints(slotKey);
    if (Array.isArray(hints) && hints.length > 0) return true;
  }
  const genetics = state.importedData?.genetics as { snps?: Record<string, { genotype?: string | null }> } | null | undefined;
  const snpTable = genetics?.snps ? getRecommendationsSnpTable() as Record<string, { markers?: string[]; genotypes?: Record<string, { effect?: string }> }> | null : null;
  if (!genetics?.snps || !snpTable) return false;
  for (const [rsid, stored] of Object.entries(genetics.snps)) {
    const entry = snpTable[rsid];
    if (!entry?.markers || !stored?.genotype) continue;
    if (!entry.markers.includes(rawSlotKey) && !entry.markers.includes(slotKey)) continue;
    const rev = stored.genotype.length === 2 ? stored.genotype[1]! + stored.genotype[0]! : stored.genotype;
    const info = entry.genotypes?.[stored.genotype] || entry.genotypes?.[rev];
    if (!info || info.effect !== 'none') return true;
  }
  return false;
}

export async function loadChartCardRecs() {
  if (!isRecommendationsProductRecsEnabled()) return;
  const catalog = await loadRecommendationsCatalogRuntime() as RecommendationCatalog | null | undefined;
  if (!catalog || !catalog.slots) return;

  const els = document.querySelectorAll('[id^="chart-rec-"]');
  for (const el of els) {
    if (el.children.length > 0) continue;
    const id = el.id.replace('chart-rec-', '');
    const rawSlotKey = getMarkerStorageDotKey(state.markerRegistry[id], id);
    if (!rawSlotKey) continue;
    const slotKey = resolveCatalogSlotKey(catalog, rawSlotKey);
    const slot = catalog.slots[slotKey] as RecommendationCatalogSlot | undefined;
    if (!slot) continue;
    const markerStatus = readChartCardStatus(el);
    if (!slotMatchesMarkerStatus(slot, markerStatus) && !markerHasGeneticTips(rawSlotKey, slotKey)) continue;
    const badge = document.createElement('button');
    badge.type = 'button';
    badge.className = 'ctx-tips-badge';
    badge.textContent = 'Tips';
    badge.title = 'Context and options';
    badge.setAttribute('aria-label', `Open general-information tips for ${id.replaceAll('_', ' ')}`);
    badge.onclick = e => {
      e.stopPropagation();
      showDetailModal(id, { scrollToRec: true });
    };
    el.appendChild(badge);
  }

  // One-time nudge (must query after badges are added)
  const recLinks = document.querySelectorAll('[id^="chart-rec-"] .ctx-tips-badge');
  const modalOpen = !!document.querySelector('.modal-overlay.show');
  if (recLinks.length > 0 && !modalOpen && !localStorage.getItem('labcharts-rec-nudge-seen')) {
    localStorage.setItem('labcharts-rec-nudge-seen', '1');
    showNotification(`${recLinks.length} marker${recLinks.length > 1 ? 's have' : ' has'} optional tips \u2014 look for the Tips badge on your chart cards`, 'info');
  }
}
