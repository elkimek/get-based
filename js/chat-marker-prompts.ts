// chat-marker-prompts.js — marker and correlation prompts that open chat

import { state } from './state.js';
import { CONTEXT_SOURCE_IDS, getLabGroupContextSourceSlug, isContextSourceEnabled } from './context-source-registry.js';
import { getMarkerStorageDotKey } from './marker-placement.js';
import type { PlacementViewMarker } from './marker-placement.js';
import { MARKER_SCHEMA } from './marker-schema.js';
import { formatValue, getStatus, showNotification } from './utils.js';
import { getActiveData } from './data.js';
import { getEffectiveRangeForDate, getEffectiveRangeLabelForDate, getLatestValueIndex } from './marker-analysis.js';
import { openChatPanel } from './chat-panel.js';
import { createNewThread, ensureActiveThread, loadChatThreads, renameThread } from './chat-threads.js';
import { loadChatHistory, saveChatHistory } from './chat-history.js';
import { closeChatModalRuntime } from './chat-runtime.js';

interface MarkerPromptRange {min?:unknown;max?:unknown}
interface MarkerPromptReader {
 name?:unknown;unit?:unknown;values:unknown[];singlePoint?:unknown;singleDate?:unknown;singleDateLabel?:unknown;
 storageDotKey?:unknown;markerId?:unknown;nativeCategoryKey?:unknown;displayCategoryKey?:unknown;
 phaseLabels?:unknown[]|null;phaseRefRanges?:Array<MarkerPromptRange|null|undefined>|null;
 phaseDisplayLabels?:unknown[]|null;phaseCycleDays?:unknown[]|null;phaseSources?:unknown[]|null;
 contextRefRanges?:unknown[]|null;contextOptimalRanges?:unknown[]|null;optimalMin?:unknown;optimalMax?:unknown;rangePolicy?:unknown;
}
type PromptRangeReader=(marker:MarkerPromptReader,index:number)=>Omit<ReturnType<typeof getEffectiveRangeForDate>,'min'|'max'|'label'>&MarkerPromptRange&{label:unknown};
type PromptRangeLabelReader=(marker:MarkerPromptReader,index:number)=>unknown;
type PromptValueReader=(value:unknown)=>unknown;
function categoryContextGroup(categoryKey: string, category: { contextGroup?: unknown; group?: unknown; label?: unknown }) {
  const origin = Object.hasOwn(MARKER_SCHEMA, categoryKey) ? MARKER_SCHEMA[categoryKey]! : category;
  return String('contextGroup' in origin && origin.contextGroup || origin.group || origin.label || '').trim() || null;
}
function isMarkerGroupInAIContext(groupName: unknown) {
  const slug = getLabGroupContextSourceSlug(groupName);
  if (!slug) return true;
  const group = String(groupName || '').replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
  return isContextSourceEnabled(slug, {
    defaultValue: true,
    legacyKey: group ? `labcharts-ai-ctx-${group}` : null,
  });
}
function markerContextGroup(markerId: unknown, marker: MarkerPromptReader, data: ReturnType<typeof getActiveData>): string | null {
  const dotKey = getMarkerStorageDotKey(marker as unknown as PlacementViewMarker, typeof markerId === 'string' ? markerId : undefined);
  const categories = (data?.categories && typeof data.categories === 'object' ? data.categories : null) as Record<string, { contextGroup?: unknown; group?: unknown; label?: unknown; markers?: Record<string, unknown> }> | null;
  if (dotKey) {
    const categoryKey = dotKey.split('.')[0]!;
    const category = (categories && Object.hasOwn(categories, categoryKey) ? categories[categoryKey] : undefined)
      || (Object.hasOwn(MARKER_SCHEMA, categoryKey) ? MARKER_SCHEMA[categoryKey] : undefined);
    if (category) return categoryContextGroup(categoryKey, category);
  }
  if (categories) {
    for (const [categoryKey, category] of Object.entries(categories)) {
      if (category?.markers && Object.values(category.markers).includes(marker)) {
        return categoryContextGroup(categoryKey, category);
      }
    }
  }
  return null;
}
function findProjectedMarker(projected: ReturnType<typeof getActiveData>, markerId: unknown, dotKey: string | null, registered: MarkerPromptReader): MarkerPromptReader | null {
  const categories = projected?.categories;
  if (!categories || typeof categories !== 'object') return null;
  for (const [categoryKey, category] of Object.entries(categories)) {
    for (const [key, candidate] of Object.entries(category?.markers || {})) {
      const candidateKey = getMarkerStorageDotKey(candidate as unknown as PlacementViewMarker, `${categoryKey}_${key}`);
      if (dotKey && candidateKey === dotKey) return candidate as unknown as MarkerPromptReader;
      if (typeof markerId === 'string' && `${categoryKey}_${key}` === markerId) return candidate as unknown as MarkerPromptReader;
      if (candidate === registered) return candidate as unknown as MarkerPromptReader;
    }
  }
  return null;
}
async function openSourcePrompt(prompt:string, threadName:unknown, { closeModal = false, canOpen = () => true }: {closeModal?:unknown;canOpen?:()=>unknown} = {}) {
  const profile = state.currentProfile;
  if (!canOpen()) return;
  if (closeModal) closeChatModalRuntime();
  const threadsLoaded = await loadChatThreads();
  if (threadsLoaded === false || state.currentProfile !== profile || !canOpen()) return;
  if (state.chatThreads.length) {
    ensureActiveThread();
    await loadChatHistory();
    if (state.currentProfile !== profile || !canOpen()) return;
    if (state.chatHistory.length > 0) {
      await saveChatHistory();
      if (state.currentProfile !== profile || !canOpen()) return;
      createNewThread();
    }
  } else ensureActiveThread();
  (renameThread as (id:Parameters<typeof renameThread>[0], name:unknown)=>ReturnType<typeof renameThread>)(state.currentThreadId, threadName);
  await openChatPanel(prompt, { canOpen: () => Boolean(canOpen()) });
}

