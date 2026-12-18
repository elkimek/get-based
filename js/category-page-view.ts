import {categoryLiteral} from './category-presentation.js';
import type {CategoryPageBodyView,CategoryGapSectionView,CategorySubgroupBarView,CategoryChartSectionView} from './category-page-presentation.js';
import { renderCategoryPagePresentation,renderCategoryPageBody,setPendingCategoryBodyLayout } from './category-page-presentation.js';
import type { CategoryPageData, CategoryPageCategory, CategoryPageMarker, CategoryPageEntries, CategoryPageDelegateRoot } from '../types/category-page-view.js';
// category-page-view.js — category route orchestration and view-mode switching

import { state } from './state.js';
import { orderedMarkerEntries } from './lab-ordering-view.js';
import { escapeHTML, getStatus, safeMarkerId } from './utils.js';
import {
  getActiveData,
  filterDatesByRange,
  destroyAllCharts,
  projectDateRangeFilter,
  projectChartLayersDropdown,
} from './data.js';
import { getEffectiveRangeForDate, getLatestValueIndex } from './marker-analysis.js';
import { createLineChart } from './health-data-loader.js';
import { loadChartCardRecs } from './chart-card-recs.js';
import { getCategoryGlyphCode } from './category-glyphs.js';
import { getCategoryPageCatalogSlots, primeCategoryPageCatalogCache, renameCategoryFromCategoryPageRuntime, registerCategoryPageBody, setCategoryViewMode } from './category-page-runtime.js';
import {
  projectCategoryChartCard,
  projectCategoryTable,
  projectCategoryHeatmap,
  projectCategoryFattyAcids,
  renderFattyAcidsCharts,
} from './category-view-renderers.js';

const categoryPageActionDelegateRoots = new WeakSet<CategoryPageDelegateRoot>();
const selectedCategorySubgroups = new Map<string, string>();
const CALCULATED_RATIO_SUBGROUPS: ReadonlyArray<{readonly id: string; readonly label: string; readonly keys: ReadonlySet<string>}> = [
  { id: 'endocrine', label: 'Hormones & Endocrine', keys: new Set(['testosteroneEstradiolRatio', 'lhFshRatio', 'progesteroneEstradiolRatio', 'testosteroneLhRatio', 'testosteroneCortisolRatio', 'dheaSCortisolRatio', 'testosteroneDhtRatio', 'ft3ft4Ratio']) },
  { id: 'metabolic', label: 'Lipids & Metabolic', keys: new Set(['tgHdlRatio', 'ldlHdlRatio', 'apoBapoAIRatio', 'cholHdlRatio', 'atherogenicIndexPlasma', 'tygIndex', 'crpHdlRatio']) },
  { id: 'immune', label: 'Immune & Inflammation', keys: new Set(['nlr', 'plr', 'mlr', 'lmr', 'systemicImmuneInflammationIndex', 'cd4Cd8Ratio']) },
  { id: 'organ', label: 'Organ & Blood', keys: new Set(['estimatedWholeBloodViscosity', 'deRitisRatio', 'fib4Index', 'albuminGlobulinRatio', 'bunCreatRatio', 'anionGap', 'freeWaterDeficit', 'copperZincRatio']) },
  { id: 'aging', label: 'Biological Age', keys: new Set(['biologicalAge', 'phenoAge', 'bortzAge']) },
];

function resolveRatioSubgroupId(markerKey: string): string {
  for (const group of CALCULATED_RATIO_SUBGROUPS) {
    if (group.keys.has(markerKey)) return group.id;
  }
  return 'other';
}

