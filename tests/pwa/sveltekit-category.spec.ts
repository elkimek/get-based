import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {categoryNativeExpectedReceipt} from '../helpers/category-page-chrome-native-expected.js';
import * as ts from 'typescript/unstable/ast';
import {withParsedSource} from '../../scripts/native-typescript-ast.js';
import {expect,test,type Page} from '@playwright/test';
import {createDefaultProfileData,migrateProfileData} from '../../js/profile.js';
import type {ProfileData} from '../../types/app-state.js';
import {proveRenderedGradientContrast} from '../helpers/rendered-gradient-contrast.js';
import {startKitServer} from './kit-release-server.js';
import {installDiscussionFixture} from '../helpers/chat-discussion-fixture.js';
import {installOfflineStartupDiagnostics} from '../helpers/offline-launch-diagnostics.js';
import {readyLightArtifact as ready} from '../helpers/light-artifact-navigation.js';
import {activate,artifactInputs,cacheReceipt as readCacheReceipt,profile,type StateBinding} from './kit-native-receipts.js';
import {categoryRoutes,categoryRegistry,categorySeedFields,categoryPresentationReceipt,type CategoryNativeOracle,type CategoryRangeMode,type CategoryViewMode,type CategoryChartReceipt} from '../helpers/category-pwa-receipt.js';
import {categoryPageChromeReceipt,categoryChromeClock,categoryChromeOutsideClock,type CategoryChromeNativeOracle,type CategoryChromeNativeCase} from '../helpers/category-page-chrome-pwa-receipt.js';
const authored=['js/category-presentation.js','js/components/CategoryRangeRail.svelte.html.js','js/components/CategoryChartCard.svelte.html.js','js/components/CategoryTableColgroup.svelte.html.js','js/components/CategoryScrollableTable.svelte.html.js','js/components/CategoryDataTable.svelte.html.js','js/components/CategoryHeatmap.svelte.html.js','js/components/CategoryFattyAcids.svelte.html.js'] as const;
// Require actual bundled component sources; native public facade cache assertions remain exact.
const artifactOwners=['js/category-presentation.js','js/components/CategoryRangeRail.svelte','js/components/CategoryChartCard.svelte','js/components/CategoryTableColgroup.svelte','js/components/CategoryScrollableTable.svelte','js/components/CategoryDataTable.svelte','js/components/CategoryHeatmap.svelte','js/components/CategoryFattyAcids.svelte'] as const;
const modules=[...artifactOwners,'js/category-view-renderers.js','js/category-page-view.js','js/data-view-controls.js','js/data-core.js','js/data-custom-markers.js','js/data.js','js/charts.js','js/charts-runtime.js','js/health-data-loader.js','js/profile.js','js/profile-data-migrations.js','js/state.js','js/crypto.js','js/blob-storage.js','js/nav.js','js/views-router.js','js/settings.js','js/settings-display-panel.js','js/components/DisplaySettings.svelte'] as const;
const sheets=['css/category-views.css','styles.css','css/app-shell.css','css/settings.css'] as const;
interface NativeDataset {label?:string;type?:string;data:unknown;_gbPointStatuses?:unknown}
interface NativeChart {canvas:HTMLCanvasElement;ctx:CanvasRenderingContext2D;chartArea:{left:number;right:number;top:number;bottom:number};width:number;height:number;data:{labels:unknown;datasets:NativeDataset[]};config:{options:{plugins?:{refBand?:unknown;optimalBand?:unknown};scales?:{y?:{min?:number;max?:number}}}}}
interface NativeState {currentProfile:string;currentView:string;categoryView:string;rangeMode:string;dateRangeFilter:string;markerRegistry:Record<string,unknown>;chartInstances:Record<string,NativeChart>}
interface CategoryEvent {type:string;action:string|null;route:string|null;view:string|null;range:string|null;marker:string|null;date:string|null;key:string|null;trusted:boolean}
interface ObservedWindow extends Window {categoryPwaEvent(event:CategoryEvent):Promise<void>;categoryPwaCsp(directive:string):Promise<void>}
// Category verifies the complete cache after repeated state transitions. Read
// disjoint ordered groups concurrently through the same per-entry verifier.
async function cacheReceipt(page: Page, artifact: Awaited<ReturnType<typeof artifactInputs>>) {
 const groupSize = Math.ceil(artifact.cachePaths.length / 8);
 const groups: string[][] = [];
 for (let offset = 0; offset < artifact.cachePaths.length; offset += groupSize) {
  groups.push(artifact.cachePaths.slice(offset, offset + groupSize));
 }
 const receipts = await Promise.all(groups.map(cachePaths => readCacheReceipt(page, {...artifact, cachePaths})));
 const [first, ...rest] = receipts;
 if (!first) throw new Error('Category artifact must have cached paths');
 for (const receipt of rest) {
  expect(receipt.controller).toBe(first.controller);
  expect(receipt.registrations).toEqual(first.registrations);
  expect(receipt.keys).toEqual(first.keys);
 }
 return {...first, entries: receipts.flatMap(receipt => receipt.entries)};
}
async function openCategory(page:Page,route:string){
 const close=page.getByRole('button',{name:'Close chat',exact:true});if(await close.isVisible())await activate(page,close);
 const menu=page.getByRole('button',{name:'Menu',exact:true}),sidebar=page.locator('#sidebar-nav');
 if(await menu.isVisible()&&!await sidebar.evaluate(node=>node.classList.contains('mobile-open')))await activate(page,menu);
 const shortcut=sidebar.locator('[data-nav-action="navigate"][data-nav-route="'+route+'"]');await expect(shortcut).toBeVisible();await activate(page,shortcut);await expect(shortcut).toHaveClass(/\bactive\b/);await expect(page.locator('#view-content')).toBeVisible();
}
async function chooseView(page:Page,view:CategoryViewMode,route:string){const control=page.locator('[data-category-page-action="switch-view"][data-category-page-category="'+route+'"][data-category-page-view="'+view+'"]');await activate(page,control);await expect(control).toHaveAttribute('aria-selected','true');await expect(control).toHaveAttribute('tabindex','0');}
async function chooseRange(page:Page,mode:CategoryRangeMode){
 const header=page.locator('#header-range-toggle [data-range="'+mode+'"]');
 if(await header.isVisible()){
  if(await header.getAttribute('aria-pressed')!=='true')await activate(page,header);
  await expect(header).toHaveAttribute('aria-pressed','true');
 }else{
  // Native mobile CSS hides the header range toolbar; Settings exposes the
  // same switchRangeMode callback through its visible Display controls.
  await activate(page,page.getByRole('button',{name:'Settings',exact:true}));
  const overlay=page.locator('#settings-modal-overlay');await expect(overlay).toBeVisible();
  const display=overlay.locator('[data-settings-tab="display"]');await activate(page,display);await expect(display).toHaveAttribute('aria-selected','true');
  const control=overlay.locator('[data-settings-action="switch-range"][data-range="'+mode+'"]');await expect(control).toBeVisible();
  if(await control.getAttribute('aria-pressed')!=='true')await activate(page,control);
  await expect(control).toHaveAttribute('aria-pressed','true');
  await activate(page,overlay.locator('[data-settings-action="close"]'));await expect(overlay).toBeHidden();
 }
 expect(await page.evaluate(()=>localStorage.getItem('labcharts-default-rangeMode'))).toBe(mode);
}
async function stateReceipt(page:Page,binding:StateBinding){return page.evaluate(async({chunk,exportName})=>{const namespace=await import(chunk) as Record<string,unknown>,state=namespace[exportName] as NativeState;return {current:state.currentProfile,route:state.currentView,view:state.categoryView??'charts',range:state.rangeMode,filter:state.dateRangeFilter,registry:JSON.parse(JSON.stringify(state.markerRegistry)) as Record<string,unknown>,savedRoute:localStorage.getItem('labcharts-default-lastViewV1'),savedRange:localStorage.getItem('labcharts-default-rangeMode')};},binding);}
async function charts(page:Page,binding:StateBinding,expected:readonly CategoryChartReceipt[],mode:CategoryRangeMode='reference'){
 const keys=expected.map(chart=>chart.key).sort();await expect.poll(()=>page.evaluate(async({binding,keys})=>{const namespace=await import(binding.chunk) as Record<string,unknown>,state=namespace[binding.exportName] as NativeState;if(JSON.stringify(Object.keys(state.chartInstances).sort())!==JSON.stringify(keys))return false;return keys.every(key=>{const chart=state.chartInstances[key]!,canvas=chart.canvas;if(!canvas?.isConnected||canvas.width<=0||canvas.height<=0)return false;const pixels=chart.ctx.getImageData(0,0,canvas.width,canvas.height).data;for(let index=3;index<pixels.length;index+=4)if(pixels[index])return true;return false;});},{binding,keys})).toBe(true);
 const actual=await page.evaluate(async({chunk,exportName})=>{const namespace=await import(chunk) as Record<string,unknown>,state=namespace[exportName] as NativeState;return Object.entries(state.chartInstances).map(([key,chart])=>{
  const canvas=chart.canvas;if(!(canvas instanceof HTMLCanvasElement)||!canvas.isConnected||document.getElementById(canvas.id)!==canvas||chart.ctx!==canvas.getContext('2d'))throw new Error('Actual registered Chart.js/native canvas ownership required');
  if(![chart.width,chart.height,chart.chartArea.left,chart.chartArea.right,chart.chartArea.top,chart.chartArea.bottom].every(Number.isFinite)||chart.width<=0||chart.height<=0||chart.chartArea.right<=chart.chartArea.left||chart.chartArea.bottom<=chart.chartArea.top)throw new Error('Real laid-out native chart required');
  const pixels=chart.ctx.getImageData(0,0,canvas.width,canvas.height).data;let painted=0;for(let index=3;index<pixels.length;index+=4)if(pixels[index])painted++;if(!painted)throw new Error('Actual Chart.js canvas paint required');
  const options=chart.config.options;return {receipt:{key,canvas:canvas.id,labels:chart.data.labels,datasets:chart.data.datasets.map(dataset=>({label:dataset.label??null,type:dataset.type??null,data:dataset.data,pointStatuses:dataset._gbPointStatuses??null})),referenceBand:options.plugins?.refBand??null,optimalBand:options.plugins?.optimalBand??null,yMin:options.scales?.y?.min??null,yMax:options.scales?.y?.max??null},painted,width:chart.width,height:chart.height,area:chart.chartArea};
 });},binding);
 // Keep the immutable native receipts; qualify the one intentional axis change.
 // Optimal mode frames the selected 70–90 band plus the 130 reading: 9 padding.
 const framedExpected=expected.map(chart=>{
  if(mode!=='optimal'||chart.key!=='categoryPilot_ranged')return chart;
  expect([chart.yMin,chart.yMax]).toEqual([49.5,140.5]);
  return {...chart,yMin:61,yMax:139};
 });
 expect(actual.map(value=>value.receipt).sort((a,b)=>a.key.localeCompare(b.key))).toEqual(framedExpected.sort((a,b)=>a.key.localeCompare(b.key)));return actual;
}
async function scrollProof(page:Page){
 const wrapper=page.locator('#view-content [data-gb-table-scroll-sync]');await expect(wrapper).toBeVisible();await expect(wrapper).not.toHaveAttribute('onscroll',/./);
 // A finite constrained receiver exercises the genuine native delegated scroll
 // listener even on wide desktops; restore only this temporary test geometry.
 return wrapper.evaluate(element=>{const node=element as HTMLElement,shell=node.closest<HTMLElement>('.gb-table-shell')!,table=node.querySelector<HTMLTableElement>('table')!;const before={wrapper:node.getAttribute('style'),table:table.getAttribute('style')};node.style.width='240px';node.style.overflow='auto';table.style.width='1800px';node.scrollLeft=93;node.dispatchEvent(new Event('scroll'));const actual={offset:node.scrollLeft,variable:shell.style.getPropertyValue('--gb-table-scroll-x'),sticky:!!shell.querySelector('.gb-table-sticky-head[aria-hidden="true"]'),columns:table.querySelectorAll('col').length};if(before.wrapper===null)node.removeAttribute('style');else node.setAttribute('style',before.wrapper);if(before.table===null)table.removeAttribute('style');else table.setAttribute('style',before.table);node.scrollLeft=0;node.dispatchEvent(new Event('scroll'));return actual;});
}
test('static Category seven owners first construct offline and survive two zero-page cold launches with exact native routes, ranges, tables and real charts',async({page,context},info)=>{
 test.setTimeout(240000);const oracle=JSON.parse(await fs.readFile(new URL('../fixtures/category-pwa-native.json',import.meta.url),'utf8')) as CategoryNativeOracle;
 expect(oracle.originalControllerSHA256).toBe('98fe732b8e92edddb7a5458a067cb0fb9f1b395301360dd1bbe46a9d8b708613');
 const seeded=migrateProfileData({...createDefaultProfileData(),...structuredClone(categorySeedFields)});expect(seeded).toEqual(oracle.seed);expect(Object.keys(seeded)).toEqual(oracle.profileKeys);expect(oracle.profileKeys).toHaveLength(43);
 const artifact=await artifactInputs(modules,sheets),declarations=await fs.readFile('service-worker-assets.js','utf8');const offlineURLs=withParsedSource(declarations,'service-worker-assets.js',source=>{const lists:string[][]=[];const walk=(node:ts.Node)=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='APP_SHELL'){expect(node.initializer&&ts.isArrayLiteralExpression(node.initializer)).toBe(true);if(node.initializer&&ts.isArrayLiteralExpression(node.initializer))lists.push(node.initializer.elements.map(element=>{expect(ts.isStringLiteral(element)).toBe(true);if(!ts.isStringLiteral(element))throw new Error('Literal source-owned APP_SHELL URL required');return element.text;}));}node.forEachChild(walk);};walk(source);expect(lists).toHaveLength(1);return lists[0]!;});for(const module of authored)expect(offlineURLs.filter(url=>url==='/'+module)).toEqual(['/'+module]);
 await installDiscussionFixture(context,{paused:true});await installOfflineStartupDiagnostics(context);await context.addInitScript(({seeded,registry})=>{if(!['http:','https:'].includes(location.protocol)||localStorage.getItem('category-pwa-seeded'))return;localStorage.setItem('category-pwa-seeded','1');localStorage.setItem('labcharts-theme','dark');localStorage.setItem('labcharts-profiles',JSON.stringify(registry));localStorage.setItem('labcharts-active-profile','default');localStorage.setItem('labcharts-default-imported',JSON.stringify(seeded));localStorage.setItem('labcharts-default-units','EU');localStorage.setItem('labcharts-default-rangeMode','reference');localStorage.setItem('labcharts-default-lastViewV1','dashboard');localStorage.setItem('labcharts-analytics-disabled','true');localStorage.setItem('labcharts-show-product-recs','false');localStorage.setItem('labcharts-last-manual-backup',new Date().toISOString());},{seeded,registry:categoryRegistry});
 const errors:string[]=[],csp:string[]=[],external:string[]=[],events:CategoryEvent[]=[],requests:Array<{url:string;method:string;resourceType:string}>=[],failures:Array<{url:string;error:string|null}>=[];
 const observe=(target:Page)=>{target.on('pageerror',error=>errors.push(error.message));target.on('websocket',socket=>external.push(socket.url()));};observe(page);context.on('page',observe);context.on('request',request=>requests.push({url:request.url(),method:request.method(),resourceType:request.resourceType()}));context.on('requestfailed',request=>failures.push({url:request.url(),error:request.failure()?.errorText??null}));
 await context.exposeBinding('categoryPwaEvent',(_,event:CategoryEvent)=>events.push(event));await context.exposeBinding('categoryPwaCsp',(_,directive:string)=>csp.push(directive));await context.addInitScript(()=>{const observed=window as unknown as ObservedWindow;for(const type of ['click','keydown'])document.addEventListener(type,event=>{const target=event.target;if(!(target instanceof Element))return;const owner=target.closest('[data-category-page-action],[data-marker-detail-action],#header-range-toggle [data-range],#sidebar-nav [data-nav-route],[data-settings-action="switch-range"]');if(!owner)return;void observed.categoryPwaEvent({type,action:owner.getAttribute('data-category-page-action')||owner.getAttribute('data-marker-detail-action')||owner.getAttribute('data-nav-action')||owner.getAttribute('data-settings-action')||'range-mode',route:owner.getAttribute('data-nav-route'),view:owner.getAttribute('data-category-page-view'),range:owner.getAttribute('data-range'),marker:owner.getAttribute('data-marker-detail-id'),date:owner.getAttribute('data-marker-detail-date'),key:event instanceof KeyboardEvent?event.key:null,trusted:event.isTrusted});},true);document.addEventListener('securitypolicyviolation',event=>{void observed.categoryPwaCsp(event.violatedDirective);});});
 await context.routeWebSocket('**/*',socket=>{external.push(socket.url());socket.close();});const server=await startKitServer(artifact.directory);let stopped=false;await context.route('**/*',async route=>{const url=new URL(route.request().url());if(['http:','https:'].includes(url.protocol)&&url.origin!==server.origin){external.push(url.href);await route.abort();}else await route.continue();});
 const phases:Array<{phase:number;steps:unknown[]}>=[];
 try{
  await ready(page,server.origin);await ready(page,server.origin);expect((await stateReceipt(page,artifact.state)).route).toBe('dashboard');await expect(page.locator('#view-content')).toHaveCount(0);await expect(page.locator('#chart-fa-bar')).toHaveCount(0);
  const baseline=await profile(page,artifact.state);expect(baseline.live).toEqual(seeded);expect(baseline.stored).toEqual(seeded);expect(baseline.profiles).toEqual(categoryRegistry);expect(baseline.rawCommitted).toBe(JSON.stringify(seeded));expect(baseline.rawProfiles).toBe(JSON.stringify(categoryRegistry));const cache=await cacheReceipt(page,artifact);
  await info.attach('category-before-origin-stop-raw',{body:JSON.stringify({artifact,baseline,cache,state:await stateReceipt(page,artifact.state)},null,2),contentType:'application/json'});await server.close();stopped=true;await expect(fetch(server.origin+'/index.html')).rejects.toThrow();
  for(let phase=0;phase<3;phase++){
   if(phase){expect(context.pages()).toHaveLength(0);page=await context.newPage();await ready(page,server.origin);const restored=await stateReceipt(page,artifact.state);expect(restored.route).toBe(categoryRoutes.snapshot);expect(restored.savedRoute).toBe(categoryRoutes.snapshot);expect(restored.range).toBe('optimal');expect(restored.savedRange).toBe('optimal');expect(await profile(page,artifact.state)).toEqual(baseline);await expect(page.locator('#view-content .fa-card')).toHaveCount(2);expect(await page.locator('#view-content').evaluate(categoryPresentationReceipt)).toEqual(oracle.presentations[categoryRoutes.snapshot+':optimal:charts']);await info.attach('category-phase-'+phase+'-cold-restored-route-raw',{body:JSON.stringify({restored,profile:await profile(page,artifact.state),charts:await charts(page,artifact.state,oracle.charts[categoryRoutes.snapshot+':optimal:charts']!)},null,2),contentType:'application/json'});}
   const steps:unknown[]=[];const check=async(route:string,mode:CategoryRangeMode,view:CategoryViewMode)=>{
    const key=route+':'+mode+':'+view;await expect.poll(async()=>{const state=await stateReceipt(page,artifact.state);return [state.route,state.range,state.view];}).toEqual([route,mode,view]);
    await expect.poll(()=>page.locator('#view-content').evaluate(categoryPresentationReceipt)).toEqual(qualifyUnratedCategoryCells(oracle.presentations[key],view));const actual=await page.locator('#view-content').evaluate(categoryPresentationReceipt),state=await stateReceipt(page,artifact.state),protectedProfile=await profile(page,artifact.state);expect(protectedProfile).toEqual(baseline);expect(state.current).toBe('default');expect(state.filter).toBe('all');expect(state.savedRoute).toBe(route);expect(state.savedRange).toBe(mode);
    if(route===categoryRoutes.series)for(const marker of ['ranged','unrated','sparse'])expect(state.registry[route+'_'+marker]).toEqual((oracle.data.categories[route] as {markers:Record<string,unknown>}).markers[marker]);
    const actualCharts=await charts(page,artifact.state,oracle.charts[key]!,mode);expect(await cacheReceipt(page,artifact)).toEqual(cache);const raw=await page.locator('#view-content').evaluate(element=>element.outerHTML);expect(raw).not.toContain('gb-category-');expect(raw).not.toContain('data-category-port');const record={key,actual,state,charts:actualCharts,profile:protectedProfile,raw};steps.push(record);await info.attach('category-phase-'+phase+'-'+key.replaceAll(':','-')+'-raw',{body:JSON.stringify(record,null,2),contentType:'application/json'});
   };
   await openCategory(page,categoryRoutes.series);await chooseView(page,'charts',categoryRoutes.series);await chooseRange(page,'both');await check(categoryRoutes.series,'both','charts');await expect(page.locator('.chart-card-title-text')).toContainText(['Synthetic ApoB <&>','Synthetic Sparse','Synthetic No Range']);
   const detail=page.locator('.chart-card-main[data-marker-detail-id="categoryPilot_ranged"]');await detail.focus();await detail.press('Enter');await expect(page.locator('#modal-overlay')).toBeVisible();await expect(page.locator('#detail-modal h3')).toContainText('Synthetic ApoB <&>');expect(await profile(page,artifact.state)).toEqual(baseline);await page.keyboard.press('Escape');await expect(page.locator('#modal-overlay')).toBeHidden();await expect(detail).toBeFocused();
   await chooseView(page,'table',categoryRoutes.series);await check(categoryRoutes.series,'both','table');await expect(page.locator('.data-table-wrapper tbody tr')).toHaveCount(3);await expect(page.locator('.data-table-wrapper thead th')).toHaveCount(9);await expect(page.locator('.data-table-wrapper tbody tr').nth(1).locator('td').last()).toHaveText('—');
   const scroll=await scrollProof(page);expect(scroll).toEqual({offset:93,variable:'93px',sticky:true,columns:9});await info.attach('category-phase-'+phase+'-table-scroll-raw',{body:JSON.stringify(scroll),contentType:'application/json'});
   const missing=page.locator('.data-table-wrapper .value-cell.val-missing[data-marker-detail-id="categoryPilot_ranged"][data-marker-detail-date="2024-02-10"]');await expect(missing).toHaveAttribute('data-marker-detail-action','open-manual-entry');await activate(page,missing);await expect(page.locator('#modal-overlay')).toBeVisible();await expect(page.locator('#me-date')).toHaveValue('2024-02-10');expect(await profile(page,artifact.state)).toEqual(baseline);await expect(page.locator('#me-value')).toBeFocused();await page.keyboard.press('Escape');await expect(page.locator('#detail-modal')).toHaveClass(/\bmarker-detail-modal\b/);await expect(page.locator('#modal-overlay')).toBeVisible();await expect(page.locator('#detail-modal h3')).toContainText('Synthetic ApoB <&>');await expect(page.locator('#me-date')).toHaveCount(0);expect(await profile(page,artifact.state)).toEqual(baseline);await page.keyboard.press('Escape');await expect(page.locator('#modal-overlay')).toBeHidden();expect(await page.locator('#modal-overlay').evaluate(element=>element.contains(document.activeElement))).toBe(false);
   await chooseView(page,'heatmap',categoryRoutes.series);await check(categoryRoutes.series,'both','heatmap');await expect(page.locator('.heatmap-table tbody .heatmap-high').first()).toHaveText('130');await expect(page.locator('.heatmap-table tbody .heatmap-missing').first()).toHaveText('—');
   await openCategory(page,categoryRoutes.snapshot);await chooseView(page,'charts',categoryRoutes.snapshot);await check(categoryRoutes.snapshot,'both','charts');await expect(page.locator('.fa-card-ref').first()).toHaveText('Ref: 4 – 12 · Opt: 8 – 12');
   await chooseRange(page,'reference');await check(categoryRoutes.snapshot,'reference','charts');await expect(page.locator('.fa-card-ref').first()).toHaveText('Ref: 4 – 12');
   await chooseRange(page,'optimal');await check(categoryRoutes.snapshot,'optimal','charts');await expect(page.locator('.fa-card-ref').first()).toHaveText('Optimal: 8 – 12');await expect(page.locator('.fa-card-value').first()).toHaveClass(/\bval-low\b/);expect(await profile(page,artifact.state)).toEqual(baseline);phases.push({phase,steps});await page.close();expect(context.pages()).toHaveLength(0);
  }
  const categoryClicks=events.filter(event=>event.type==='click'&&event.action==='switch-view');expect(categoryClicks.map(event=>[event.view,event.trusted])).toEqual(Array.from({length:3},()=>[['charts',true],['table',true],['heatmap',true],['charts',true]]).flat());const rangeClicks=events.filter(event=>event.type==='click'&&(event.action==='range-mode'||event.action==='switch-range'));const rangeAction=info.project.use.isMobile?'switch-range':'range-mode';expect(rangeClicks.map(event=>[event.action,event.range,event.trusted])).toEqual(Array.from({length:3},()=>[[rangeAction,'both',true],[rangeAction,'reference',true],[rangeAction,'optimal',true]]).flat());const manualClicks=events.filter(event=>event.type==='click'&&event.action==='open-manual-entry');expect(manualClicks.map(event=>[event.marker,event.date,event.trusted])).toEqual(Array.from({length:3},()=>['categoryPilot_ranged','2024-02-10',true]));const keyboardOpens=events.filter(event=>event.type==='keydown'&&event.action==='show-detail-modal'&&event.key==='Enter');expect(keyboardOpens).toHaveLength(3);expect(keyboardOpens.every(event=>event.trusted)).toBe(true);
  expect(errors).toEqual([]);expect(csp).toEqual([]);expect(external).toEqual([]);expect(await artifactInputs(modules,sheets)).toEqual(artifact);await info.attach('category-offline-cold-acceptance',{body:JSON.stringify({artifact,baseline,cache,phases,events,errors,csp,external,boundary:'Actual optimized Kit source maps/chunks/cache, seven authored owners, native Category routes/domain/state/Chart.js with real paint, first Category construction after origin stop and two zero-page cold launches. Exact 43-field profile/live/IDB/raw and entire two-profile registry unchanged. Missing-range table, sparse date filtering/manual date action, sticky delegated scroll, heatmap, fatty both/reference/optimal verified against immutable original controller and actual native projection/configuration oracles. No native source proxy or application getter/provider/chart replacement; physical install remains outside this browser proof.'},null,2),contentType:'application/json'});
 }finally{try{await info.attach('category-final-raw-diagnostics',{body:JSON.stringify({artifact,phases,events,errors,csp,external,requests,failures,originStopped:stopped,lastPageClosed:page.isClosed(),lastPageDOM:page.isClosed()?null:await page.content().catch(error=>'DOM capture failed: '+String(error))},null,2),contentType:'application/json'});}finally{if(!stopped)await server.close();}}
});

