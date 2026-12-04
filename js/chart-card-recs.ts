// chart-card-recs.js - Recommendation badges for marker chart cards

import { showNotification } from './utils.js';
import { showDetailModal } from './marker-detail-modal.js';
import {
  isRecommendationsProductRecsEnabled,
  loadRecommendationsCatalogRuntime,
  resolveCatalogSlotKey,
} from './recommendations-runtime.js';
import { state } from './state.js';
import { getMarkerStorageDotKey } from './marker-placement.js';

export async function loadChartCardRecs() {
  if (!isRecommendationsProductRecsEnabled()) return;
  const catalog = await loadRecommendationsCatalogRuntime() as {slots?:Record<string, unknown>}|null|undefined;
  if (!catalog || !catalog.slots) return;

  const els = document.querySelectorAll('[id^="chart-rec-"]');
  for (const el of els) {
    if (el.children.length > 0) continue;
    const id = el.id.replace('chart-rec-', '');
    const rawSlotKey = getMarkerStorageDotKey(state.markerRegistry[id], id);
    if (!rawSlotKey) continue;
    const slotKey = resolveCatalogSlotKey(catalog as Parameters<typeof resolveCatalogSlotKey>[0], rawSlotKey);
    const slot = catalog.slots[slotKey];
    if (!slot) continue;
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