function buildCategorySubgroups(categoryKey: string, withData: Array<[string, CategoryPageMarker & {values: unknown[]}]>) {
  if (categoryKey !== 'calculatedRatios') return null;
  const buckets = new Map<string, Array<[string, CategoryPageMarker & {values: unknown[]}]>>();
  for (const entry of withData) {
    const id = resolveRatioSubgroupId(entry[0]);
    const list = buckets.get(id);
    if (list) list.push(entry);
    else buckets.set(id, [entry]);
  }
  const ordered = [
    ...CALCULATED_RATIO_SUBGROUPS.map(g => ({ id: g.id, label: g.label, entries: buckets.get(g.id) || [] })),
    ...(buckets.has('other') ? [{ id: 'other', label: 'Other', entries: buckets.get('other')! }] : []),
  ].filter(g => g.entries.length > 0);
  if (ordered.length < 2) return null;
  const saved = selectedCategorySubgroups.get(categoryKey) || 'all';
  const activeGroup = saved !== 'all' && ordered.some(g => g.id === saved) ? saved : 'all';
  const bar: CategorySubgroupBarView = {
    categoryKey,
    tabs: [
      { id: 'all', label: 'All', count: withData.length, active: activeGroup === 'all' },
      ...ordered.map(g => ({ id: g.id, label: g.label, count: g.entries.length, active: activeGroup === g.id })),
    ],
  };
  return { activeGroup, ordered, bar };
}

function projectCategoryChartsPayload(
  categoryKey: string,
  allEntries: CategoryPageEntries,
  entries: Array<[string, CategoryPageMarker & {values: unknown[]}]>,
  data: CategoryPageData,
) {
  const sg = buildCategorySubgroups(categoryKey, entries);
  const withData = sg && sg.activeGroup !== 'all' ? entries.filter(([key]) => resolveRatioSubgroupId(key) === sg.activeGroup) : entries;
  const gapEntries = sg && sg.activeGroup !== 'all' ? allEntries.filter(([key]) => resolveRatioSubgroupId(key) === sg.activeGroup) : allEntries;
  const cards: NonNullable<ReturnType<typeof projectCategoryChartCard>>[] = [];
  const cardByKey = new Map<string, NonNullable<ReturnType<typeof projectCategoryChartCard>>>();
  for (const [key, marker] of withData) {
    if (!safeMarkerId(key)) continue;
    const card = projectCategoryChartCard(categoryKey + '_' + key, marker, data.dateLabels, data.dates);
    if (card) { cards.push(card); cardByKey.set(key, card); }
  }
  const sections: CategoryChartSectionView[] | null = sg && sg.activeGroup === 'all'
    ? sg.ordered.map(g => {
      const gc = g.entries.flatMap(([k]) => { const c = cardByKey.get(k); return c ? [c] : []; });
      return { id: g.id, heading: g.label, count: gc.length, cards: gc };
    }).filter(s => s.cards.length > 0)
    : null;
  return { sg, visible: withData, gapEntries, cards, sections };
}

function filterCategoryBySubgroup(cat: CategoryPageCategory, activeGroup: string): CategoryPageCategory {
  const markers: Record<string, CategoryPageMarker> = {};
  for (const [key, marker] of Object.entries(cat.markers)) {
    if (marker.hidden) continue;
    if (activeGroup === 'all' || resolveRatioSubgroupId(key) === activeGroup) markers[key] = marker;
  }
  return { ...cat, markers };
}


export {configureCategoryPageViewDeps} from './category-page-runtime.js';

const CATEGORY_PAGE_ACTION_ATTR = 'data-category-page-action';
const CATEGORY_PAGE_ACTION_SELECTOR = `[${CATEGORY_PAGE_ACTION_ATTR}]`;

function closestCategoryPageAction(target:{closest?:unknown}|null|undefined) {
  return (
    target && typeof target.closest === 'function'
      ? (target.closest as (selector:string)=>HTMLElement|null)(CATEGORY_PAGE_ACTION_SELECTOR)
      : null
  );
}