const categoryChromeAuthored=['js/category-page-presentation.js','js/components/CategoryMarkerDataGaps.svelte.html.js','js/components/CategoryPageChrome.svelte.html.js','js/components/CategoryPageRangeEmptyState.svelte.html.js','js/components/CategoryPageViewBody.svelte.html.js'] as const;
// Require actual bundled component sources; native public facade cache assertions remain exact.
const categoryChromeOwners=['js/category-page-presentation.js','js/components/CategoryMarkerDataGaps.svelte','js/components/CategoryPageChrome.svelte.html.js','js/components/CategoryPageRangeEmptyState.svelte','js/components/CategoryPageViewBody.svelte.html.js'] as const;
interface CategoryChromeEvent {type:string;action:string|null;view:string|null;range:string|null;marker:string|null;key:string|null;trusted:boolean}
interface CategoryChromeObservedWindow extends Window {categoryChromePwaEvent(event:CategoryChromeEvent):Promise<void>;categoryChromePwaCsp(directive:string):Promise<void>}
/** Expected-tree change for the reviewed unrated-marker table/heatmap fix.
 * Markers with no reference range bounds (`categoryPilot_unrated`) now use
 * `val-unrated` / `heatmap-unrated` instead of misleadingly showing `normal`.
 * Immutable native fixtures remain untouched; every other cell stays exact. */
