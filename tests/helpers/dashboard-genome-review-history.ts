import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {stripTypeScriptTypes} from 'node:module';
import {createHash} from 'node:crypto';
import * as ts from 'typescript/unstable/ast';
import {withParsedSource} from '../../scripts/native-typescript-ast.js';
import {assertCompiledSvelteOwner} from './compiled-svelte-graph.js';
import pins from '../fixtures/migration-review-dashboard-genome/source-pins.json' with {type:'json'};
const archive=path.join(import.meta.dirname,'../fixtures/migration-review-dashboard-genome');
const sha=(source:string)=>createHash('sha256').update(source).digest('hex');
function pinned(name:keyof typeof pins.historical):string {
 const source=readFileSync(path.join(archive,name),'utf8');assert.equal(sha(source),pins.historical[name],'Recovered original historical bytes: '+name);return source;
}
function executable(input:string,typescript=false):{code:string;renderName:string|null}{
 let code=typescript?stripTypeScriptTypes(input):input;
 return withParsedSource(code,'historical-genome.js',source=>{
  const edits:{start:number;end:number}[]=[];let renderName:string|null=null;
  for(const node of source.statements){
   if(ts.isImportDeclaration(node))edits.push({start:node.getStart(source),end:node.end});
   else if(ts.isExportDeclaration(node)){
    if(node.exportClause&&ts.isNamedExports(node.exportClause))for(const entry of node.exportClause.elements)if(entry.name.text==='renderHTML')renderName=(entry.propertyName??entry.name).text;
    edits.push({start:node.getStart(source),end:node.end});
   }else if(ts.isFunctionDeclaration(node)||ts.isVariableStatement(node))for(const modifier of node.modifiers??[])if(modifier.kind===ts.SyntaxKind.ExportKeyword)edits.push({start:modifier.getStart(source),end:modifier.end});
  }
  for(const edit of edits.reverse())code=code.slice(0,edit.start)+code.slice(edit.end);
  return{code,renderName};
 });
}
export function historicalGenomeController():string {
 return executable(pinned('dashboard-widget-renderers.ts.txt'),true).code;
}
/** The retired codec executes only against its independently frozen compiler
 * output in a test VM. No production module imports these evidence files. */
export function historicalGenomeRows(alter:(html:string)=>string):(view:unknown)=>string {
 pinned('DashboardGenomeRows.svelte.txt');
 const component=executable(pinned('DashboardGenomeRows.svelte.html.js.txt'));
 assert(component.renderName,'Historical exported renderer');
 const render=new vm.Script(component.code+'\n'+component.renderName).runInNewContext() as (props:unknown)=>string;
 const codec=executable(pinned('dashboard-genome-rows-presentation.ts.txt'),true);
 return new vm.Script(codec.code+'\nrenderDashboardGenomeRows').runInNewContext({renderHTML:(props:unknown)=>alter(render(props))}) as (view:unknown)=>string;
}
/** Source qualification is separate from the HTML and operation oracle. The
 * emitted source maps also bind actual SDK owners to their authored sources. */
/** Later quick-marker injection changes only its three owned boundary spans;
 * reconstruct the independently pinned complete Genome controller exactly. */