function handleCategoryPageActionClick(event:Event) {
  const actionEl = closestCategoryPageAction(event.target as {closest?:unknown}|null);
  if (!actionEl) return;
  const action = actionEl.getAttribute(CATEGORY_PAGE_ACTION_ATTR);
  const categoryKey = actionEl.dataset.categoryPageCategory || '';
  if (!safeMarkerId(categoryKey)) return;
  if (action === 'rename-category') {
    renameCategoryFromCategoryPageRuntime(categoryKey);
  } else if (action === 'switch-view') {
    const view = actionEl.dataset.categoryPageView || '';
    if (view !== 'charts' && view !== 'table' && view !== 'heatmap') return;
    switchView(view, categoryKey, actionEl);
  } else if (action === 'filter-group') {
    const groupId = actionEl.dataset.categoryPageGroup || 'all';
    if (!safeMarkerId(groupId)) return;
    selectedCategorySubgroups.set(categoryKey, groupId);
    const activeBtn = document.querySelector('.view-toggle .view-btn[role="tab"].active') || document.querySelector('.view-toggle .view-btn[role="tab"]');
    if (activeBtn) {
      switchView(state.categoryView || 'charts', categoryKey, activeBtn);
      const nextPill = document.querySelector<HTMLElement>(`[data-category-page-action="filter-group"][data-category-page-group="${groupId}"]`);
      nextPill?.focus?.();
    }
  } else {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
}

function handleCategoryPageActionKeydown(event:KeyboardEvent) {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const actionEl = closestCategoryPageAction(event.target as {closest?:unknown}|null);
  if (!actionEl || actionEl.getAttribute('role') !== 'button') return;
  if ((event.target as {closest?:(selector:string)=>unknown}|null)?.closest?.('button, a, input, textarea, select')) return;
  handleCategoryPageActionClick(event);
}

export function installCategoryPageActionDelegates(root: CategoryPageDelegateRoot | null = typeof document !== 'undefined' ? document : null) {
  if (!root || categoryPageActionDelegateRoots.has(root)) return;
  categoryPageActionDelegateRoots.add(root);
  root.addEventListener('click', handleCategoryPageActionClick);
  root.addEventListener('keydown', handleCategoryPageActionKeydown);
}

if (typeof document !== 'undefined') installCategoryPageActionDelegates();

function markerHasData(m:CategoryPageMarker|null|undefined) { return m!.values?.some(v => v !== null && v !== undefined) ?? false; }

function selectedRangeLabel() {
  return state.dateRangeFilter === '3m' ? 'the last 3 months'
    : state.dateRangeFilter === '6m' ? 'the last 6 months'
    : state.dateRangeFilter === '1y' ? 'the last year'
    : 'all time';
}

function projectNoResultsInRange(cat:CategoryPageCategory,categoryKey:string):CategoryPageBodyView {
 return {kind:'outside-range',view:{glyph:{code:`${getCategoryGlyphCode(categoryKey,cat.label)}`,large:true},label:categoryLiteral(selectedRangeLabel())}};
}
function projectMarkerDataGapSections(allEntries:CategoryPageEntries,rawCat:CategoryPageCategory|null|undefined,categoryKey:string):readonly CategoryGapSectionView[]{
 const withoutVisibleData=allEntries.filter(([,marker])=>!markerHasData(marker));
 if(!withoutVisibleData.length)return [];
 const outsideRange:CategoryPageEntries=[],neverRecorded:CategoryPageEntries=[];
 for(const entry of withoutVisibleData){const [key]=entry;if(state.dateRangeFilter!=='all'&&markerHasData(rawCat?.markers?.[key]))outsideRange.push(entry);else neverRecorded.push(entry);}
 const sections:CategoryGapSectionView[]=[];
 const section=(entries:CategoryPageEntries,heading:string,suffix:string)=>{
  if(!entries.length)return;
  const markers=[];
  for(const [key,marker]of entries){if(!safeMarkerId(key))continue;const id=categoryKey+'_'+key;
   const accessibleName=categoryLiteral(marker.name),name=categoryLiteral(marker.name);markers.push({id,accessibleName,name,suffix});}
  sections.push({heading,markers});
 };
 section(outsideRange,`Results outside ${selectedRangeLabel()}`,'view history');section(neverRecorded,'No data yet','+ add value');return sections;
}

function sortCategoryChartEntries(entries:CategoryPageEntries, categoryKey:string) {
  const preserved = state._preserveCategoryCardOrder as {categoryKey?:unknown;markerKeys?:unknown}|null|undefined;
  if (preserved?.categoryKey === categoryKey && Array.isArray(preserved.markerKeys)) {
    const order = new Map(preserved.markerKeys.map((key, index) => [key, index]));
    entries.sort(([ka], [kb]) => (order.get(ka) ?? Number.MAX_SAFE_INTEGER) - (order.get(kb) ?? Number.MAX_SAFE_INTEGER));
    delete state._preserveCategoryCardOrder;
    entries.splice(0, entries.length, ...orderedMarkerEntries(entries, categoryKey, state.importedData?.labOrdering));
    return;
  }
  delete state._preserveCategoryCardOrder;

  // Default category landing sort: markers with catalog slots first, then
  // by status (out-of-range before normal).
  const catalogSlots = getCategoryPageCatalogSlots() as Record<string,unknown>|null|undefined;
  const hasSlot = (k:string) => catalogSlots?.[categoryKey + '.' + k] ? 0 : 1;
  const statusOrder: Record<string,number> = { high: 0, low: 0, normal: 1, unrated: 2, missing: 3 };
  entries.sort(([ka, a], [kb, b]) => {
    const slotDiff = hasSlot(ka) - hasSlot(kb);
    if (slotDiff !== 0) return slotDiff;
    const ai = (getLatestValueIndex as (values:unknown)=>number)(a.values), bi = (getLatestValueIndex as (values:unknown)=>number)(b.values);
    const ar = ai !== -1 ? (getEffectiveRangeForDate as (marker:unknown,index:number)=>{min:unknown;max:unknown})(a, ai) : { min: null, max: null };
    const br = bi !== -1 ? (getEffectiveRangeForDate as (marker:unknown,index:number)=>{min:unknown;max:unknown})(b, bi) : { min: null, max: null };
    const as = ai === -1 ? 'missing' : (ar.min == null && ar.max == null) ? 'unrated' : (getStatus as (value:unknown,min:unknown,max:unknown)=>ReturnType<typeof getStatus>)(a.values![ai], ar.min, ar.max);
    const bs = bi === -1 ? 'missing' : (br.min == null && br.max == null) ? 'unrated' : (getStatus as (value:unknown,min:unknown,max:unknown)=>ReturnType<typeof getStatus>)(b.values![bi], br.min, br.max);
    return (statusOrder[as] ?? 3) - (statusOrder[bs] ?? 3);
  });
  entries.splice(0, entries.length, ...orderedMarkerEntries(entries, categoryKey, state.importedData?.labOrdering));
}

export function showCategory(categoryKey:string, preData?:unknown) {
  // categoryKey is interpolated into delegated data attributes below. Reject
  // anything that doesn't match the strict allowlist so a poisoned
  // customMarker key can't break out of the HTML attribute context.
  if (!safeMarkerId(categoryKey)) return;
  const main = document.getElementById("main-content");
  if (!main) return;
  // Ensure catalog is preloaded for sorting and rec links
  primeCategoryPageCatalogCache();
  const rawData = (preData || getActiveData()) as CategoryPageData;
  const data = (filterDatesByRange as (data:unknown,options:Parameters<typeof filterDatesByRange>[1])=>CategoryPageData)(rawData, { fallbackToAll: false });
  let cat = data.categories[categoryKey] as CategoryPageCategory & {label:{toLowerCase():unknown}};
  const rawCat = rawData.categories[categoryKey];
  const allEntries = Object.entries(cat.markers).filter(([, m]) => !m.hidden);
  const withData = allEntries.filter(([, m]) => markerHasData(m)) as Array<[string, CategoryPageMarker & {values:unknown[]}]>;
  const rawWithData = Object.values(rawCat?.markers || {}).filter(markerHasData).length;
  const countLabel = state.dateRangeFilter !== 'all'
    ? `${withData.length} of ${allEntries.length} biomarkers with results in ${selectedRangeLabel()}`
    : withData.length < allEntries.length ? `${withData.length} of ${allEntries.length} biomarkers with data` : `${allEntries.length} biomarkers tracked`;
  const glyph={code:`${getCategoryGlyphCode(categoryKey,cat.label)}`,large:false};
  const label=categoryLiteral(cat.label);
  const range=projectDateRangeFilter();
  const layers=projectChartLayersDropdown();
  let body:CategoryPageBodyView;
  let visibleChartEntries = withData;
  if(withData.length===0){
    body=state.dateRangeFilter!=='all'&&rawWithData>0?projectNoResultsInRange(cat,categoryKey):{
      kind:'empty-category',glyph:{code:`${getCategoryGlyphCode(categoryKey,cat.label)}`,large:true},lowercaseLabel:categoryLiteral(cat.label.toLowerCase())};
  }else if(cat.singleDate)body={kind:'fatty',view:projectCategoryFattyAcids(cat,categoryKey)};
  else {
    sortCategoryChartEntries(withData,categoryKey);
    const { sg, visible, gapEntries, cards, sections } = projectCategoryChartsPayload(categoryKey, allEntries, withData, data);
    visibleChartEntries = visible;
    body={kind:'charts',cards,gaps:projectMarkerDataGapSections(gapEntries,rawCat,categoryKey),...(sg ? { subgroups: sg.bar } : {}),...(sections ? { sections } : {})};
  }
  main.innerHTML=renderCategoryPagePresentation({key:categoryKey,glyph,label,countLabel,range,layers,body});

  const savedView = state.categoryView;
  if (savedView === 'table' || savedView === 'heatmap') {
    const buttons = main.querySelectorAll('.view-toggle .view-btn');
    const idx = savedView === 'table' ? 1 : 2;
    if (buttons[idx]) { switchView(savedView, categoryKey, buttons[idx]); return; }
  }

  if (withData.length === 0) { /* no charts to render */ }
  else if (cat.singleDate) { renderFattyAcidsCharts(cat); }
  else {
    for (const [key, marker] of visibleChartEntries) {
      (createLineChart as (id:string,marker:unknown,labels:unknown,dates:unknown,phases:unknown,context:unknown)=>ReturnType<typeof createLineChart>)(categoryKey + "_" + key, marker, data.dateLabels, data.dates, data.phaseLabels, {
        displayLabels: data.phaseDisplayLabels,
        cycleDays: data.phaseCycleDays,
        sources: data.phaseSources,
      });
    }
  }
  void loadChartCardRecs();
}

export function switchView(view:string, categoryKey:string, btn:Element) {
  // categoryKey reaches delegated data attributes via renderChartCard /
  // renderFattyAcidsView / renderTableView / renderHeatmapView. Same
  // allowlist guard as showCategory.
  if (!safeMarkerId(categoryKey)) return;
  const container = document.getElementById("view-content");
  if (!container) return;
  if (!setCategoryViewMode(view)) return;
  document.querySelectorAll('.view-toggle .view-btn[role="tab"]').forEach(b => {
    b.classList.remove("active");
    b.setAttribute('aria-selected', 'false');
    b.setAttribute('tabindex', '-1');
  });
  btn.classList.add("active");
  btn.setAttribute('aria-selected', 'true');
  btn.setAttribute('tabindex', '0');
  destroyAllCharts();
  const rawData = getActiveData() as CategoryPageData;
  const data = (filterDatesByRange as (data:unknown,options:Parameters<typeof filterDatesByRange>[1])=>CategoryPageData)(rawData, { fallbackToAll: false });
  let cat = data.categories[categoryKey] as CategoryPageCategory & {label:{toLowerCase():unknown}};
  const rawCat = rawData.categories[categoryKey];
  // Pre-sanitize date labels at the call boundary — CodeQL's taint analysis
  // (js/xss-through-dom) doesn't trace sanitizers across function calls, so
  // even though renderTableView/renderHeatmapView re-escape internally,
  // escaping here closes the call-site taint flow. Date arrays stay raw
  // because renderers treat them as values and escape at the attribute/text
  // boundary where needed.
  const safeLabels = Array.isArray(data.dateLabels) ? data.dateLabels.map(escapeHTML) : data.dateLabels;
  const categoryHasVisibleData = Object.values(cat.markers || {}).some(markerHasData);
  const categoryHasHistoricalData = Object.values(rawCat?.markers || {}).some(markerHasData);
  if (state.dateRangeFilter !== 'all' && !categoryHasVisibleData && categoryHasHistoricalData) {
    container.innerHTML = renderCategoryPageBody(projectNoResultsInRange(cat, categoryKey));
    return;
  }
  if (view === "table") {
    const sg = categoryKey === 'calculatedRatios' ? buildCategorySubgroups(categoryKey, Object.entries(cat.markers).filter(([k, m]) => !m.hidden && markerHasData(m) && safeMarkerId(k)) as Array<[string, CategoryPageMarker & {values:unknown[]}]>) : null;
    if (sg) cat = filterCategoryBySubgroup(cat, sg.activeGroup) as typeof cat;
    try {
      if (sg) setPendingCategoryBodyLayout(sg.bar, null);
      container.innerHTML = renderCategoryPageBody({kind:'table',view:projectCategoryTable(cat, safeLabels, categoryKey, data.dates)});
    } finally { setPendingCategoryBodyLayout(null, null); }
  } else if (view === "heatmap") {
    const sg = categoryKey === 'calculatedRatios' ? buildCategorySubgroups(categoryKey, Object.entries(cat.markers).filter(([k, m]) => !m.hidden && markerHasData(m) && safeMarkerId(k)) as Array<[string, CategoryPageMarker & {values:unknown[]}]>) : null;
    if (sg) cat = filterCategoryBySubgroup(cat, sg.activeGroup) as typeof cat;
    try {
      if (sg) setPendingCategoryBodyLayout(sg.bar, null);
      container.innerHTML = renderCategoryPageBody({kind:'heatmap',view:projectCategoryHeatmap(cat, safeLabels, categoryKey)});
    } finally { setPendingCategoryBodyLayout(null, null); }
  } else {
    if (cat.singleDate) {
      container.innerHTML = renderCategoryPageBody({kind:'fatty',view:projectCategoryFattyAcids(cat, categoryKey)});
      renderFattyAcidsCharts(cat);
    } else {
      // Per-key safety check skips legacy customMarkers with unsafe keys so
      // they never reach inline-onclick handlers in renderChartCard.
      const withData = Object.entries(cat.markers).filter(([key, m]) => (categoryKey !== 'calculatedRatios' || !m.hidden) && markerHasData(m) && safeMarkerId(key)) as Array<[string, CategoryPageMarker & {values:unknown[]}]>;
      if (withData.length === 0) {
        container.innerHTML = state.dateRangeFilter !== 'all' && categoryHasHistoricalData
          ? renderCategoryPageBody(projectNoResultsInRange(cat, categoryKey))
          : renderCategoryPageBody({kind:'empty-charts'});
        return;
      }
      sortCategoryChartEntries(withData, categoryKey);
      const { sg, visible, gapEntries: allEntries, cards, sections } = projectCategoryChartsPayload(categoryKey, Object.entries(cat.markers).filter(([, marker]) => !marker.hidden), withData, data);
      try {
        if (sg) setPendingCategoryBodyLayout(sg.bar, sections);
        container.innerHTML=renderCategoryPageBody({kind:'charts',cards,gaps:projectMarkerDataGapSections(allEntries,rawCat,categoryKey)});
      } finally { setPendingCategoryBodyLayout(null, null); }
      for (const [key, marker] of visible) {
        (createLineChart as (id:string,marker:unknown,labels:unknown,dates:unknown,phases:unknown,context:unknown)=>ReturnType<typeof createLineChart>)(categoryKey + "_" + key, marker, data.dateLabels, data.dates, data.phaseLabels, {
          displayLabels: data.phaseDisplayLabels,
          cycleDays: data.phaseCycleDays,
          sources: data.phaseSources,
        });
      }
      void loadChartCardRecs();
    }
  }
}

registerCategoryPageBody({showCategory});