function qualifyUnratedCategoryCells<T>(tree:T,view:string):T {
 if(view!=='table'&&view!=='heatmap')return tree;
 const clone=structuredClone(tree);
 const oldClass=view==='table'?'value-cell val-normal':'heatmap-normal';
 const newClass=view==='table'?'value-cell val-unrated':'heatmap-unrated';
 interface AnyNode {name?:string;attributes?:Array<Array<string|null>>;children?:unknown[]}
 const hasUnratedId=(node:AnyNode)=>node.attributes?.some(a=>a[a.length-2]==='data-marker-detail-id'&&a[a.length-1]==='categoryPilot_unrated')??false;
 const isUnratedRow=(row:AnyNode)=>hasUnratedId(row)||(row.children||[]).some(c=>!!c&&typeof c==='object'&&hasUnratedId(c as AnyNode));
 const visit=(value:unknown):void=>{
  if(!value||typeof value!=='object')return;
  if(Array.isArray(value)){value.forEach(visit);return;}
  const node=value as AnyNode;
  if(node.name==='tr'&&isUnratedRow(node)){
   for(const child of node.children||[]){
    if(!child||typeof child!=='object')continue;
    const cell=child as AnyNode;
    if(cell.name!=='td'||!Array.isArray(cell.attributes))continue;
    for(const attr of cell.attributes){
     if(attr[attr.length-2]==='class'&&attr[attr.length-1]===oldClass)attr[attr.length-1]=newClass;
    }
   }
   return;
  }
  if(Array.isArray(node.children))node.children.forEach(visit);
  else for(const entry of Object.values(node))if(entry&&typeof entry==='object')visit(entry);
 };
 visit(clone);
 return clone;
}

