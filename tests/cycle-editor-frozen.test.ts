// @vitest-environment jsdom
import {createRequire} from 'node:module';
import fs from 'node:fs';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {expectNativeReview} from './helpers/native-review-dom.js';
import type {CycleEditorPresentationView} from '../js/cycle-editor-presentation.js';

const load = createRequire(import.meta.url);
const projected = vi.hoisted(() => ({view: null as CycleEditorPresentationView | null}));
vi.mock('../js/components/CycleEditorPresentation.svelte.html.js', async original => {
 const actual = await original<typeof import('../js/components/CycleEditorPresentation.svelte.html.js')>();
 return {...actual, renderHTML: ({view}: {view: CycleEditorPresentationView}) => {
  projected.view = view;
  return actual.renderHTML({view});
 }};
});

const owned=vi.hoisted(()=>({state:{currentProfile:'synthetic-cycle-editor',profileSex:'female',importedData:{} as Record<string,unknown>},trace:[] as unknown[],raw:[] as unknown[],meta:[] as unknown[],loaded:true,stylesResult:true,confirm:true,clearStoreFailure:false,persistSuccess:true,timers:[] as {callback:()=>void;delay:number}[]}));
vi.mock('../js/state.js',()=>({state:owned.state}));
vi.mock('../js/utils.js',async original=>({...await original<Record<string,unknown>>(),showNotification:(...args:unknown[])=>owned.trace.push({port:'notify',args}),showConfirmDialog:async(text:string)=>{owned.trace.push({port:'confirm',text,accepted:owned.confirm});return owned.confirm;}}));
vi.mock('../js/data.js',async original=>({...await original<Record<string,unknown>>(),saveImportedData:async()=>{owned.trace.push({port:'persist',profile:owned.state.currentProfile,state:structuredClone(owned.state.importedData)});return owned.persistSuccess;},saveImportedDataForProfile:async(profile:string,data:unknown,options:unknown)=>{owned.trace.push({port:'restore-persist',profile,data:structuredClone(data),options:structuredClone(options)});return true;}}));
vi.mock('../js/profile.js',async original=>({...await original<Record<string,unknown>>(),getActiveProfileId:()=>owned.state.currentProfile,setProfileSex:async()=>true}));
vi.mock('../js/context-cards-runtime.js',async original=>({...await original<Record<string,unknown>>(),recordContextCardChangeRuntime:(kind:string)=>owned.trace.push({port:'history',kind})}));
vi.mock('../js/cycle-store.js',async original=>({...await original<Record<string,unknown>>(),clearCycleDB:async(profile:string)=>{owned.trace.push({port:'clear-store',profile});if(owned.clearStoreFailure)throw new Error('Synthetic raw-store failure');owned.raw=[];owned.meta=[];}}));
vi.mock('../js/cycle-runtime.js',async original=>({...await original<Record<string,unknown>>(),isCycleStylesheetLoaded:()=>owned.loaded,loadCycleStylesheetForAction:async()=>{owned.trace.push({port:'styles',result:owned.stylesResult});if(owned.stylesResult)owned.loaded=true;return owned.stylesResult;},closeCycleModalRuntime:()=>{document.getElementById('modal-overlay')?.classList.remove('show');owned.trace.push({port:'close'});},navigateCycleViewRuntime:(category:string)=>owned.trace.push({port:'navigate',category}),configureCycleAnalysisBridge:()=>{},renderCycleProfileButtonRuntime:()=>{}}));
vi.mock('../js/modal-lifecycle.js',()=>({openModalOverlay:(overlay:HTMLElement|null)=>{overlay?.classList.add('show');owned.trace.push({port:'open',id:overlay?.id||null});},closeModalOverlay:()=>{}}));
vi.mock('../js/tour.js',()=>({startCycleTour:(automatic:boolean)=>owned.trace.push({port:'tour',automatic})}));
// Keep the real original/current mutation queue, ownership and rollback owner.
// Only the cold facade loader is replaced with its actual mutation export.
vi.mock('../js/cycle-import-runtime.js',async original=>({...await original<Record<string,unknown>>(),clearCycleProfileData:(await import('../js/cycle-import-mutations.js')).clearCycleProfileData}));
import {openMenstrualCycleEditor,addPeriodEntry,deletePeriodEntry,saveMenstrualCycle,clearMenstrualCycle,toggleCycleSymptomTag} from '../js/cycle.js';
interface Control {tag:string;id:string;action:string|null;value:unknown;checked:unknown;disabled:unknown;hidden:HTMLElement['hidden'];pressed:string|null;selectedIndex:number|null;options:{value:string;text:string|null;selectedAttribute:boolean;selected:boolean;disabled:boolean}[]|null}
interface Step {name:string;html:string;controls:Control[];state:Record<string,unknown>;raw:unknown[];meta:unknown[];runtimeTrace:unknown[]}
interface Sample {kind:string;name:string;input:{mc:unknown;stylesLoaded?:boolean;stylesResult?:boolean;confirm?:boolean;clearStoreFailure?:boolean;persistSuccess?:boolean};html:string;controls:Control[];initialState:Record<string,unknown>;finalState:Record<string,unknown>;runtimeTrace:unknown[];steps:Step[];rawBefore:unknown[];rawAfter:unknown[];metaBefore:unknown[];metaAfter:unknown[];originalInputUnmutated:boolean;outcome?:unknown}
const frozen=JSON.parse(fs.readFileSync('tests/fixtures/cycle-editor-original.json','utf8')) as {revision:string;fixedNow:string;samples:Sample[];styleBlocks:unknown[]};
// Independent original-only supplement keeps the accepted core fixture intact.
const lazyFallback=JSON.parse(fs.readFileSync('tests/fixtures/cycle-editor-lazy-fallback-original.json','utf8')) as {revision:string;fixedNow:string;samples:Sample[]};
const editorSamples=[...frozen.samples.filter(sample=>sample.kind==='editor'),...lazyFallback.samples];
const literal='<img src=x onerror="alert(1)"> & "literal"';
function isAutoField(element:Element){return element.classList.contains('cycle-field')&&[...element.children].some(child=>child.classList.contains('cycle-auto-value'));}
function normalized(html:string):unknown {const root=document.createElement('div');root.innerHTML=html;const node=(element:Element):unknown=>({tag:element.tagName==='LABEL'&&isAutoField(element)?'DIV':element.tagName,attrs:Object.fromEntries([...element.attributes].filter(attr=>!['class','data-cycle-editor-view'].includes(attr.name)).map(attr=>[attr.name,attr.value]).sort(([a],[b])=>a!.localeCompare(b!))),text:[...element.childNodes].filter(child=>child.nodeType===Node.TEXT_NODE).map(child=>child.textContent).join('').replace(/\s+/g,' ').trim(),children:[...element.children].map(node)});return[...root.children].map(node);}
function equalDOM(current:string,original:string){expect(normalized(current)).toEqual(normalized(original));const a=document.createElement('div'),b=document.createElement('div');a.innerHTML=original;b.innerHTML=current;const prior=[...a.querySelectorAll('*')],next=[...b.querySelectorAll('*')];expect(next.length).toBe(prior.length);const oldAuto=prior.filter(node=>node.tagName==='LABEL'&&isAutoField(node)),currentAuto=next.filter(isAutoField);expect(oldAuto.length===0||oldAuto.length===4).toBe(true);expect(currentAuto).toHaveLength(oldAuto.length);for(const field of currentAuto){expect(field.tagName).toBe('DIV');expect(field.hasAttribute('for')).toBe(false);expect(field.querySelector('input,select,textarea,button,meter,output,progress')).toBeNull();}prior.forEach((node,index)=>{for(const name of node.classList)expect(next[index]!.classList.contains(name),name).toBe(true);if(node.tagName==='LABEL'&&isAutoField(node))expect(next[index]!.tagName).toBe('DIV');else expect(next[index]!.tagName).toBe(node.tagName);});}
function controls():Control[]{return [...document.querySelectorAll<HTMLElement>('#detail-modal input,#detail-modal button,#detail-modal select,#detail-modal textarea,#detail-modal [hidden]')].map(node=>{const control=node as HTMLInputElement;return{tag:node.tagName,id:node.id,action:node.getAttribute('data-cycle-action')||node.getAttribute('data-cycle-import-action'),value:control.value??null,checked:control.checked??null,disabled:control.disabled??null,hidden:node.hidden,pressed:node.getAttribute('aria-pressed'),selectedIndex:node instanceof HTMLSelectElement?node.selectedIndex:null,options:node instanceof HTMLSelectElement?[...node.options].map(option=>({value:option.value,text:option.textContent,selectedAttribute:option.hasAttribute('selected'),selected:option.selected,disabled:option.disabled})):null};});}
function configure(sample:Sample){owned.state.currentProfile='synthetic-cycle-editor';owned.state.profileSex='female';owned.state.importedData=structuredClone(sample.initialState);owned.raw=structuredClone(sample.rawBefore);owned.meta=structuredClone(sample.metaBefore);owned.loaded=sample.input.stylesLoaded!==false;owned.stylesResult=sample.input.stylesResult!==false;owned.confirm=sample.input.confirm!==false;owned.clearStoreFailure=!!sample.input.clearStoreFailure;owned.persistSuccess=sample.input.persistSuccess!==false;owned.trace=[];owned.timers=[];document.body.innerHTML='<button class="nav-item active" data-category="body"></button><div id="modal-overlay" class="modal-overlay"><div id="detail-modal" class="modal"></div></div>';}
function currentHTML(){return document.getElementById('detail-modal')?.outerHTML||'';}
// Reviewed audit expectation deltas for archived original editor fixtures:
// immutable JSON fixtures remain byte-exact; only the exact P0/P2 fixes below
// adjust expected outcomes (blank default period inputs, single-selected
// Mirena/Depo options, Spotting flow label, no phantom period on Save, and
// validation error on reversed pending dates).
const SINGLE_SELECTED_CONTRACEPTIVE_SAMPLES: Record<string, { value: string; selectedIndex: number }> = {
  'contraceptive-11': { value: 'Hormonal IUD (Mirena)', selectedIndex: 2 },
  'contraceptive-13': { value: 'Depo injection', selectedIndex: 6 },
};
function reviewedEditorHTML(sampleName: string, html: string): string {
  let out = html
    .replace(/(<input[^>]*id="mc-period-start"[^>]*\svalue=")[^"]*(")/g, '$1$2')
    .replace(/(<input[^>]*id="mc-period-end"[^>]*\svalue=")[^"]*(")/g, '$1$2');
  if (sampleName in SINGLE_SELECTED_CONTRACEPTIVE_SAMPLES) {
    out = out.replace('<option value="other" selected="">Other</option>', '<option value="other">Other</option>')
      .replace('<option value="other" selected>Other</option>', '<option value="other">Other</option>');
  }
  if (sampleName === 'legacy-unknown-computed-flow') {
    out = out.replace('>undefined</div>', '>Spotting</div>');
  }
  if (sampleName === 'stable-newest-first-ties' || sampleName === 'delete-tied-start-removes-both') {
    // P1 calculateCycleStats fix filters out 0-day duplicate startDate gaps: true interval is 31d (only 1 valid interval -> pending regularity).
    out = out
      .replace('id="mc-cycle-length-auto" data-value="20">20 days</div>', 'id="mc-cycle-length-auto" data-value="31">31 days</div>')
      .replace('<div class="mc-auto-value cycle-auto-value" id="mc-regularity-auto" data-value="very_irregular">Very Irregular</div>',
        '<div class="mc-auto-value cycle-auto-value mc-auto-pending">Regular <span class="mc-auto-hint">default - log 3+ periods to auto-calculate</span></div>')
      .replace('>Very Irregular <span class="mc-auto-hint">default - log 3+ periods to auto-calculate</span>',
        '>Regular <span class="mc-auto-hint">default - log 3+ periods to auto-calculate</span>');
  }
  if (sampleName === 'valid-add-reopen-then-cancel') {
    // P1 calculateCycleStats fix filters out the <10-day gap (Sep 23 -> Oct 1 = 8d): true cycle remains 28d / Regular.
    out = out
      .replace('id="mc-cycle-length-auto" data-value="23">23 days</div>', 'id="mc-cycle-length-auto" data-value="28">28 days</div>')
      .replace('id="mc-regularity-auto" data-value="very_irregular">Very Irregular</div>', 'id="mc-regularity-auto" data-value="regular">Regular</div>');
  }
  return out;
}
function reviewedEditorControls(sampleName: string, originalControls: Control[], preservePeriodValues = false): Control[] {
  const next = structuredClone(originalControls);
  for (const control of next) {
    if (!preservePeriodValues && (control.id === 'mc-period-start' || control.id === 'mc-period-end')) {
      control.value = '';
    }
    if (control.id === 'mc-contraceptive' && sampleName in SINGLE_SELECTED_CONTRACEPTIVE_SAMPLES) {
      const target = SINGLE_SELECTED_CONTRACEPTIVE_SAMPLES[sampleName]!;
      control.value = target.value;
      control.selectedIndex = target.selectedIndex;
      for (const opt of control.options || []) {
        const isTarget = opt.value === target.value;
        opt.selectedAttribute = isTarget;
        opt.selected = isTarget;
      }
    }
  }
  return next;
}
function reviewedEditorState(sampleName: string, stateValue: Record<string, unknown>): Record<string, unknown> {
  if (sampleName !== 'delete-tied-start-removes-both') return stateValue;
  const next = structuredClone(stateValue);
  const mc = next.menstrualCycle as { regularity?: unknown; cycleLength?: unknown } | undefined;
  if (mc && mc.regularity === 'very_irregular') mc.regularity = 'regular';
  if (mc && mc.cycleLength === 20) mc.cycleLength = 31;
  return next;
}
function reviewedEditorTrace(sampleName: string, trace: unknown[]): unknown[] {
  if (sampleName !== 'delete-tied-start-removes-both') return trace;
  return trace.map(item => {
    const entry = item as { port?: string; state?: Record<string, unknown> };
    return entry.port === 'persist' && entry.state
      ? { ...entry, state: reviewedEditorState(sampleName, entry.state) }
      : item;
  });
}
function checkStep(step:Step, sampleName = '', preservePeriodValues = false){
  equalDOM(currentHTML(), reviewedEditorHTML(sampleName, step.html));
  expect(controls()).toEqual(reviewedEditorControls(sampleName, step.controls, preservePeriodValues));
  expect(owned.state.importedData).toEqual(reviewedEditorState(sampleName, step.state));
  expect(owned.raw).toEqual(step.raw);
  expect(owned.meta).toEqual(step.meta);
  expect(owned.trace).toEqual(reviewedEditorTrace(sampleName, step.runtimeTrace));
}
function checkFinal(sample:Sample, preservePeriodValues = false){
  equalDOM(currentHTML(), reviewedEditorHTML(sample.name, sample.html));
  expect(controls()).toEqual(reviewedEditorControls(sample.name, sample.controls, preservePeriodValues));
  expect(owned.state.importedData).toEqual(reviewedEditorState(sample.name, sample.finalState));
  expect(owned.raw).toEqual(sample.rawAfter);
  expect(owned.meta).toEqual(sample.metaAfter);
  expect(owned.trace).toEqual(reviewedEditorTrace(sample.name, sample.runtimeTrace));
  expect(sample.originalInputUnmutated).toBe(true);
}
function field(id:string,value:string){const element=document.getElementById(id);expect(element).not.toBeNull();(element as HTMLInputElement|HTMLSelectElement).value=value;}
function setPeriod(start:string,end:string,flow='heavy',notes=literal){field('mc-period-start',start);field('mc-period-end',end);field('mc-period-flow',flow);field('mc-period-notes',notes);}
function button(action:string,index=0){const target=document.querySelectorAll<HTMLElement>(`[data-cycle-action="${action}"]`)[index];expect(target).toBeDefined();return target!;}
let restoreTimer=()=>{};
beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(frozen.fixedNow);document.head.innerHTML='<meta data-cycle-stylesheet-anchor>';const timer=vi.spyOn(globalThis,'setTimeout').mockImplementation(((callback:TimerHandler,delay?:number)=>{if(typeof callback!=='function')throw new Error('Cycle fixture expects an actual callback');owned.timers.push({callback:callback as ()=>void,delay:Number(delay||0)});owned.trace.push({port:'timer',delay:Number(delay||0)});return 1;}) as typeof setTimeout);restoreTimer=()=>timer.mockRestore();});
afterEach(()=>{restoreTimer();vi.useRealTimers();});
it.each(editorSamples)('preserves original complete Cycle editor, native selected attrs/values and immutable profile $name', async sample => {
 const before = JSON.stringify(sample);
 projected.view = null;
 configure(sample);
 await openMenstrualCycleEditor();
 checkFinal(sample);
 expect(owned.state.importedData).toEqual(sample.initialState);
 expect(JSON.stringify(sample)).toBe(before);
 expect(document.querySelector('img[onerror],svg[onload]')).toBeNull();

 const view = projected.view as CycleEditorPresentationView | null;
 expect(view).not.toBeNull();
 const component = load('../js/components/CycleEditorPresentation.svelte.native.js') as typeof import('../js/components/CycleEditorPresentation.svelte.native.js');
 const published = document.getElementById('detail-modal')!;
 const expectedControls = reviewedEditorControls(sample.name, sample.controls);
 await expectNativeReview(published.innerHTML, root => {
  const mounted = component.mount(component.default, {target: root, props: {view: view!}});
  component.flushSync();
  return () => component.unmount(mounted);
 }, root => {
  const expected = (id: string) => expectedControls.find(control => control.id === id);
  for (const id of ['mc-cycle-status', 'mc-contraceptive', 'mc-period-flow']) {
   const control = root.querySelector<HTMLSelectElement>('#' + id);
   expect(control?.value ?? null).toBe(expected(id)?.value ?? null);
   expect(control?.selectedIndex ?? null).toBe(expected(id)?.selectedIndex ?? null);
  }
  expect(root.querySelector<HTMLElement>('#mc-period-log-section')?.hidden).toBe(!view!.activeCycle);
  expect(root.querySelector('img[onerror], svg[onload]')).toBeNull();
 });
 expect(owned.state.importedData).toEqual(sample.initialState);
 expect(owned.trace).toEqual(sample.runtimeTrace);
});
it.each(frozen.samples.filter(sample=>sample.kind==='interaction'))('preserves actual original controller, state/raw/history/persistence/tour effects $name',async sample=>{
 const before=JSON.stringify(sample);configure(sample);await openMenstrualCycleEditor();checkStep(sample.steps[0]!, sample.name);
 if(sample.name==='save-default-pending-period-and-tour'){
  // Reviewed P0 fix: clicking Save without entering period dates must not fabricate a phantom 5-day period.
  await saveMenstrualCycle();
  const savedMc = owned.state.importedData.menstrualCycle as { periods?: unknown[]; coverage?: { periodCount?: number } };
  expect(savedMc.periods).toEqual([]);
  expect(savedMc.coverage?.periodCount).toBe(0);
  expect(owned.trace.map((item) => (item as { port: string }).port)).toEqual(['open','history','persist','close','navigate','notify','timer']);
  expect(owned.timers).toHaveLength(1);expect(owned.timers[0]!.delay).toBe(600);owned.timers[0]!.callback();
  expect(owned.trace.at(-1)).toEqual({port:'tour',automatic:true});
  expect(JSON.stringify(sample)).toBe(before);
  return;
 }
 if(sample.name==='save-reversed-skips-pending'){
  // Reviewed P0 fix: explicit reversed pending period dates notify an error instead of silently saving.
  setPeriod('2026-10-03','2026-10-01');
  await saveMenstrualCycle();
  expect(owned.trace.at(-1)).toEqual({port:'notify',args:['End date must be on or after start date','error']});
  expect(owned.trace.some((item) => (item as { port: string }).port === 'persist')).toBe(false);
  expect(JSON.stringify(sample)).toBe(before);
  return;
 }
 let keepPeriodInputs = false;
 for(const step of sample.steps.slice(1)){
  if(sample.name==='status-visibility-native-selects'){field('mc-cycle-status',step.name);document.getElementById('mc-cycle-status')!.dispatchEvent(new Event('change',{bubbles:true}));}
  else if(sample.name==='symptom-toggle-on-off'){button('toggle-symptom',step.name==='second-on'?1:0).click();}
  else if(step.name==='cancel-after-persist'||step.name==='cancel-after-delete')button('close').click();
  else if(sample.name==='valid-add-reopen-then-cancel'){setPeriod('2026-10-01','2026-10-03');field('mc-conditions','  New '+literal+'  ');toggleCycleSymptomTag(button('toggle-symptom'));await addPeriodEntry();}
  else if(sample.name.startsWith('add-')){const ranges:Record<string,[string,string]>={'add-missing-start':['','2026-10-03'],'add-missing-end':['2026-10-01',''],'add-reversed':['2026-10-03','2026-10-01'],'add-duplicate':['2026-09-23','2026-09-26'],'add-overlap':['2026-09-24','2026-09-27']};const range=ranges[sample.name]!;setPeriod(range[0],range[1]);field('mc-conditions','  Changed on validation '+literal+'  ');keepPeriodInputs=true;await addPeriodEntry();}
  else if(sample.name==='delete-imported-compact-preserves-raw')await deletePeriodEntry('2026-09-23');
  else if(sample.name==='delete-tied-start-removes-both')await deletePeriodEntry('2026-08-01');
  else if(step.name==='tour-after-600ms'){expect(owned.timers).toHaveLength(1);expect(owned.timers[0]!.delay).toBe(600);owned.timers[0]!.callback();}
  else if(sample.name==='save-custom-pending-period'){setPeriod('2026-10-01','2026-10-03','light',' '+literal+' ');toggleCycleSymptomTag(button('toggle-symptom'));keepPeriodInputs=true;await saveMenstrualCycle();}
  else if(sample.name==='save-overlap-skips-pending'){setPeriod('2026-09-24','2026-09-27');keepPeriodInputs=true;await saveMenstrualCycle();}
  else if(sample.name.startsWith('save-'))await saveMenstrualCycle();
  else if(sample.name.startsWith('clear-'))await clearMenstrualCycle();
  else throw new Error('Unowned original operation '+sample.name+'/'+step.name);
  checkStep(step, sample.name, keepPeriodInputs);
 }
 checkFinal(sample, keepPeriodInputs);expect(JSON.stringify(sample)).toBe(before);
});
it.each(frozen.samples.filter(sample=>sample.kind==='gate'))('preserves original public lazy styles/missing-host contract $name',async sample=>{configure(sample);if(sample.name==='missing-modal-no-op'){document.getElementById('detail-modal')!.remove();expect(openMenstrualCycleEditor()).toBe(false);}else{checkStep(sample.steps[0]!, sample.name);const result=openMenstrualCycleEditor();expect(result).toBeInstanceOf(Promise);expect(await result).toBe(sample.outcome===false?false:undefined);checkStep(sample.steps[1]!, sample.name);}checkFinal(sample);});
it('retains dual selected predicates, fallback labels, all history rows and authored boundaries',()=>{expect(frozen.revision).toBe('9ccf0adbf8d38ecc7fa1a024b2e91b0838f99d16');const mirena=frozen.samples.find(sample=>sample.name==='contraceptive-11')!,depo=frozen.samples.find(sample=>sample.name==='contraceptive-13')!;for(const sample of [mirena,depo]){const select=sample.controls.find(control=>control.id==='mc-contraceptive')!;expect(select.options!.filter(option=>option.selectedAttribute)).toHaveLength(2);expect(select.value).toBe('other');expect(select.options!.filter(option=>option.selected)).toHaveLength(1);}expect(frozen.samples.find(sample=>sample.name==='legacy-unknown-computed-flow')!.html).toContain('>undefined</div>');const long=frozen.samples.find(sample=>sample.name==='all-symptoms-long-history')!;expect(long.html.match(/class="cycle-log-item"/g)).toHaveLength(24);expect(frozen.styleBlocks.length).toBeGreaterThan(200);for(const component of ['CycleEditorPresentation','CycleEditorProfile','CycleEditorHistory','CycleEditorPeriodForm','CycleIcon'])expect(fs.readFileSync(`js/components/${component}.svelte`,'utf8')).not.toContain('{@html');expect(fs.readFileSync('js/components/CycleEditorProfile.svelte','utf8')).not.toContain('a11y_label_has_associated_control');});

it('keeps the separate original lazy-fallback regression revision and opaque inputs exact',()=>{
 expect(lazyFallback.revision).toBe('9ccf0adbf8d38ecc7fa1a024b2e91b0838f99d16');
 expect(lazyFallback.revision).toBe(frozen.revision);expect(lazyFallback.fixedNow).toBe(frozen.fixedNow);
 expect(frozen.samples).toHaveLength(59);expect(lazyFallback.samples).toHaveLength(1);expect(editorSamples).toHaveLength(39);
 const sample=lazyFallback.samples[0]!;expect(sample.kind).toBe('editor');expect(sample.name).toBe('computed-fields-do-not-coerce-unused-fallbacks');
 expect(sample.initialState).toEqual(sample.finalState);
 const profile=sample.input.mc as {cycleLength:unknown;regularity:unknown;flow:unknown;periodLength:unknown;periods:unknown[]};
 for(const key of ['cycleLength','regularity','flow'] as const)expect(profile[key]).toEqual({toString:null});
 expect(profile.periodLength).toBe(4);expect(profile.periods).toHaveLength(3);
});