async function runAskAIAboutMarker(markerId:unknown) {
  const registered = (state.markerRegistry as Record<PropertyKey,unknown>)[markerId as PropertyKey] as MarkerPromptReader|null|undefined;
  if (!registered) return;
  if (!isContextSourceEnabled(CONTEXT_SOURCE_IDS.LAB_MARKERS)) { showNotification('Enable Blood marker results in AI Context.', 'info'); return; }
  const profile = state.currentProfile;
  const rawData = getActiveData();
  const hasCategories = Boolean(rawData?.categories && typeof rawData.categories === 'object');
  const dotKey = getMarkerStorageDotKey(registered as unknown as PlacementViewMarker, typeof markerId === 'string' ? markerId : undefined);
  const includeCyclePhase = isContextSourceEnabled(CONTEXT_SOURCE_IDS.INSIGHT_CARDS);
  const group = markerContextGroup(markerId, registered, rawData);
  let data = rawData;
  let marker: MarkerPromptReader = registered;
  const disclosedDates: string[] = [];
  let createDisclosure: (() => ReturnType<typeof import('./lab-context-disclosure.js').createLabContextDisclosure>) | null = null;
  if (hasCategories) {
    const mod = await import('./lab-context-disclosure.js');
    if (state.currentProfile !== profile) return;
    if (!isContextSourceEnabled(CONTEXT_SOURCE_IDS.LAB_MARKERS)) { showNotification('Enable Blood marker results in AI Context.', 'info'); return; }
    createDisclosure = mod.createLabContextDisclosure;
    const disclosure = createDisclosure();
    data = disclosure.project(getActiveData());
    const projected = findProjectedMarker(data, markerId, dotKey, registered);
    if (!projected) { showNotification('Enable this marker group in AI Context.', 'info'); return; }
    const hadRawValues = Array.isArray(registered.values) && registered.values.some(v => v !== null && v !== undefined);
    const hasProjectedValues = Array.isArray(projected.values) && projected.values.some(v => v !== null && v !== undefined);
    if (hadRawValues && !hasProjectedValues) { showNotification('Enable the required marker groups in AI Context.', 'info'); return; }
    marker = includeCyclePhase ? projected : { ...projected, phaseLabels: null, phaseRefRanges: null, phaseDisplayLabels: null, phaseCycleDays: null, phaseSources: null };
    const valueDates = marker.singlePoint ? [String(marker.singleDate || '')] : (data.dates || []);
    marker.values.forEach((v, i) => { if (v !== null && v !== undefined && valueDates[i]) disclosedDates.push(valueDates[i]!); });
  } else {
    if (group && !isMarkerGroupInAIContext(group)) { showNotification('Enable this marker group in AI Context.', 'info'); return; }
    marker = includeCyclePhase ? registered : { ...registered, phaseLabels: null, phaseRefRanges: null, phaseDisplayLabels: null, phaseCycleDays: null, phaseSources: null };
  }
  const hasPhaseMetadata = includeCyclePhase && Boolean(marker.phaseLabels?.some(Boolean));
  const dates = marker.singlePoint ? [marker.singleDateLabel || 'N/A'] : data.dates;
  const valuesText = marker.values
    .map((v, i) => {
      if (v === null) return null;
      let text = `${dates[i]}: ${(formatValue as PromptValueReader)(v)} ${marker.unit}`;
      if (includeCyclePhase && marker.phaseLabels && marker.phaseLabels[i] && marker.phaseRefRanges?.[i]) {
        const pr = marker.phaseRefRanges[i] as MarkerPromptRange;
        const phaseLabel = marker.phaseDisplayLabels?.[i] || marker.phaseLabels[i];
        const cycleDay = marker.phaseCycleDays?.[i];
        const source = marker.phaseSources?.[i] === 'recorded' ? 'recorded' : 'predicted';
        text += ` (${phaseLabel} phase${cycleDay ? `, cycle day ${cycleDay}` : ''}, ${source}; ref ${(formatValue as PromptValueReader)(pr.min)}\u2013${(formatValue as PromptValueReader)(pr.max)})`;
      } else if (marker.contextRefRanges?.[i] || marker.contextOptimalRanges?.[i]) {
        const cr = (getEffectiveRangeForDate as PromptRangeReader)(marker, i);
        const label = (getEffectiveRangeLabelForDate as PromptRangeLabelReader)(marker, i);
        const rangeText = cr.min != null || cr.max != null
          ? `${cr.min != null ? (formatValue as PromptValueReader)(cr.min) : '–'}\u2013${cr.max != null ? (formatValue as PromptValueReader)(cr.max) : '–'}`
          : 'not set';
        text += ` (${label}: ${rangeText})`;
      }
      return text;
    })
    .filter(Boolean).join(', ');
  const latestIdx = (getLatestValueIndex as (values:unknown[])=>ReturnType<typeof getLatestValueIndex>)(marker.values);
  const lr = (getEffectiveRangeForDate as PromptRangeReader)(marker, latestIdx);
  const latestRangeLabel = (getEffectiveRangeLabelForDate as PromptRangeLabelReader)(marker, latestIdx);
  const status = latestIdx !== -1
    ? (lr.min != null || lr.max != null ? (getStatus as (value:unknown,min:unknown,max:unknown)=>ReturnType<typeof getStatus>)(marker.values[latestIdx], lr.min, lr.max) : 'unrated')
    : 'no data';
  const latestRangeText = lr.min != null || lr.max != null
    ? `${lr.min != null ? lr.min : '–'}\u2013${lr.max != null ? lr.max : '–'} ${marker.unit}`
    : 'not set';
  let prompt = `Tell me about my ${marker.name} results. Values: ${valuesText}. ${latestRangeLabel}: ${latestRangeText}${marker.optimalMin != null && !marker.contextOptimalRanges?.[latestIdx] && latestRangeLabel !== 'Optimal' ? `. Optimal range: ${marker.optimalMin}\u2013${marker.optimalMax}` : ''}. Current status: ${status}.`;
  if (hasPhaseMetadata) prompt += ' Note: reference ranges shown are phase-specific for the menstrual cycle.';
  if (marker.rangePolicy === 'guidance') prompt += ' Note: the displayed band is guidance, not a diagnostic interval; use a report-provided laboratory range when available.';
  const nonNull = marker.values.filter(v => v !== null);
  if (nonNull.length >= 2) {
    const prev = nonNull[nonNull.length - 2] as number;
    const last = nonNull[nonNull.length - 1] as number;
    if (prev !== 0) {
      const pctChange = ((last - prev) / prev * 100).toFixed(1);
      const dir = last > prev ? 'up' : last < prev ? 'down' : 'stable';
      prompt += ` Trend: ${dir} ${Math.abs(parseFloat(pctChange))}% from previous.`;
    }
  }
  prompt += ' What matters most, what does this mean, and should I be concerned? Lead with the main takeaway and keep range comparisons brief unless a different threshold changes the interpretation.';
  const canOpen = () => {
    if (!isContextSourceEnabled(CONTEXT_SOURCE_IDS.LAB_MARKERS)) return false;
    if (hasPhaseMetadata && !isContextSourceEnabled(CONTEXT_SOURCE_IDS.INSIGHT_CARDS)) return false;
    if (hasCategories && createDisclosure) {
      const latestDisclosure = createDisclosure();
      const latestProjected = latestDisclosure.project(getActiveData());
      const latestMarker = findProjectedMarker(latestProjected, markerId, dotKey, registered);
      if (!latestMarker) return false;
      const latestDates = latestMarker.singlePoint ? [String(latestMarker.singleDate || '')] : (latestProjected.dates || []);
      return disclosedDates.every(date => {
        const idx = latestDates.indexOf(date);
        return idx !== -1 && latestMarker.values[idx] !== null && latestMarker.values[idx] !== undefined;
      });
    }
    return !group || isMarkerGroupInAIContext(group);
  };
  await openSourcePrompt(prompt, marker.name, { closeModal: true, canOpen });
}