/** Expected-tree change for the reviewed native selector accessibility fix.
 * Only the original switched Layers receiver loses its two erroneous tab fields.
 * The actual receipt remains complete, ordered and unchanged. */
function categoryTabScopeExpectedTree(native:CategoryChromeNativeCase) {
 const expected=categoryNativeExpectedReceipt(native);
 interface NativeNode {type?:number;name?:string;attributes?:Array<[string|null,string,string]>;children?:unknown[]}
 const layers:NativeNode[]=[];
 const visit=(value:unknown):void=>{if(!value||typeof value!=='object')return;const node=value as NativeNode;if(node.name==='button'&&node.attributes?.some(attribute=>attribute[1]==='class'&&attribute[2]==='view-btn chart-layers-trigger'))layers.push(node);node.children?.forEach(visit);};
 expected.forEach(visit);expect(layers).toHaveLength(1);
 const attributes=layers[0]!.attributes!;
 expect(attributes).toContainEqual([null,'type','button']);
 if(native.operation==='switch') {
  expect(attributes.slice(-2)).toEqual([[null,'aria-selected','false'],[null,'tabindex','-1']]);
  expect(attributes.filter(attribute=>attribute[1]==='aria-selected'||attribute[1]==='tabindex')).toHaveLength(2);
  attributes.splice(-2,2);
 } else expect(attributes.filter(attribute=>attribute[1]==='aria-selected'||attribute[1]==='tabindex')).toEqual([]);
 return qualifyUnratedCategoryCells(expected,native.view);
}