export function restoreReviewedGenomeQuickMarkerBoundary(source:string):string {
 // Qualify the exact Genome empty-state/profile-switch audit span before the immutable controller proof.
 const genomeAuditEdits=[[`  let _dashboardGenomeInFlight = { needsSnps: false, needsMtdna: false, needsEvidence: false };
  let _dashboardGenomePendingNeeds = { needsSnps: false, needsMtdna: false, needsEvidence: false };
  let _dashboardGenomeWaitingOwner: { profile: unknown; importedData: unknown } | null = null;
  function refreshDashboardGenomeWidgetWhenDataReady({ needsSnps = false, needsMtdna = false, needsEvidence = false, waitingOwner }: {needsSnps?:unknown;needsMtdna?:unknown;needsEvidence?:unknown;waitingOwner?: { profile: unknown; importedData: unknown } | null} = {}) {
    if (waitingOwner === undefined) {
      _dashboardGenomeWaitingOwner = { profile: state.currentProfile, importedData: state.importedData };
    } else {
      _dashboardGenomeWaitingOwner = waitingOwner;
    }
    if (_dashboardGenomeDataLoadPromise) {
      if (needsSnps && !_dashboardGenomeInFlight.needsSnps) _dashboardGenomePendingNeeds.needsSnps = true;
      if (needsMtdna && !_dashboardGenomeInFlight.needsMtdna) _dashboardGenomePendingNeeds.needsMtdna = true;
      if (needsEvidence && !_dashboardGenomeInFlight.needsEvidence) _dashboardGenomePendingNeeds.needsEvidence = true;
      return;
    }
    _dashboardGenomePendingNeeds = { needsSnps: false, needsMtdna: false, needsEvidence: false };
    _dashboardGenomeInFlight = { needsSnps: Boolean(needsSnps), needsMtdna: Boolean(needsMtdna), needsEvidence: Boolean(needsEvidence) };
    const loadPromise = Promise.all([
      needsSnps ? ensureSNPTable() : Promise.resolve(null),
      needsMtdna ? ensureHaplogroupTable() : Promise.resolve(null),
      needsEvidence ? loadDnaModule() : Promise.resolve(null),
    ])
      .then(() => {
        _dashboardGenomeInFlight = { needsSnps: false, needsMtdna: false, needsEvidence: false };
        _dashboardGenomeEvidence = getDashboardGenomeEvidence();
        const pending = _dashboardGenomePendingNeeds;
        _dashboardGenomePendingNeeds = { needsSnps: false, needsMtdna: false, needsEvidence: false };
        const owner = _dashboardGenomeWaitingOwner;
        _dashboardGenomeWaitingOwner = null;
        const ownerStillActive = !!owner && state.currentProfile === owner.profile && state.importedData === owner.importedData;
        const nextSnps = pending.needsSnps && !getDashboardSnpTableCache();
        const nextMtdna = pending.needsMtdna && !getDashboardHaplogroupTableCache();
        const nextEvidence = pending.needsEvidence && !_dashboardGenomeEvidence;
        if (ownerStillActive) {
          const body = document.querySelector?.('.dashboard-widget[data-widget-id="genome"] .dashboard-widget-body');
          if (body) body.innerHTML = renderDashboardGenomeWidget();
        }
        _dashboardGenomePendingNeeds = { needsSnps: false, needsMtdna: false, needsEvidence: false };
        _dashboardGenomeDataLoadPromise = null;
        if (nextSnps || nextMtdna || nextEvidence) {
          refreshDashboardGenomeWidgetWhenDataReady({
            needsSnps: nextSnps,
            needsMtdna: nextMtdna,
            needsEvidence: nextEvidence,
            waitingOwner: ownerStillActive ? owner : null,
          });
        }
      })
      .catch(() => { _dashboardGenomeDataLoadPromise = null; });
    _dashboardGenomeDataLoadPromise = loadPromise;
    void loadPromise.finally(() => {
      if (_dashboardGenomeDataLoadPromise === null) {
        _dashboardGenomeInFlight = { needsSnps: false, needsMtdna: false, needsEvidence: false };
        _dashboardGenomePendingNeeds = { needsSnps: false, needsMtdna: false, needsEvidence: false };
        _dashboardGenomeWaitingOwner = null;
      }
    });
  }

  function projectDashboardGenomeWidget(): DashboardGenomeWidgetView {
    const genetics = state.importedData?.genetics as GenomeGenetics | null | undefined;
    const snps = genetics?.snps || {};
    const apoe = genetics?.apoe;
    const snpTable = getDashboardSnpTableCache() as Record<string,GenomeStored> | null;
    const haplogroupTable = getDashboardHaplogroupTableCache() as GenomeHaplogroupTable | null;
    const snpCount = Object.keys(snps).length;
    _dashboardGenomeEvidence ||= getDashboardGenomeEvidence();
    const hasGeneticsData = !!(snpCount || apoe || genetics?.mtdna);
    const needsSnps = !!snpCount && !snpTable;
    const needsMtdna = !!genetics?.mtdna && !haplogroupTable;
    const needsEvidence = hasGeneticsData && !_dashboardGenomeEvidence;
    if (!hasGeneticsData && !_dashboardGenomeEvidence) {
      return {kind:'empty',contributionHref:null};
    }`, `  function refreshDashboardGenomeWidgetWhenDataReady({ needsSnps = false, needsMtdna = false, needsEvidence = false }: {needsSnps?:unknown;needsMtdna?:unknown;needsEvidence?:unknown} = {}) {
    if (_dashboardGenomeDataLoadPromise) return;
    _dashboardGenomeDataLoadPromise = Promise.all([
      needsSnps ? ensureSNPTable() : Promise.resolve(null),
      needsMtdna ? ensureHaplogroupTable() : Promise.resolve(null),
      needsEvidence ? loadDnaModule() : Promise.resolve(null),
    ])
      .then(() => {
        _dashboardGenomeDataLoadPromise = null;
        _dashboardGenomeEvidence = getDashboardGenomeEvidence();
        const body = document.querySelector?.('.dashboard-widget[data-widget-id="genome"] .dashboard-widget-body');
        if (body) body.innerHTML = renderDashboardGenomeWidget();
      })
      .catch(() => { _dashboardGenomeDataLoadPromise = null; });
  }

  function projectDashboardGenomeWidget(): DashboardGenomeWidgetView {
    const genetics = state.importedData?.genetics as GenomeGenetics | null | undefined;
    const snps = genetics?.snps || {};
    const apoe = genetics?.apoe;
    const snpTable = getDashboardSnpTableCache() as Record<string,GenomeStored> | null;
    const haplogroupTable = getDashboardHaplogroupTableCache() as GenomeHaplogroupTable | null;
    const snpCount = Object.keys(snps).length;
    _dashboardGenomeEvidence ||= getDashboardGenomeEvidence();
    const needsSnps = !!snpCount && !snpTable;
    const needsMtdna = !!genetics?.mtdna && !haplogroupTable;
    const needsEvidence = !_dashboardGenomeEvidence;`]] as const;
 for(const [current,previous] of genomeAuditEdits){assert.equal(source.split(current).length,2,'Exactly one reviewed genome audit span');source=source.replace(current,previous);}
 // Qualify the reviewed context-cards/AI-assembly audit fix preserving local dashboard mtDNA comparison when AI toggles are off.
 assert.equal(sha(source),'3a8c36168278e1478389b7911df58cd3694ce5a3f487562c96c486ab9f7913a0','Complete reviewed context-cards-audit controller');
 const contextCardsAuditEdits=[
  ["() => (detectMtDNAMismatch as (genetics:unknown, options?: { ignoreContextToggles?: boolean })=>ReturnType<typeof detectMtDNAMismatch>)(genetics, { ignoreContextToggles: true }), _dashboardGenomeEvidence);", "() => (detectMtDNAMismatch as (genetics:unknown)=>ReturnType<typeof detectMtDNAMismatch>)(genetics), _dashboardGenomeEvidence);"],
 ] as const;
 for(const [current,previous] of contextCardsAuditEdits){assert.equal(source.split(current).length,2,'Exactly one reviewed context-cards-audit span');source=source.replace(current,previous);}
 // Qualify the reviewed wearables/biometrics audit fixes before the earlier preference/waist controller proof.
 assert.equal(sha(source),'a36b02863b83f9183e8afe0837d543bab3eeb73238cdb2d314d242bc82958dfc','Complete reviewed biometric-audit controller');
 const biometricAuditEdits=[
  ["import { sameBloodPressureObservation, wearableDisplayUnit } from './wearables-formatters.js';", "import { wearableDisplayUnit } from './wearables-formatters.js';"],
  ["    const sources = Object.entries(connections)\n      .filter(([id, conn]) => id !== 'manual' && id !== 'apple_health' && conn?.connectedAt && (conn?.accessToken || conn?.hasStoredCredentials) && !conn.needsReauth)\n      .map(([, conn]) => conn);", "    const sources = Object.values(connections).filter(conn => conn?.connectedAt && conn?.accessToken && !conn.needsReauth);"],
  ["      const unit = state.unitSystem === 'US' ? 'in' : 'cm';\n      if (!latest) return allowEmptyManual ? {id: metricId, label, value: '—', unit, change: '+ Log', empty: true} : null;", "      if (!latest) return allowEmptyManual ? {id: metricId, label, value: '—', unit: 'cm', change: '+ Log', empty: true} : null;\n      const unit = state.unitSystem === 'US' ? 'in' : 'cm';"],
  ["label: metricId === 'bp_systolic' && sameBloodPressureObservation(metric, summary?.metrics?.bp_diastolic) ? 'Blood pressure' : canon.label,", "label: metricId === 'bp_systolic' && summary?.metrics?.bp_diastolic ? 'Blood pressure' : canon.label,"],
 ] as const;
 for(const [current,previous] of biometricAuditEdits){assert.equal(source.split(current).length,2,'Exactly one reviewed biometric-audit span');source=source.replace(current,previous);}
 // Qualify the four exact shared-preference substitutions before the immutable controller proof.
 const preferenceEdits=[["import { DASHBOARD_MANUAL_BIOMETRIC_METRICS } from './dashboard-widgets.js';", "import { dashboardBiometricSelectionKey, DASHBOARD_MANUAL_BIOMETRIC_METRICS } from './dashboard-widgets.js';"], ["import { readDashboardPreferenceRaw, writeDashboardPreferenceRaw } from './dashboard-preference-store.js';\n", ""], ["readDashboardPreferenceRaw('biometrics')", "localStorage.getItem(dashboardBiometricSelectionKey())"], ["writeDashboardPreferenceRaw('biometrics', JSON.stringify(normalizeDashboardBiometricSelection(ids)))", "localStorage.setItem(dashboardBiometricSelectionKey(), JSON.stringify(normalizeDashboardBiometricSelection(ids)))"]] as const;
 for(const [current,previous] of preferenceEdits){assert.equal(source.split(current).length,2,'Exactly one reviewed preference owner span');source=source.replace(current,previous);}
 // Authenticate the complete new controller, then remove only the added waist boundary.
 assert.equal(sha(source),'20ad9d20392c833ddacbc6e2439fbf773c51b270927d826e857c5d4842e412d2','Complete reviewed waist-injected controller');
 const waistEdits=[["import {bodyMeasurementRecords, bodyPositionLabel, isBodyMeasurementId, measurementDateLabel, measurementNumber, waistToHeightRatio} from './body-measurement-model.js';\nimport {getProfileHeight} from './profile.js';\n", ""], ["      'abdominal_depth',\n", ""], ["    if (isBodyMeasurementId(metricId)) {\n      const latest = bodyMeasurementRecords(state.importedData, metricId)[0];\n      const label = metricId === 'waist' ? 'Waist' : 'Abdominal depth';\n      if (!latest) return allowEmptyManual ? {id: metricId, label, value: '—', unit: 'cm', change: '+ Log', empty: true} : null;\n      const unit = state.unitSystem === 'US' ? 'in' : 'cm';\n      const heightRatio = metricId === 'waist' ? waistToHeightRatio(latest.valueCm, getProfileHeight(state.currentProfile).height) : null;\n      return {id: metricId, label, value: measurementNumber(latest.valueCm, unit), unit,\n        change: `${bodyPositionLabel(latest.position)} · ${measurementDateLabel(latest.date)}${heightRatio !== null ? ` · Waist/height ${heightRatio.toFixed(2)}` : ''}`, empty: false};\n    }\n", ""]] as const;
 for(const [current,previous] of waistEdits){assert.equal(source.split(current).length,2,'Exactly one reviewed waist boundary span');source=source.replace(current,previous);}
 assert.equal(sha(source),'8df96b996aef9734e879dfcddf5d2b91e415d8f0465680f7e79792ff2ccdddcd','Complete reviewed quick-marker-injected controller');
 const edits=[
  ["import type {createDashboardQuickMarkerCore} from './dashboard-quick-marker-core.js';\n",''],
  ['export function createDashboardWidgetRenderers(deps: unknown, quickMarkers: ReturnType<typeof createDashboardQuickMarkerCore> | undefined = undefined) {','export function createDashboardWidgetRenderers(deps: unknown) {'],
  ['  const labRenderers = createDashboardLabWidgetRenderers({\n    markerHasData,\n    rerenderDashboardFromWidgetChange,\n  }, quickMarkers);','  const labRenderers = createDashboardLabWidgetRenderers({\n    markerHasData,\n    rerenderDashboardFromWidgetChange,\n  });'],
 ] as const;
 for(const [current,previous] of edits){
  assert.equal(source.split(current).length,2,'Exactly one reviewed quick-marker boundary span');
  source=source.replace(current,previous);
 }
 assert.equal(sha(source),pins.current['js/dashboard-widget-renderers.ts'],'Every prior Genome controller byte remains exact');
 return source;
}
export function qualifyCurrentGenomeSources():void {
 for(const [file,hash] of Object.entries(pins.original))assert.equal(sha(readFileSync(file,'utf8')),hash,'Immutable original Genome/child input: '+file);
 for(const [file,hash] of Object.entries(pins.current)){
  const current=readFileSync(file,'utf8');
  const qualified=file==='js/dashboard-widget-renderers.ts'?restoreReviewedGenomeQuickMarkerBoundary(current):current;
  assert.equal(sha(qualified),hash,'Reviewed actual Genome composition source: '+file);
 }
 for(const owner of ['DashboardGenomeWidget','DashboardGenomeRows','DashboardGenomeLoading','DashboardMtdnaPanel']){
   const source = 'js/components/' + owner + '.svelte';
   assertCompiledSvelteOwner(source, source + '.html.js');
 }
 const current=readFileSync('js/dashboard-widget-renderers.ts','utf8');
 assert.equal(current.includes('dashboardWidgetActionAttrs'),false,'Typed owner directly emits its two literal public Ask action attributes');
 assert(current.includes('return renderDashboardGenomeWidgetView(projectDashboardGenomeWidget());'));
 assert(current.includes('return projectDashboardMtdnaPanel(mtdna, haplogroupTable,'));
}
/** Expected trace transport removes only source-proven retired formatting
 * calls. The entire actual trace is compared unchanged by every caller. */
export function expectedCurrentGenomeTrace(original:readonly string[],counts:{actions:number;panels:number;loading:number}):string[]{
 const actions=original.filter(value=>value==='action:ask-genome-snp');
 const panels=original.filter(value=>value==='panel');
 const loading=original.filter(value=>/^loading:[0-9]+$/.test(value));
 assert.equal(actions.length,counts.actions,'Exact independent native Ask formatting count');
 assert.equal(panels.length,counts.panels,'Exact independent native child formatting count');
 assert.equal(loading.length,counts.loading,'Exact independent native loading formatting count');
 return original.filter(value=>value!=='action:ask-genome-snp'&&value!=='panel'&&!/^loading:[0-9]+$/.test(value));
}