export function askAIAboutMarker(markerId:unknown) {
  void runAskAIAboutMarker(markerId);
}

function correlationSourcesAllowed(includeTherapies:unknown) {
  return isContextSourceEnabled(CONTEXT_SOURCE_IDS.LAB_MARKERS)
    && (!includeTherapies || isContextSourceEnabled(CONTEXT_SOURCE_IDS.SUPPLEMENTS_MEDS));
}

export async function askAIAboutCorrelations() {
  if (state.selectedCorrelationMarkers.length < 1) return;
  if (!correlationSourcesAllowed(state.selectedCorrelationSupplements.length > 0)) { showNotification('Enable selected sources in AI Context.', 'info'); return; }
  const profile = state.currentProfile;
  const [{ prepareCorrelationSelection, therapyCorrelationPrompt }, { createLabContextDisclosure }] = await Promise.all([
    import('./therapy-correlations.js'),
    import('./lab-context-disclosure.js'),
  ]);
  if (profile !== state.currentProfile) return;
  const includeTherapies = state.selectedCorrelationSupplements.length > 0;
  const canOpen = () => correlationSourcesAllowed(includeTherapies);
  if (!canOpen()) { showNotification('Enable selected sources in AI Context.', 'info'); return; }
  const disclosure = createLabContextDisclosure();
  const disclosedData = disclosure.project(getActiveData());
  const disclosedImported = {
    ...state.importedData,
    entries: disclosure.entries(state.importedData.entries || []),
    supplements: includeTherapies ? (state.importedData.supplements || []) : [],
  };
  const selection = prepareCorrelationSelection(disclosedData, disclosedImported, state.selectedCorrelationMarkers, state.selectedCorrelationSupplements, 0, state.correlationView);
  if (selection.rangeError || !(selection.comparisons.length || selection.markerPairs.length)) return;
  const prompt = therapyCorrelationPrompt(selection);
  if (!prompt) { showNotification('Too much data for AI. Select fewer items or a shorter date range.', 'info'); return; }
  void openSourcePrompt(prompt, 'Biomarker and dose exploration', { canOpen });
}