async function categoryChromeLayout(page:Page){
 return page.locator('#main-content').evaluate(root=>{
  const styles=(selector:string,properties:string[])=>{const element=root.querySelector<HTMLElement>(selector);if(!element)return null;const css=getComputedStyle(element),rect=element.getBoundingClientRect();return {properties:Object.fromEntries(properties.map(property=>[property,css.getPropertyValue(property)])),rectangle:{x:rect.x,y:rect.y,width:rect.width,height:rect.height,right:rect.right,bottom:rect.bottom}};};
  const probe=document.createElement('span');probe.style.color='var(--text-secondary)';probe.hidden=true;root.append(probe);const secondary=getComputedStyle(probe).color;probe.style.color='var(--text-muted)';const muted=getComputedStyle(probe).color;probe.remove();
  return {viewport:{width:innerWidth,height:innerHeight},theme:document.documentElement.dataset.theme||'dark',secondary,muted,title:styles('.category-title-text',['min-width']),header:styles('.category-header h2',['font-size','display','align-items','gap']),tabs:styles('.view-toggle',['display','gap','padding','margin-bottom']),body:styles('#view-content',['min-width']),gapSection:styles('.chart-card-gap-section',['margin-top']),gapHeading:styles('.chart-card-gap-section > p',['font-size','margin-bottom','color']),gapList:styles('.chart-card-gap-list',['display','flex-wrap','gap']),gapButton:styles('.chart-card-add',['display','flex-direction','align-items','text-align']),gapName:styles('.chart-card-add > span:first-child',['color']),gapSuffix:styles('.chart-card-add > span:last-child',['color','font-size','margin-left']),emptyIcon:styles('.empty-state-icon-category',['display','justify-content'])};
 });
}
function assertCategoryChromeLayout(actual:Awaited<ReturnType<typeof categoryChromeLayout>>){
 expect(actual.title?.properties).toEqual({'min-width':'0px'});
 expect(actual.header?.properties).toEqual({'font-size':actual.viewport.width<=480?'20px':'24px',display:'flex','align-items':'center',gap:'10px'});
 expect(actual.tabs?.properties).toEqual({display:'flex',gap:'4px',padding:'3px','margin-bottom':'0px'});
 expect(actual.body?.properties).toEqual({'min-width':'0px'});
 for(const box of [actual.header,actual.tabs,actual.body]){expect(box?.rectangle.width).toBeGreaterThan(0);expect(box?.rectangle.height).toBeGreaterThan(0);}
 if(actual.gapSection){expect(actual.gapSection.properties).toEqual({'margin-top':'16px'});expect(actual.gapHeading?.properties).toEqual({'font-size':'13px','margin-bottom':'8px',color:actual.secondary});expect(actual.gapList?.properties).toEqual({display:'flex','flex-wrap':'wrap',gap:'8px'});expect(actual.gapButton?.properties).toEqual({display:'flex','flex-direction':'row','align-items':'center','text-align':'left'});expect(actual.gapName?.properties).toEqual({color:actual.secondary});expect(actual.gapSuffix?.properties).toEqual({color:actual.muted,'font-size':'11px','margin-left':'6px'});}
 if(actual.emptyIcon)expect(actual.emptyIcon.properties).toEqual({display:'flex','justify-content':'center'});
}

