import {renderHTML as renderPage} from './components/CategoryPageChrome.svelte.html.js';
import {renderHTML as renderBody} from './components/CategoryPageViewBody.svelte.html.js';
import type {CategoryChartCardView,CategoryDataTableView,CategoryHeatmapView,CategoryFattyAcidsView} from './category-presentation.js';
import type {LabDateRangeView} from './lab-date-range-presentation.js';
import type {ChartLayersView} from './chart-layers-presentation.js';
export interface CategoryGlyphView {readonly code:string;readonly large:boolean}
export interface CategoryGapSectionView {readonly heading:string;readonly markers:readonly {readonly id:string;readonly accessibleName:string;readonly name:string;readonly suffix:string}[]}
export interface CategoryOutsideRangeView {readonly glyph:CategoryGlyphView;readonly label:string}
export interface CategorySubgroupTabView {readonly id:string;readonly label:string;readonly count:number;readonly active:boolean}
export interface CategorySubgroupBarView {readonly categoryKey:string;readonly tabs:readonly CategorySubgroupTabView[]}
export interface CategoryChartSectionView {readonly id:string;readonly heading:string;readonly count:number;readonly cards:readonly CategoryChartCardView[]}
export type CategoryPageBodyView=
 {readonly kind:'outside-range';readonly view:CategoryOutsideRangeView}|
 {readonly kind:'empty-category';readonly glyph:CategoryGlyphView;readonly lowercaseLabel:string}|
 {readonly kind:'empty-charts'}|
 {readonly kind:'charts';readonly cards:readonly CategoryChartCardView[];readonly gaps:readonly CategoryGapSectionView[];readonly subgroups?:CategorySubgroupBarView|null;readonly sections?:readonly CategoryChartSectionView[]|null}|
 {readonly kind:'table';readonly view:CategoryDataTableView;readonly subgroups?:CategorySubgroupBarView|null}|
 {readonly kind:'heatmap';readonly view:CategoryHeatmapView;readonly subgroups?:CategorySubgroupBarView|null}|
 {readonly kind:'fatty';readonly view:CategoryFattyAcidsView|null};
export interface CategoryPageView {readonly key:string;readonly glyph:CategoryGlyphView;readonly label:string;readonly countLabel:string;
 readonly range:LabDateRangeView;readonly layers:ChartLayersView|null;readonly body:CategoryPageBodyView}
let pendingBodyLayout: { readonly subgroups: CategorySubgroupBarView | null; readonly sections: readonly CategoryChartSectionView[] | null } | null = null;
export function setPendingCategoryBodyLayout(subgroups: CategorySubgroupBarView | null, sections: readonly CategoryChartSectionView[] | null = null) {
  pendingBodyLayout = subgroups || sections ? { subgroups, sections } : null;
}
export function renderCategoryPagePresentation(view:CategoryPageView):string{return renderPage({view});}
export function renderCategoryPageBody(view:CategoryPageBodyView):string{
  const layout = pendingBodyLayout;
  pendingBodyLayout = null;
  if (layout && (view.kind === 'charts' || view.kind === 'table' || view.kind === 'heatmap')) {
    const enriched: CategoryPageBodyView = view.kind === 'charts'
      ? { ...view, ...(layout.subgroups && !view.subgroups ? { subgroups: layout.subgroups } : {}), ...(layout.sections && !view.sections ? { sections: layout.sections } : {}) }
      : { ...view, ...(layout.subgroups && !view.subgroups ? { subgroups: layout.subgroups } : {}) };
    return renderBody({ view: enriched });
  }
  return renderBody({view});
}