test('static Category page chrome first constructs offline with native header, keyboard tabs, date gaps, empty recovery and two zero-page cold launches',async({page,context},info)=>{
 test.setTimeout(240000);
 const oracleSource=await fs.readFile(new URL('../fixtures/category-page-chrome-pwa-native.json',import.meta.url),'utf8');
 expect(createHash('sha256').update(oracleSource).digest('hex')).toBe('4881756581af1f516aeb3ab9195a403df1b201427165a1d9cf69f19b04f2fe5b');
 const oracle=JSON.parse(oracleSource) as CategoryChromeNativeOracle;
 for(const native of Object.values(oracle.cases))categoryNativeExpectedReceipt(native);
 expect(oracle.originalControllerSHA256).toBe('fb7b455362cee884a5e037f3b297628152abd0f0ba90ef047b9765de852e014d');expect(Object.keys(oracle.cases)).toHaveLength(13);expect(oracle.canvasStaticFieldsExcluded).toEqual(['canvas.width','canvas.height','canvas.style']);
 const seeded=migrateProfileData({...createDefaultProfileData(),...structuredClone(categorySeedFields)});expect(seeded).toEqual(oracle.seed);expect(Object.keys(seeded)).toEqual(oracle.profileKeys);expect(oracle.profileKeys).toHaveLength(43);
 const chromeModules=[...modules,...categoryChromeOwners,'js/category-glyphs.js','js/category-customization.js','js/theme.js','js/settings-tweaks.js','js/touch-tooltip.js','js/touch-tooltip-runtime.js','js/app-event-listeners.js','js/modal-lifecycle.js','js/modal-focusable.js','js/marker-detail-modal-impl.js','js/marker-detail-placement.js','js/marker-placement-presentation.js'] as const;
 const chromeSheets=[...sheets,'themes-extra.css'] as const;const artifact=await artifactInputs(chromeModules,chromeSheets);
 const offlineSource=await fs.readFile('service-worker-assets.js','utf8');const offline=withParsedSource(offlineSource,'service-worker-assets.js',file=>{const found:string[][]=[];const walk=(node:ts.Node)=>{if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='APP_SHELL'){expect(node.initializer&&ts.isArrayLiteralExpression(node.initializer)).toBe(true);if(node.initializer&&ts.isArrayLiteralExpression(node.initializer))found.push(node.initializer.elements.map(element=>{expect(ts.isStringLiteral(element)).toBe(true);if(!ts.isStringLiteral(element))throw new Error('Literal Category chrome APP_SHELL URL required');return element.text;}));}node.forEachChild(walk);};walk(file);expect(found).toHaveLength(1);return found[0]!;});for(const module of categoryChromeAuthored)expect(offline.filter(url=>url==='/'+module)).toEqual(['/'+module]);
 await page.clock.setFixedTime(new Date(categoryChromeClock));
 await installDiscussionFixture(context,{paused:true});await installOfflineStartupDiagnostics(context);
 await context.addInitScript(({seeded,registry})=>{if(!['http:','https:'].includes(location.protocol)||localStorage.getItem('category-chrome-pwa-seeded'))return;localStorage.setItem('category-chrome-pwa-seeded','1');localStorage.setItem('labcharts-theme','dark');localStorage.setItem('labcharts-profiles',JSON.stringify(registry));localStorage.setItem('labcharts-active-profile','default');localStorage.setItem('labcharts-default-imported',JSON.stringify(seeded));localStorage.setItem('labcharts-default-units','EU');localStorage.setItem('labcharts-default-rangeMode','reference');localStorage.setItem('labcharts-default-lastViewV1','dashboard');localStorage.setItem('labcharts-analytics-disabled','true');localStorage.setItem('labcharts-show-product-recs','false');localStorage.setItem('labcharts-last-manual-backup',new Date().toISOString());},{seeded,registry:categoryRegistry});
 const errors:string[]=[],csp:string[]=[],external:string[]=[],events:CategoryChromeEvent[]=[],requests:Array<{url:string;method:string;resourceType:string}>=[],failures:Array<{url:string;error:string|null}>=[];
 const observe=(target:Page)=>{target.on('pageerror',error=>errors.push(error.message));target.on('websocket',socket=>external.push(socket.url()));};observe(page);context.on('page',observe);context.on('request',request=>requests.push({url:request.url(),method:request.method(),resourceType:request.resourceType()}));context.on('requestfailed',request=>failures.push({url:request.url(),error:request.failure()?.errorText??null}));
 await context.exposeBinding('categoryChromePwaEvent',(_,event:CategoryChromeEvent)=>events.push(event));await context.exposeBinding('categoryChromePwaCsp',(_,directive:string)=>csp.push(directive));
 await context.addInitScript(()=>{const observed=window as unknown as CategoryChromeObservedWindow;for(const type of ['click','keydown'])document.addEventListener(type,event=>{const target=event.target;if(!(target instanceof Element))return;const owner=target.closest('[data-category-page-action],[data-marker-detail-action],[data-lab-data-action="set-date-range"]');if(!owner)return;void observed.categoryChromePwaEvent({type,action:owner.getAttribute('data-category-page-action')||owner.getAttribute('data-marker-detail-action')||owner.getAttribute('data-lab-data-action'),view:owner.getAttribute('data-category-page-view'),range:owner.getAttribute('data-lab-data-range'),marker:owner.getAttribute('data-marker-detail-id'),key:event instanceof KeyboardEvent?event.key:null,trusted:event.isTrusted});},true);document.addEventListener('securitypolicyviolation',event=>{void observed.categoryChromePwaCsp(event.violatedDirective);});});
 await context.routeWebSocket('**/*',socket=>{external.push(socket.url());socket.close();});const server=await startKitServer(artifact.directory);let stopped=false;await context.route('**/*',async route=>{const url=new URL(route.request().url());if(['http:','https:'].includes(url.protocol)&&url.origin!==server.origin){external.push(url.href);await route.abort();}else await route.continue();});
 const phases:Array<{phase:number;steps:unknown[]}>=[];
 try{
  await ready(page,server.origin);await ready(page,server.origin);expect((await stateReceipt(page,artifact.state)).route).toBe('dashboard');await expect(page.locator('#view-content')).toHaveCount(0);await expect(page.locator('.chart-card-gap-section')).toHaveCount(0);
  const baseline=await profile(page,artifact.state);expect(baseline.live).toEqual(seeded);expect(baseline.stored).toEqual(seeded);expect(baseline.profiles).toEqual(categoryRegistry);expect(baseline.rawCommitted).toBe(JSON.stringify(seeded));expect(baseline.rawProfiles).toBe(JSON.stringify(categoryRegistry));const cache=await cacheReceipt(page,artifact);
  await info.attach('category-chrome-before-origin-stop-raw',{body:JSON.stringify({artifact,baseline,cache,state:await stateReceipt(page,artifact.state)},null,2),contentType:'application/json'});await server.close();stopped=true;await expect(fetch(server.origin+'/index.html')).rejects.toThrow();
  for(let phase=0;phase<3;phase++){
   if(phase){expect(context.pages()).toHaveLength(0);page=await context.newPage();await ready(page,server.origin);const restored=await stateReceipt(page,artifact.state);expect(restored.route).toBe(categoryRoutes.series);expect(restored.savedRoute).toBe(categoryRoutes.series);expect(restored.range).toBe('reference');expect(restored.filter).toBe('all');expect(restored.view).toBe('charts');expect(await profile(page,artifact.state)).toEqual(baseline);expect(await page.locator('#main-content').evaluate(categoryPageChromeReceipt)).toEqual(categoryTabScopeExpectedTree(oracle.cases['series-all-charts']!));await info.attach('category-chrome-phase-'+phase+'-cold-restored-raw',{body:JSON.stringify({restored,profile:await profile(page,artifact.state),raw:await page.locator('#main-content').evaluate(element=>element.outerHTML)},null,2),contentType:'application/json'});}
   const steps:unknown[]=[];let expectedRegistry=(await stateReceipt(page,artifact.state)).registry;
   const check=async(key:string)=>{const native=oracle.cases[key]!;expect(native).toBeTruthy();await expect.poll(async()=>{const state=await stateReceipt(page,artifact.state);return [state.route,state.view,state.range,state.filter];}).toEqual([native.route,native.view,'reference',native.filter]);await expect.poll(()=>page.locator('#main-content').evaluate(categoryPageChromeReceipt)).toEqual(categoryTabScopeExpectedTree(native));const layers=page.locator('#main-content .chart-layers-trigger');await expect(layers).toHaveRole('button');await expect(layers).toHaveJSProperty('tabIndex',0);expectedRegistry={...expectedRegistry,...native.registry};const state=await stateReceipt(page,artifact.state);expect(state.registry).toEqual(expectedRegistry);expect(state.current).toBe('default');expect(state.savedRoute).toBe(native.route);expect(state.savedRange).toBe('reference');expect(await profile(page,artifact.state)).toEqual(baseline);expect(await cacheReceipt(page,artifact)).toEqual(cache);const actualCharts=await charts(page,artifact.state,native.charts),layout=await categoryChromeLayout(page);assertCategoryChromeLayout(layout);const raw=await page.locator('#main-content').evaluate(element=>element.outerHTML);expect(raw).not.toContain('gb-category-page-');expect(raw).not.toContain('data-category-page-port');const record={key,state,profile:await profile(page,artifact.state),tree:await page.locator('#main-content').evaluate(categoryPageChromeReceipt),layout,charts:actualCharts,raw,originalNativeRaw:native.raw,originalNativeAssignments:native.assignments};steps.push(record);await info.attach('category-chrome-phase-'+phase+'-'+key+'-raw',{body:JSON.stringify(record,null,2),contentType:'application/json'});};
   const tab=(view:CategoryViewMode)=>page.locator('[data-category-page-action="switch-view"][data-category-page-category="'+categoryRoutes.series+'"][data-category-page-view="'+view+'"]');
   const dateRange=async(range:string)=>{const button=page.locator('.date-range-filter [data-lab-data-action="set-date-range"][data-lab-data-range="'+range+'"]');await expect(button).toBeVisible();await activate(page,button);await expect(button).toHaveAttribute('aria-pressed','true');};
   await page.clock.setFixedTime(new Date(categoryChromeClock));await openCategory(page,categoryRoutes.series);await check('series-all-charts');
   const rename=page.locator('.category-header [data-category-page-action="rename-category"]');
   for(const key of ['Enter','Space']){await rename.focus();await rename.press(key);const prompt=page.locator('#prompt-dialog-overlay');await expect(prompt).toBeVisible();await expect(prompt.locator('#prompt-dialog-input')).toHaveValue('Synthetic Category');await expect(prompt.locator('#prompt-dialog-input')).toBeFocused();expect(await profile(page,artifact.state)).toEqual(baseline);await page.keyboard.press('Escape');await expect(prompt).toBeHidden();await expect(rename).toBeFocused();expect(await profile(page,artifact.state)).toEqual(baseline);}
   // Both native rename cancellations and focus restoration are verified above.
   // Reopen through the genuine Sidebar route so subsequent static comparisons
   // begin with newly constructed attributes after the global tooltip lifecycle.
   await openCategory(page,categoryRoutes.series);await check('series-all-charts');
   await tab('table').focus();await tab('table').press('Enter');await expect(tab('table')).toHaveAttribute('aria-selected','true');await expect(tab('table')).toHaveAttribute('tabindex','0');await check('series-all-table');
   await tab('heatmap').focus();await tab('heatmap').press('Space');await expect(tab('heatmap')).toHaveAttribute('aria-selected','true');await expect(tab('heatmap')).toHaveAttribute('tabindex','0');await check('series-all-heatmap');
   await activate(page,tab('charts'));await check('series-all-charts');await dateRange('3m');await check('series-3m-charts');await expect(page.locator('.chart-card-gap-section > p')).toHaveText(['Results outside the last 3 months','No data yet']);
   for(const [marker,label,key]of [['sparse','Synthetic Sparse','click'],['empty','Synthetic Empty','Enter']]as const){const gap=page.locator('.chart-card-add[data-marker-detail-id="'+categoryRoutes.series+'_'+marker+'"]');await expect(gap).toHaveAttribute('aria-label','Open '+label+' details');await gap.focus();await expect(gap).toBeFocused();if(key==='click')await activate(page,gap);else await gap.press(key);await expect(page.locator('#modal-overlay')).toBeVisible();await expect(page.locator('#detail-modal h3')).toContainText(label);await expect(page.locator('#detail-modal [data-marker-detail-action="open-marker-placement"]')).toBeFocused();expectedRegistry={...expectedRegistry,[categoryRoutes.series+'_'+marker]:oracle.nativeCategories[categoryRoutes.series]!.markers[marker]};expect((await stateReceipt(page,artifact.state)).registry).toEqual(expectedRegistry);expect(await profile(page,artifact.state)).toEqual(baseline);await page.keyboard.press('Escape');await expect(page.locator('#modal-overlay')).toBeHidden();await expect(gap).toBeFocused();expect(await profile(page,artifact.state)).toEqual(baseline);}
   await activate(page,tab('table'));await check('series-3m-table');await activate(page,tab('heatmap'));await check('series-3m-heatmap');await activate(page,tab('charts'));await check('series-3m-switched-charts');
   await dateRange('6m');await check('series-6m-charts');await dateRange('1y');await check('series-1y-charts');
   await page.clock.setFixedTime(new Date(categoryChromeOutsideClock));await dateRange('3m');await check('outside-3m-charts');await expect(page.locator('#view-content .empty-state h3')).toHaveText('No results in the last 3 months');await expect(page.locator('#view-content canvas')).toHaveCount(0);await activate(page,tab('table'));await check('outside-3m-table');await activate(page,tab('heatmap'));await check('outside-3m-heatmap');
   const showAll=page.locator('#view-content [data-lab-data-action="set-date-range"][data-lab-data-range="all"]');await expect(showAll).toHaveText('Show all results');await activate(page,showAll);await page.clock.setFixedTime(new Date(categoryChromeClock));await activate(page,tab('charts'));await check('series-all-charts');
   if(phase===0){for(const theme of ['dark','light','glass','cyberterm']as const){await activate(page,page.getByRole('button',{name:'Tweaks',exact:true}));const overlay=page.locator('#tweaks-panel-overlay');await expect(overlay).toBeVisible();await activate(page,overlay.locator('[data-tweaks-action="select-theme"][data-theme-id="'+theme+'"]'));await expect.poll(()=>page.evaluate(()=>document.documentElement.dataset.theme||'dark')).toBe(theme);await activate(page,overlay.locator('[data-tweaks-action="close"]'));await expect(overlay).toHaveCount(0);await check('series-all-charts');await dateRange('3m');await check('series-3m-charts');await dateRange('all');}await activate(page,page.getByRole('button',{name:'Tweaks',exact:true}));await activate(page,page.locator('[data-tweaks-action="select-theme"][data-theme-id="dark"]'));await activate(page,page.locator('[data-tweaks-action="close"]'));await expect.poll(()=>page.evaluate(()=>document.documentElement.dataset.theme||'dark')).toBe('dark');await check('series-all-charts');}
   expect(await profile(page,artifact.state)).toEqual(baseline);expect(await cacheReceipt(page,artifact)).toEqual(cache);phases.push({phase,steps});await page.close();expect(context.pages()).toHaveLength(0);
  }
  const keyboard=events.filter(event=>event.type==='keydown'&&['rename-category','switch-view','show-detail-modal'].includes(event.action??''));expect(keyboard.map(event=>[event.action,event.view,event.marker,event.key,event.trusted])).toEqual(Array.from({length:3},()=>[['rename-category',null,null,'Enter',true],['rename-category',null,null,' ',true],['switch-view','table',null,'Enter',true],['switch-view','heatmap',null,' ',true],['show-detail-modal',null,'categoryPilot_empty','Enter',true]]).flat());
  const views=events.filter(event=>event.type==='click'&&event.action==='switch-view');expect(views.map(event=>[event.view,event.trusted])).toEqual(Array.from({length:3},()=>[['table',true],['heatmap',true],['charts',true],['table',true],['heatmap',true],['charts',true],['table',true],['heatmap',true],['charts',true]]).flat());
  const gapClicks=events.filter(event=>event.type==='click'&&event.action==='show-detail-modal');expect(gapClicks.map(event=>[event.marker,event.trusted])).toEqual(Array.from({length:3},()=>[['categoryPilot_sparse',true],['categoryPilot_empty',true]]).flat());
  const ranges=events.filter(event=>event.type==='click'&&event.action==='set-date-range');const expectedRanges=Array.from({length:3},(_,phase)=>['3m','6m','1y','3m','all',...(phase===0?Array.from({length:4},()=>['3m','all']).flat():[])]).flat();expect(ranges.map(event=>[event.range,event.trusted])).toEqual(expectedRanges.map(range=>[range,true]));expect(events.filter(event=>event.action==='rename-category').map(event=>[event.type,event.key,event.trusted])).toEqual(Array.from({length:3},()=>[['keydown','Enter',true],['click',null,false],['keydown',' ',true],['click',null,false]]).flat());// Native Escape dismisses the visible dialog by calling its close button's
  // HTMLElement.click(). That exact click is synthetic; activation events above
  // and every other non-rename event remain trusted.
  const dismissals=events.filter(event=>(event.type==='keydown'&&event.action==='open-marker-placement')||event.action==='close-modal');
  expect(dismissals).toEqual(Array.from({length:3},()=>['categoryPilot_sparse','categoryPilot_empty'].flatMap(marker=>[
   {type:'keydown',action:'open-marker-placement',view:null,range:null,marker,key:'Escape',trusted:true},
   {type:'click',action:'close-modal',view:null,range:null,marker:null,key:null,trusted:false},
  ])).flat());
  for (const [index,event] of events.entries()) {
   if (event.action !== 'close-modal') continue;
   expect(events[index-1]).toEqual({type:'keydown',action:'open-marker-placement',view:null,range:null,marker:events[index-1]?.marker,key:'Escape',trusted:true});
   expect(['categoryPilot_sparse','categoryPilot_empty']).toContain(events[index-1]?.marker);
  }
  expect(events.filter(event=>event.action!=='rename-category'&&event.action!=='close-modal').every(event=>event.trusted)).toBe(true);
  expect(errors).toEqual([]);expect(csp).toEqual([]);expect(external).toEqual([]);expect(await artifactInputs(chromeModules,chromeSheets)).toEqual(artifact);await info.attach('category-chrome-offline-cold-acceptance',{body:JSON.stringify({artifact,baseline,cache,phases,events,errors,csp,external,boundary:'Actual optimized maps/chunks/cache for four page owners; complete native static page trees/raw oracle with exact ordered namespaces/attributes/text/comments, except native Chart-owned canvas width/height/style separately checked by actual Chart sizing/config/paint. Genuine header/rename cancellation, trusted tab/marker keyboard and click delegates, all/3m/6m/1y, historical/never-recorded gaps, empty-range recovery, four themes, first Category construction after origin stop and two zero-page cold launches. Entire 43-field live/IDB/raw profile, two-profile registry and source-derived complete marker registry mutation sequence exact. Fifteen reachable presentation branches planned; two no-data branches remain original unit proof only. No native source proxy/application getter replacement; physical install remains outside browser proof.'},null,2),contentType:'application/json'});
 }finally{try{await info.attach('category-chrome-final-raw-diagnostics',{body:JSON.stringify({artifact,phases,events,errors,csp,external,requests,failures,originStopped:stopped,lastPageClosed:page.isClosed(),lastPageDOM:page.isClosed()?null:await page.content().catch(error=>'DOM capture failed: '+String(error))},null,2),contentType:'application/json'});}finally{if(!stopped)await server.close();}}
});


test('Category high-status badges and settled adverse trends retain semantic red and readable contrast across six themes',async({page,context},info)=>{
 test.skip(!['kit-chromium','kit-mobile-webkit'].includes(info.project.name),'Finite actual desktop Chromium and emulated mobile WebKit contrast matrix.');
 test.setTimeout(180000);
 const artifact=await artifactInputs(['js/state.js','js/nav.js','js/profile.js'],['styles.css','css/category-views.css']);
 const demo=JSON.parse(await fs.readFile('data/demo-male.json','utf8')) as Pick<ProfileData,'entries'|'customMarkers'|'refOverrides'>;
 const seeded=migrateProfileData({...createDefaultProfileData(),...structuredClone({entries:demo.entries,customMarkers:demo.customMarkers,refOverrides:demo.refOverrides}),importBenchmarks:[]});
 const raw=JSON.stringify(seeded);await installDiscussionFixture(context,{provider:'openrouter',paused:true});await installOfflineStartupDiagnostics(context);
 await context.addInitScript(raw=>{
  if(!['http:','https:'].includes(location.protocol)||localStorage.getItem('category-contrast-seeded'))return;
  localStorage.setItem('category-contrast-seeded','1');localStorage.setItem('labcharts-theme','dark');
  localStorage.setItem('labcharts-profiles',JSON.stringify([{id:'default',name:'Synthetic contrast',sex:'male',dob:'1987-11-22',createdAt:1}]));
  localStorage.setItem('labcharts-active-profile','default');localStorage.setItem('labcharts-default-imported',raw);
  localStorage.setItem('labcharts-default-onboarded','profile-set');localStorage.setItem('labcharts-default-lastViewV1','biochemistry');
  localStorage.setItem('labcharts-default-rangeMode','optimal');localStorage.setItem('labcharts-analytics-disabled','true');
  localStorage.setItem('labcharts-show-product-recs','false');localStorage.setItem('labcharts-last-manual-backup','2026-10-16T00:00:00Z');
 },raw);
 const errors:string[]=[],external:string[]=[],csp:string[]=[],receipts:unknown[]=[];
 page.on('pageerror',error=>errors.push(error.message));page.on('websocket',socket=>external.push(socket.url()));
 await context.exposeBinding('categoryContrastCsp',(_,directive:string)=>csp.push(directive));
 await context.addInitScript(()=>document.addEventListener('securitypolicyviolation',event=>{void(window as unknown as {categoryContrastCsp(value:string):Promise<void>}).categoryContrastCsp(event.violatedDirective);}));
 const server=await startKitServer(artifact.directory);
 await context.route('**/*',route=>{const url=new URL(route.request().url());if(['http:','https:'].includes(url.protocol)&&url.origin!==server.origin){external.push(url.href);return route.abort();}return route.continue();});
 try{
  await page.clock.setFixedTime(new Date('2026-10-16T12:00:00Z'));await ready(page,server.origin);
  const badges=page.locator('#view-content .chart-card-status.status-high');await expect(badges.first()).toBeVisible();
  const baseline=await profile(page,artifact.state);expect(baseline.live).toEqual(seeded);expect(baseline.stored).toEqual(seeded);expect(baseline.rawCommitted).toBe(raw);
  const labels=await badges.allTextContents();expect(labels.length).toBeGreaterThan(0);
  for(const theme of ['dark','light','cyberterm','glass','synth-sunrise','neuromancer']){
   await page.locator('[data-shell-action="open-settings"]:visible').first().click();await page.locator('#settings-nav-display').click();
   await page.locator('#settings-tab-display [data-settings-action="open-tweaks"]').click();
   await page.locator(`[data-tweaks-action="select-theme"][data-theme-id="${theme}"]`).click();
   await expect.poll(()=>page.evaluate(()=>document.documentElement.dataset.theme||'dark')).toBe(theme);
   await page.locator('[data-tweaks-action="close"]').click();if(await page.locator('#settings-modal-overlay.show').isVisible())await page.keyboard.press('Escape');
   await expect(page.locator('#settings-modal-overlay')).not.toHaveClass(/\bshow\b/);
   await page.evaluate(async()=>{
    const root=document.querySelector('#view-content');if(!root)throw new Error('Actual category root required');
    const finite=root.getAnimations({subtree:true}).filter(animation=>{const end=animation.effect?.getComputedTiming().endTime;return typeof end==='number'&&Number.isFinite(end)&&!['finished','idle'].includes(animation.playState);});
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{await Promise.race([Promise.all(finite.map(animation=>animation.finished)),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('Category finite animations did not settle')),5000);})]);}
    finally{if(timer!==undefined)clearTimeout(timer);}
    await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
   });
   expect(await badges.allTextContents()).toEqual(labels);
   const styles=await badges.evaluateAll(nodes=>nodes.map(node=>{const css=getComputedStyle(node),probe=document.createElement('span');probe.style.color='var(--red)';node.append(probe);const red=getComputedStyle(probe).color;probe.remove();return {color:css.color,red,background:css.backgroundColor,font:css.fontSize,weight:css.fontWeight,padding:css.padding,radius:css.borderRadius};}));
   for(const style of styles){expect(style.color).toBe(style.red);expect(style.font).toBe('11px');expect(style.weight).toBe('700');expect(style.padding).toBe('3px 9px');expect(style.radius).toBe('20px');}
   const result=await page.evaluate(async()=>{
    const selectors=['#view-content .chart-card-status.status-high','#view-content .chart-card-trend.trend-bad'];
    const result=await(window as unknown as {axe:typeof import('axe-core')}).axe.run({include:selectors.map(selector=>[selector])},{runOnly:{type:'rule',values:['color-contrast']}});
    return {violations:result.violations,incomplete:result.incomplete,passes:result.passes.flatMap(rule=>rule.nodes),trends:[...document.querySelectorAll(selectors[1]!)].map(node=>({text:node.textContent,opacity:getComputedStyle(node).opacity,color:getComputedStyle(node).color}))};
   });
   expect(result.violations,theme+': actual status/trend contrast').toEqual([]);
   const renderedProofs=await proveRenderedGradientContrast(page,result.incomplete,info,'category-'+theme);
   expect(result.passes.length+renderedProofs.length).toBeGreaterThanOrEqual(labels.length);
   const coverage=await page.evaluate(({passing,rendered})=>{
    const covered=new Set<Element>();
    for(const target of [...passing,...rendered.map(selector=>[selector])]){
     if(target.length!==1||typeof target[0]!=='string')throw new Error('Single document selector required for exact contrast coverage');
     const nodes=document.querySelectorAll(target[0]);if(nodes.length!==1)throw new Error('One actual contrast node per receipt required');covered.add(nodes[0]!);
    }
    return [...document.querySelectorAll('#view-content .chart-card-status.status-high, #view-content .chart-card-trend.trend-bad')].every(node=>covered.has(node));
   },{passing:result.passes.map(node=>node.target),rendered:renderedProofs.map(proof=>proof.target)});
   expect(coverage,theme+': every actual high badge and adverse trend has an axe pass or rendered contrast proof').toBe(true);expect(result.trends.length).toBeGreaterThan(0);for(const trend of result.trends)expect(trend.opacity).toBe('1');
   expect(await profile(page,artifact.state)).toEqual(baseline);receipts.push({theme,styles,result,renderedProofs});
  }
  expect(errors).toEqual([]);expect(external).toEqual([]);expect(csp).toEqual([]);
 }finally{await info.attach('category-six-theme-contrast',{body:JSON.stringify({buildId:artifact.buildId,project:info.project.name,receipts,errors,external,csp,scope:'Actual laboratory cards, six themes, exact semantic red and geometry properties, axe status/trend passes or strict actual rendered gradient pixel proofs after finite animations; complete profile unchanged.'},null,2),contentType:'application/json'});await server.close();}
});
