import type { GenotypeEntry } from './dna-genotype.js';
import type { SnpAnnotation, SnpCatalog } from './dna-evidence.js';
import type { DnaProfileData, GeneticsData, PendingDnaImport, SnpSource, StoredSnpCall } from './dna-runtime.js';
export interface RelevantSnpFinding extends SnpAnnotation {
  rsid: string; genotype: StoredSnpCall['genotype']; references: string[];
  presentation: ReturnType<typeof snpFindingPresentation>; evidenceProfile: ReturnType<typeof resolveSnpEvidenceProfile>; rank: number;
}
type UpsertSnpResult = { ok: false; error: string } | { ok: true; rsid: string; snp: StoredSnpCall };
interface GeneticsContextOptions {
  includeGenomeSummary?: boolean; includePriorityFindings?: boolean; includeSnpInventory?: boolean;
  includeEvidenceDetails?: boolean; maxPriorityFindings?: number;
  activeContextCards?: readonly string[] | null; ignoreContextToggles?: boolean;
}
interface ManualSnpRow { rsid: string; genotype: string; note: string; error?: string }

// dna.js — DNA storage, context assembly, and UI orchestration
import { getErrorMessage } from './caught-error.js';
import { invalidateLabContextCache, isInsightContextCardsEnabled, isLightSunContextEnabled, isSupplementsMedsContextEnabled } from './lab-context-settings.js';
import { state } from './state.js';
import { showNotification } from './utils.js';
import { geneticsCatalogSignature, resolveGeneticsAPOE, resolveGeneticsCompoundHets, recalculateGenetics, upsertGeneticsWithCatalog } from './genetics-mutations.js';
import { prepareGeneticsWrite, commitGeneticsWrite } from './genetics-record-store.js';
import { mergeGeneticsSnpStates, geneticsSnpRemoved, geneticsSnpAllowed, geneticsSnpMutationTime } from './genetics-snp-lifecycle.js';
import { publishGeneticsImport } from './genetics-import-events.js';
import { removeGeneticsScope, beginGeneticsMutation, stampGeneticsRecord, geneticsScopeRemoved } from './genetics-lifecycle.js';
import { closeModalOverlay } from './modal-lifecycle.js';
import { initDnaActionDelegates } from './dna-actions.js';
import { configureDnaModuleBridge } from './dna-runtime-bridge.js';
import {
  closeDNAImportPreview,
  configureDnaUi,
  openManualSnpModal,
  reimportDNA,
  renderGeneticsSection,
  showDNAImportPreview,
  toggleGeneticsCollapse,
  toggleGeneticsExpand,
} from './dna-ui.js';
import { findGenotypeInfo as findGenotypeInfoImpl, findGenotypeMatch, findSnpHint as findSnpHintImpl } from './dna-genotype.js';
import {
  detectDNAFile,
  isDNAFile,
  isDNAFileByContent,
  parseClinicalSnpReportTextWithTable,
  parseDNAFileWithTable,
} from './dna-parser.js';
import {
  cacheDnaSnpTable, clearPendingDnaImport, captureDnaImportOrigin, captureDnaReviewOrigin, isPendingDnaImportCurrent,
  confirmDnaDeleteDialog, getPendingDnaImport,
  isDnaLabImportRunning, logDnaDebugError, logDnaDebugWarn,
  loadGeneticsStylesheetForAction,
  navigateDnaRoute, openDnaChatPrompt, refreshDnaShell,
  refreshDnaSidebar,
  triggerDnaFilePicker, updateDnaChatNudge,
} from './dna-runtime.js';
import {
  HAPLOGROUP_LIST,
  closeMtDNAPreview,
  confirmMtDNAImport,
  deleteMtDNAData,
  detectMtDNAMismatch,
  ensureHaplogroupTable,
  handleMtDNAFile,
  loadHaplogroupTable,
  parseMtDNAMutations,
  resolveHaplogroup,
  setManualHaplogroup,
} from './dna-mtdna.js';
import {
  SNP_CATEGORY_LABELS, getSnpCategoryLabel, loadSnpCatalog, getCachedSnpCatalog,
  buildSnpAIInterpretationPrompt,
  dnaStudyReferenceLabel,
  mtdnaEvidenceIssueUrl,
  newSnpSuggestionIssueUrl,
  resolveSnpEvidenceProfile,
  snpEvidenceIssueUrl,
  snpFindingPresentation,
  snpFindingRank,
} from './dna-evidence.js';
export { detectDNAFile, isDNAFile, isDNAFileByContent };
export {
  closeDNAImportPreview,
  openManualSnpModal,
  reimportDNA,
  renderGeneticsSection,
  toggleGeneticsCollapse,
  toggleGeneticsExpand,
};
// ═══════════════════════════════════════════════
// PARSE DNA FILE
// ═══════════════════════════════════════════════
let _snpTable: SnpCatalog | null = null;
export { SNP_CATEGORY_LABELS, getSnpCategoryLabel };

function loadSNPTable(options: Parameters<typeof loadSnpCatalog>[0] = {}) {
  return loadSnpCatalog(options).then(data => {
    _snpTable = getCachedSnpCatalog() || data;
    cacheDnaSnpTable(_snpTable);
    invalidateLabContextCache();
    return _snpTable;
  });
}

export function parseClinicalSnpReportText(text: unknown, options: Parameters<typeof parseClinicalSnpReportTextWithTable>[2] = {}) {
  return parseClinicalSnpReportTextWithTable(text, _snpTable, options);
}

// Eagerly load SNP table when genetics data exists (e.g. after JSON import)
export function ensureSNPTable() {
  return state.importedData?.genetics ? loadSNPTable() : Promise.resolve(null);
}

// Catalog signature: { size, hash } over every sorted rsID and its complete
// catalog annotation. Stamped on
// genetics at import time and re-computed at render time so the genetics
// card can flag "catalog grew since your import — re-import to include
// new SNPs". Hash catches swap/replace cases that a raw size compare misses.
function _catalogSignature(snpTable: SnpCatalog | null | undefined) {
  return geneticsCatalogSignature(snpTable);
}

// Returns { matches: { rsid: { genotype, gene, variant, effect, note } }, source, totalLines, coverage }
export async function parseDNAFile(file: Parameters<typeof parseDNAFileWithTable>[0]) {
  // Force-fresh on every parse so a re-import after the catalog grew
  // (e.g. new SNP added to data/snp-health.json since this page loaded)
  // always sees the latest allowlist. The cache hit is fine for everything
  // else (rendering, re-rendering, dashboard tooltips); the import path
  // is the one place a stale cache silently drops valid SNPs.
  const snpTable = await loadSNPTable({ forceFresh: true });
  return parseDNAFileWithTable(file, snpTable);
}

// Single source of truth for "given a raw genotype call, what catalog entry
// does it correspond to". Exported so recommendations.js and any future
// consumer share the same lookup semantics.
export function findGenotypeInfo<Info>(entry: GenotypeEntry<Info> | null | undefined, genotype: unknown) {
  return findGenotypeInfoImpl(entry, genotype);
}

// Same strand-aware lookup, for entry.snpHints. Keyed identically to
// entry.genotypes, so the palindromic guard derived from the genotype set
// is correct here too.
export function findSnpHint<Hint>(entry: GenotypeEntry<unknown, Hint> | null | undefined, genotype: string | null | undefined) {
  return findSnpHintImpl(entry, genotype);
}

// ═══════════════════════════════════════════════
// APOE HAPLOTYPE RESOLUTION
// ═══════════════════════════════════════════════

// APOE is determined by two SNPs: rs429358 and rs7412
// rs429358 T→C = ε4 allele, rs7412 C→T = ε2 allele
// APOE haplotype from unphased genotypes — genotype-combination lookup
// Raw DNA files are UNPHASED (alleles aren't assigned to chromosomes),
// so we use the diploid genotype pair, not per-allele pairing.
// ε2: rs429358=T, rs7412=T | ε3: rs429358=T, rs7412=C | ε4: rs429358=C, rs7412=C
function resolveAPOE(matches: Record<string, Pick<StoredSnpCall, 'genotype'>>) {
  return resolveGeneticsAPOE(matches);
}

// ═══════════════════════════════════════════════
// STORAGE
// ═══════════════════════════════════════════════

// Defer the profile getter until Object.entries has been captured, as in the original loops.
function snpEffectCounts(readMatches: () => Record<string, StoredSnpCall>, apoeRsids: Set<string>) {
  let significant = 0, moderate = 0, mild = 0, normal = 0;
  for (const [rsid, data] of Object.entries(readMatches())) {
    if (apoeRsids.has(rsid)) continue;
    if (data.effect === 'significant') significant++;
    else if (data.effect === 'moderate') moderate++;
    else if (data.effect === 'mild') mild++;
    else if (data.effect === 'none') normal++;
  }
  return { significant, moderate, mild, normal };
}

function recalculateGeneticsSummary(genetics: GeneticsData | null | undefined) {
  recalculateGenetics(genetics, _snpTable);
}

function getCuratedSnpOverrides(genetics: GeneticsData | null | undefined) {
  return Object.fromEntries(
    Object.entries(genetics?.snps || {}).filter(([, snp]) => snp?.source && typeof snp.source === 'object')
  );
}

function prepareRawDnaImportResult(profileData: DnaProfileData | null | undefined, parseResult: PendingDnaImport) {
  const restoresRemovedGenome = geneticsScopeRemoved(profileData?.geneticsLifecycle, 'genome');
  const states = mergeGeneticsSnpStates(profileData?.geneticsSnpTombstones, null);
  const raw = Object.entries(parseResult.matches || {}), allowed = raw.filter(([id]) => !geneticsSnpRemoved(states, id));
  const suppressedRemovedCount = raw.length - allowed.length;
  const curatedOverrides = restoresRemovedGenome ? {} : getCuratedSnpOverrides(profileData?.genetics);
  const preservedOverrideCount = Object.keys(curatedOverrides).length;
  if (preservedOverrideCount === 0 && suppressedRemovedCount === 0 && !restoresRemovedGenome) return parseResult;
  const matches = Object.fromEntries(Object.entries({ ...Object.fromEntries(allowed), ...curatedOverrides }).filter(([id]) => !geneticsSnpRemoved(states, id)));
  return {
    ...parseResult,
    matches,
    coverage: { ...(parseResult.coverage || {}), found: Object.keys(matches).length } as PendingDnaImport['coverage'],
    rawMatchedCount: Number(parseResult.coverage?.found) || Object.keys(parseResult.matches || {}).length,
    preservedOverrideCount,
    suppressedRemovedCount,
    restoresRemovedGenome,
  };
}

export function upsertGeneticsSnp(profileData: DnaProfileData, rsidInput: unknown, genotypeInput: unknown, source: SnpSource = {}, options: { restoreGenome?: boolean } = {}): UpsertSnpResult {
  return upsertGeneticsWithCatalog(profileData, rsidInput, genotypeInput, source, _snpTable, Date.now(), { restoreRemoved: source.type == null || source.type === 'manual', restoreGenome: !!options.restoreGenome });
}

export function saveGeneticsData(profileData: DnaProfileData, parseResult: Pick<PendingDnaImport, 'matches' | 'source'> & Partial<Pick<PendingDnaImport, 'coverage'>>, options: { restoreRemovedGenome?: boolean } = {}) {
  const writtenAt = beginGeneticsMutation(profileData, 'snp', Date.now(), !!options.restoreRemovedGenome);
  const previous = profileData.genetics || null;
  const preservedMtDna = previous?.mtdna ? JSON.parse(JSON.stringify(previous.mtdna)) : null;
  const maternalHistory = previous?.mtdnaHistory ? structuredClone(previous.mtdnaHistory) : null;
  const states = mergeGeneticsSnpStates(profileData.geneticsSnpTombstones, null);
  const preservedAddedSnps = getCuratedSnpOverrides(previous);
  // Count effects for quick display (avoids needing SNP table at render time)
  const apoe = resolveAPOE(parseResult.matches);
  const apoeRsids = apoe ? new Set(['rs429358', 'rs7412']) : new Set<string>();
  const effects = snpEffectCounts(() => parseResult.matches, apoeRsids);  profileData.genetics = {
    source: parseResult.source,
    importDate: new Date().toISOString().slice(0, 10),
    coverage: parseResult.coverage,
    effects,
    snps: {},
    catalogVersion: _catalogSignature(_snpTable), updatedAt: writtenAt,
  };
  stampGeneticsRecord(profileData, profileData.genetics);
  for (const [rsid, data] of Object.entries(parseResult.matches)) {
    if (geneticsSnpRemoved(states, rsid)) continue;
    profileData.genetics.snps![rsid] = {
      genotype: data.genotype,
      normalizedGenotype: data.normalizedGenotype || findGenotypeMatch(_snpTable?.[rsid], data.genotype)?.key || data.genotype,
      gene: data.gene,
      variant: data.variant,
      category: data.category || null,
      markers: data.markers || [],
      effect: data.effect,
      valence: data.valence,
      evidence: data.evidence || _snpTable?.[rsid]?.evidence,
      relevance: data.relevance || _snpTable?.[rsid]?.relevance,
      note: data.note,
      updatedAt: geneticsSnpMutationTime(profileData, rsid, previous?.snps?.[rsid]),
    };
    stampGeneticsRecord(profileData, profileData.genetics.snps![rsid]!);
  }
  for (const [rsid, stored] of Object.entries(preservedAddedSnps)) {
    // Manual and report-derived calls are explicit user-curated overrides.
    // Keep them authoritative when a later raw-file import contains the same
    // rsID; otherwise re-importing can silently replace a clinically reported
    // genotype with a consumer-file call.
    if (geneticsSnpAllowed(states, rsid, stored)) profileData.genetics.snps![rsid] = stored;
  }
  if (preservedMtDna) profileData.genetics.mtdna = preservedMtDna;
  if (maternalHistory) profileData.genetics.mtdnaHistory = maternalHistory;
  if (apoe) {
    profileData.genetics.apoe = apoe;
  }
  recalculateGeneticsSummary(profileData.genetics);
}

export function deleteGeneticsData(profileData: DnaProfileData) {
  removeGeneticsScope(profileData, 'genome');
}

// Returns a one-line user-facing hint or null. "May" wording — the user's
// raw file may not actually contain the new rsIDs, so we don't promise
// anything specific.
function _geneticsStalenessHint(genetics: GeneticsData | null | undefined) {
  if (!_snpTable || !genetics) return null;
  const current = _catalogSignature(_snpTable);
  if (!current) return null;
  const stored = genetics.catalogVersion;
  if (stored && stored.hash === current.hash) return null;
  if (stored && current.size > stored.size) {
    const delta = current.size - stored.size;
    return `${delta} new SNP${delta === 1 ? '' : 's'} added to the catalog since your import — re-importing may include them.`;
  }
  if (stored) {
    return `Catalog has been updated since your import — re-importing may refresh your matches.`;
  }
  // Legacy import (pre-catalog-tracking): we can't tell precisely, but the
  // current catalog may include SNPs the user is missing.
  return `Re-importing may include any SNPs added to the catalog since your last import.`;
}

// ═══════════════════════════════════════════════
// CONTEXT ASSEMBLY
// ═══════════════════════════════════════════════

function resolveActiveContextCards(explicit: readonly string[] | null | undefined, ignoreContextToggles = false): readonly string[] {
  if (Array.isArray(explicit)) return explicit;
  if (ignoreContextToggles) return ['lightCircadian', 'diet', 'sleepRest', 'stress', 'exercise', 'diagnoses'];
  const cards: string[] = [];
  if (isLightSunContextEnabled()) cards.push('lightCircadian');
  if (isInsightContextCardsEnabled()) cards.push('diet', 'sleepRest', 'stress', 'exercise', 'diagnoses');
  if (isSupplementsMedsContextEnabled() && Array.isArray(state.importedData?.supplements) && state.importedData.supplements.length > 0 && !cards.includes('diagnoses')) {
    cards.push('diagnoses');
  }
  return cards;
}

// Build genetics context string for AI. Priority findings stay limited to
// effectful/protective SNPs relevant to current markers; callers can opt into
// a compact all-imported-SNP inventory for lookup questions.
export function buildGeneticsContext(genetics: GeneticsData | null | undefined, activeMarkerKeys?: readonly string[] | null, options: GeneticsContextOptions = {}) {
  if (!genetics) return '';
  if (!genetics.snps && !genetics.mtdna && !genetics.apoe) return '';

  const lines: string[] = [];
  const includeGenomeSummary = options.includeGenomeSummary !== false, includePriorityFindings = options.includePriorityFindings !== false;
  const includeSnpInventory = options.includeSnpInventory === true, includeEvidenceDetails = options.includeEvidenceDetails === true;
  const ignoreContextToggles = options.ignoreContextToggles === true, includeSnpDetails = includePriorityFindings || includeSnpInventory;
  const activeContextCards = resolveActiveContextCards(options.activeContextCards, ignoreContextToggles);
  const maxPriorityFindings = Number.isFinite(options.maxPriorityFindings) ? Math.max(0, Math.floor(options.maxPriorityFindings!)) : 12;

  // mtDNA haplogroup — always include when present
  if (includeGenomeSummary && genetics.mtdna) {
    const mt = genetics.mtdna, cLabel = mt.coupling ? mt.coupling.label : 'coupling unknown';
    lines.push(`mtDNA Haplogroup: ${mt.haplogroup} (${cLabel})`);
    if (mt.origin) lines.push(`Maternal lineage origin context: ${mt.origin}`);
    if (mt.details) lines.push(`Lineage context: ${mt.details}`);
    if (mt.coupling) {
      if (mt.coupling.description) lines.push(`Wallace coupling context: ${mt.coupling.description}`);
      if (mt.coupling.implications) lines.push(`Wallace lens implications: ${mt.coupling.implications}`);
      lines.push('Interpretation guide: use this as an evolutionary bioenergetics lens for plausible environment fit and self-observation, not as a direct measurement of personal coupling or proof that a climate causes symptoms.');
      const mismatch = (ignoreContextToggles || isLightSunContextEnabled() || isInsightContextCardsEnabled()) ? detectMtDNAMismatch(genetics, { ignoreContextToggles }) : null;
      if (mismatch && mismatch.mismatch) {
        lines.push(`ENVIRONMENT MISMATCH: ${mismatch.message}`);
        if (mismatch.implications) lines.push(`Implications: ${mismatch.implications}`);
      } else if (mismatch && !mismatch.mismatch) {
        lines.push(mismatch.message);
      }
    }
  }

  // APOE haplotype — always include
  if (includeGenomeSummary && genetics.apoe) lines.push(`APOE: ${genetics.apoe}`);

  // Group priority SNP findings by functional category. When opted in, the
  // compact inventory below lists every imported catalog call so chat can
  // confirm a normal/neutral SNP exists instead of treating it as missing data.
  const snpTable = _snpTable, apoeRsids = new Set(['rs429358', 'rs7412']);
  const byCategory: Record<string, string[]> = {}, inventory: string[] = [];
  const priorityFindings: Array<{ cat: string; rank: number; text: string }> = [];
  let hasSnpEvidenceContext = false, visibleSnpCount = 0;
  if (includeSnpDetails) {
    for (const [rsid, stored] of Object.entries(genetics.snps || {})) {
      if (!includeGenomeSummary && apoeRsids.has(rsid)) continue;
      visibleSnpCount++;
      const entry = snpTable?.[rsid];
      const genotypeInfo = entry ? findGenotypeInfo(entry, stored.genotype) : { effect: stored.effect, note: stored.note, valence: stored.valence };
      const cat = entry?.category || stored.category || 'other', gene = stored.gene || entry?.gene || rsid;
      const variant = stored.variant || entry?.variant || '', genotype = stored.genotype || '?';
      const effect = genotypeInfo?.effect || stored.effect || '', valence = genotypeInfo?.valence || stored.valence || '';
      const presentation = snpFindingPresentation(effect, valence);
      const evidenceProfile = resolveSnpEvidenceProfile(entry || stored, genotypeInfo || stored);
      hasSnpEvidenceContext = true;
      const apoeComponent = genetics.apoe && apoeRsids.has(rsid);
      if (includeSnpInventory) {
        const componentLabel = apoeComponent ? ', APOE component' : '';
        inventory.push(`${gene}${variant ? ' ' + variant : ''} ${rsid}: ${genotype} (${presentation.label}; evidence: ${evidenceProfile.evidenceLabel}; relevance: ${evidenceProfile.relevanceLabel}; ${getSnpCategoryLabel(cat)}${componentLabel})`);
      }

      // APOE component SNPs are not detailed as separate findings when the
      // combined haplotype is available; the optional inventory can still expose
      // the raw imported calls for lookup/confirmation.
      if (!includePriorityFindings || apoeComponent) continue;
      if (!genotypeInfo || (genotypeInfo.effect === 'none' && !['protective', 'informational'].includes(genotypeInfo.valence as string))) continue;

      // Filter to SNPs relevant to active markers (if provided), while preserving
      // non-lab context SNPs (markers: []) whose contextCards match enabled context cards.
      if (activeMarkerKeys && activeMarkerKeys.length > 0) {
        const markerKeys = entry?.markers || stored.markers || [];
        const hasRelevantMarker = markerKeys.some(m => activeMarkerKeys.includes(m));
        const contextCards = entry?.contextCards || [];
        const hasRelevantContext = markerKeys.length === 0 && activeContextCards.length > 0 && contextCards.some(c => activeContextCards.includes(c));
        if (!hasRelevantMarker && !hasRelevantContext) continue;
      }

      const evidenceScope = includeEvidenceDetails && evidenceProfile.scope ? ` Scope: ${evidenceProfile.scope}` : '';
      const relevanceContext = includeEvidenceDetails && evidenceProfile.context ? ` Interpretation context: ${evidenceProfile.context}` : '';
      priorityFindings.push({
        cat,
        rank: snpFindingRank(evidenceProfile, presentation),
        text: `${gene} ${variant}: ${genotype} — ${presentation.label}; ${genotypeInfo.note} [Evidence: ${evidenceProfile.evidenceLabel}. Relevance: ${evidenceProfile.relevanceLabel}.${evidenceScope}${relevanceContext}]`,
      });
    }
  }

  // Paired double-heterozygous summaries (phase unconfirmed in unphased imports)
  if (includePriorityFindings && genetics.snps) {
    for (const compound of resolveGeneticsCompoundHets(genetics.snps)) {
      if (activeMarkerKeys && activeMarkerKeys.length > 0 && !compound.markers.some(m => activeMarkerKeys.includes(m))) {
        continue;
      }
      priorityFindings.push({
        cat: compound.category,
        rank: 5,
        text: `${compound.gene} ${compound.label} (${compound.genotypes}) — unphased paired heterozygous finding (phase unconfirmed); ${compound.note} [Evidence: Strong / replicated if trans phase confirmed. Relevance: Health / lab context.]`,
      });
    }
  }

  priorityFindings.sort((a, b) => a.rank - b.rank || String(a.text).localeCompare(String(b.text)));
  for (const finding of priorityFindings.slice(0, maxPriorityFindings)) {
    if (!byCategory[finding.cat]) byCategory[finding.cat] = [];
    byCategory[finding.cat]!.push(finding.text);
  }

  for (const [cat, entries] of Object.entries(byCategory)) {
    lines.push(`${getSnpCategoryLabel(cat)} (${entries.length}): ${entries.join('; ')}`);
  }
  const omittedPriorityCount = Math.max(0, priorityFindings.length - maxPriorityFindings);
  if (omittedPriorityCount > 0) {
    lines.push(`${omittedPriorityCount} additional priority SNP finding${omittedPriorityCount === 1 ? '' : 's'} omitted from automatic context; ask about a gene or rsID for a focused interpretation.`);
  }
  if (includeSnpInventory && inventory.length > 0) {
    lines.push(`Imported SNP inventory for lookup (normal/no-impact calls are stored but not priority findings): ${inventory.join('; ')}`);
  }
  if (includeSnpDetails && hasSnpEvidenceContext) {
    lines.push('Genome evidence guide: direction, evidence strength, and relevance are separate; genotype alone is not diagnostic. Catalog annotations are a grounded baseline, not a limit on broader model knowledge; distinguish established evidence from inference.');
  }

  if (lines.length === 0) return '';
  const headerParts: string[] = [];
  // Stored source labels can be private filenames or paths. They stay in the
  // ordinary UI/evidence store, not in model context.
  if (includeSnpDetails && visibleSnpCount > 0) headerParts.push(`${visibleSnpCount} SNPs`);
  if (includeGenomeSummary && genetics.mtdna) headerParts.push(`mtDNA ${genetics.mtdna.haplogroup}`);
  const header = headerParts.length > 0 ? `GENETICS (${headerParts.join(', ')}):` : 'GENETICS:';
  return `${header}\n${lines.map(l => '- ' + l).join('\n')}`;
}

// Full genetics dump for when user explicitly asks about genetics
export function buildFullGeneticsContext(genetics: GeneticsData | null | undefined) {
  return buildGeneticsContext(genetics, null, {
    includeSnpInventory: true,
    includeEvidenceDetails: true,
    maxPriorityFindings: Number.MAX_SAFE_INTEGER,
  });
}

export function askAIAboutSnp(rsid: unknown) {
  const normalizedRsid = String(rsid || '').trim().toLowerCase();
  const stored = state.importedData?.genetics?.snps?.[normalizedRsid];
  const entry = _snpTable?.[normalizedRsid];
  return openDnaChatPrompt(buildSnpAIInterpretationPrompt(normalizedRsid, stored, entry));
}

// ═══════════════════════════════════════════════
// MANUAL / REPORT SNP IMPORT
// ═══════════════════════════════════════════════

export function parseManualSnpRows(singleRsid: unknown, singleGenotype: unknown, bulkText: unknown) {
  const rows: ManualSnpRow[] = [];
  const addRow = (rsid: unknown, genotype: unknown, note: unknown = '') => rows.push({ rsid: String(rsid || '').trim(), genotype: String(genotype || '').trim(), note: String(note || '').trim() });
  if (String(singleRsid || '').trim() || String(singleGenotype || '').trim()) addRow(singleRsid, singleGenotype);
  for (const rawLine of String(bulkText || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^(rs\d+)\s*[,;:\t ]\s*([ACGT]{1,2}|\d+\s*[\/|]\s*\d+)\b\s*(.*)$/i);
    if (match) addRow(match[1], match[2], match[3]);
    else rows.push({ rsid: '', genotype: '', note: line, error: `Could not read "${line}". Use: rs1801133 CC or rs8175347 6/7` });
  }
  return rows;
}

export async function saveManualSnpFromModal() {
  const origin = captureDnaImportOrigin();
  await loadSNPTable();
  if (!origin.current()) return;
  const rsid = (document.getElementById('manual-snp-rsid') as HTMLInputElement | null)?.value || '';
  const genotype = (document.getElementById('manual-snp-genotype') as HTMLInputElement | null)?.value || '';
  const bulk = (document.getElementById('manual-snp-bulk') as HTMLTextAreaElement | null)?.value || '';
  const label = (document.getElementById('manual-snp-source') as HTMLInputElement | null)?.value || 'Manual SNP entry';
  const rows = parseManualSnpRows(rsid, genotype, bulk);
  if (rows.length === 0) { showNotification('Add at least one rsID + genotype pair.', 'error'); return; }

  const { base, next: draftData } = prepareGeneticsWrite(origin.data);
  const accepted: UpsertSnpResult[] = [], errors: string[] = [];
  for (const [index, row] of rows.entries()) {
    if (row.error) { errors.push(`Line ${index + 1}: ${row.error}`); continue; }
    const source = { type: 'manual', label, rawText: [row.rsid, row.genotype, row.note].filter(Boolean).join(' ') || null };
    const result = upsertGeneticsSnp(draftData, row.rsid, row.genotype, source);
    if (!result.ok) errors.push(`${row.rsid || `Line ${index + 1}`}: ${(result as Extract<UpsertSnpResult, { ok: false }>).error || 'Could not save SNP'}`);
    else accepted.push(result);
  }
  if (accepted.length === 0) { showNotification(errors.slice(0, 3).join(' · ') || 'Could not save SNPs', 'error', 7000); return; }
  if (!await commitGeneticsWrite(origin.profileId, origin.data, base, draftData, origin.current)) return;
  if (!origin.current()) return;
  closeModalOverlay('dna-modal-overlay');
  const errorSuffix = errors.length ? ` (${errors.length} skipped)` : '';
  showNotification(`Saved ${accepted.length} SNP${accepted.length === 1 ? '' : 's'}${errorSuffix}`, errors.length ? 'info' : 'success', 5000);
  if (errors.length) logDnaDebugWarn('Manual SNP import skipped rows:', errors);
  refreshDnaSidebar();
  navigateDnaRoute('genome');
}

export async function importSnpReport() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.pdf,.txt,.csv,.text';
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    await handleSnpReportFile(file);
  };
  input.click();
}

export async function handleSnpReportFile(file: File) {
  const origin = captureDnaReviewOrigin();
  if (_dnaImportRunning) { showNotification('DNA import already in progress', 'info'); return false; }
  if (!await loadGeneticsStylesheetForAction() || !origin.current()) return false;
  _dnaImportRunning = true;
  try {
    showNotification('Reading SNP report...', 'info');
    await loadSNPTable({ forceFresh: true });
    let text = '';
    if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
      const { extractPDFTextFacade: extractPDFText } = await import('./pdfjs-loader.js');
      text = await extractPDFText(file);
    } else {
      text = await file.text();
    }
    if (!origin.current()) { _dnaImportRunning = false; return false; }
    const result: ReturnType<typeof parseClinicalSnpReportText> & { mergeSnps?: boolean; restoresRemovedGenome?: boolean } = parseClinicalSnpReportText(text, { source: file.name, fileName: file.name, type: 'pdf-report' });
    result.mergeSnps = true;
    result.restoresRemovedGenome = geneticsScopeRemoved(origin.data.geneticsLifecycle, 'genome');
    if (Object.keys(result.matches).length === 0) {
      showNotification('No catalog SNP results found in this report. Add the SNP manually.', 'error');
      _dnaImportRunning = false;
      return false;
    }
    showDNAImportPreview(result);
    return true;
  } catch (e) {
    logDnaDebugError('SNP report import error:', e);
    showNotification(getErrorMessage(e, 'Failed to read SNP report'), 'error');
    _dnaImportRunning = false;
    return false;
  }
}

// ═══════════════════════════════════════════════
// IMPORT FLOW
// ═══════════════════════════════════════════════

let _dnaImportRunning = false;

export async function handleDNAFile(file: File) {
  const origin = captureDnaReviewOrigin();
  if (_dnaImportRunning) { showNotification('DNA import already in progress', 'info'); return false; }
  if (isDnaLabImportRunning()) { showNotification('Lab import in progress — wait for it to finish', 'info'); return false; }
  if (!await loadGeneticsStylesheetForAction() || !origin.current()) return false;
  _dnaImportRunning = true;
  try {
    showNotification('Parsing DNA file...', 'info');
    const parsedResult = await parseDNAFile(file);
    if (Object.keys(parsedResult.matches).length === 0) {
      showNotification('No health-relevant SNPs found in this file. Is it a DNA raw data export?', 'error');
      _dnaImportRunning = false;
      return false;
    }
    if (!origin.current()) { _dnaImportRunning = false; return false; }
    const result = prepareRawDnaImportResult(origin.data, parsedResult);
    if (!Object.keys(result.matches).length) {
      showNotification('These calls were explicitly removed. Restore a reported genotype manually or through chat before importing it again.', 'info');
      _dnaImportRunning = false; return false;
    }
    showDNAImportPreview(result);
    return true;
  } catch (e) {
    logDnaDebugError('DNA import error:', e);
    showNotification(getErrorMessage(e, 'Failed to parse DNA file'), 'error');
    _dnaImportRunning = false;
    return false;
  }
}

export async function confirmDNAImport() {
  const result = getPendingDnaImport();
  if (!result) return;
  if (!isPendingDnaImportCurrent(result)) { clearPendingDnaImport(); _dnaImportRunning = false; return; }
  const origin = captureDnaImportOrigin();
  const profileId = origin.profileId, originalData = structuredClone(origin.data);
  const { base, next: draftData } = prepareGeneticsWrite(origin.data);
  if (result.mergeSnps) {
    for (const [rsid, snp] of Object.entries(result.matches || {})) {
      const saved = upsertGeneticsSnp(draftData, rsid, snp.genotype, snp.source || { type: 'report-text', label: result.source }, { restoreGenome: !!result.restoresRemovedGenome });
      if (!saved.ok) { showNotification((saved as Extract<UpsertSnpResult, { ok: false }>).error || `Could not save ${rsid}`, 'error'); _dnaImportRunning = false; return; }
    }
  } else saveGeneticsData(draftData, result, { restoreRemovedGenome: !!result.restoresRemovedGenome });
  const authorized = () => origin.current() && getPendingDnaImport() === result && isPendingDnaImportCurrent(result);
  if (!await commitGeneticsWrite(profileId, origin.data, base, draftData, authorized)) {
    _dnaImportRunning = false;
    return;
  }
  _dnaImportRunning = false;
  if (!origin.current() || getPendingDnaImport() !== result) {
    if (getPendingDnaImport() === result) clearPendingDnaImport();
    return;
  }
  clearPendingDnaImport();
  closeModalOverlay('dna-modal-overlay');

  // Build the confirmation from the authoritative saved genome. Raw calls
  // that lost to explicit manual/report overrides must not leak into the
  // summary and contradict the dashboard or recommendations.
  const genetics = state.importedData.genetics as GeneticsData | null | undefined;
  const savedSnps = genetics?.snps || {};
  const savedSnpEntries = Object.entries(savedSnps);
  const savedSnpCount = savedSnpEntries.length;
  showNotification(`Genome updated from ${result.source}: ${savedSnpCount} SNP calls available`, 'success');

  publishGeneticsImport({ profileId, ownerData: origin.data, previousData: originalData, data: state.importedData, source: result.source, kind: 'snps' });
  updateDnaChatNudge();

  // Refresh sidebar (genetics nav count) AND dashboard. Without the
  // explicit buildSidebar call, the nav-count stays at the pre-import
  // value because navigate() only re-renders main content, not nav.
  // Symptom that surfaced this: after re-importing on the same device
  // the dashboard correctly showed "43 SNPs" while the sidebar still
  // said "🧬 Genetics 40".
  refreshDnaShell('dashboard');
}

// ═══════════════════════════════════════════════
// DETAIL MODAL HELPER
// ═══════════════════════════════════════════════

const APOE_LIPID_MARKERS = new Set([
  'lipids.ldl', 'lipids.apoB', 'lipids.cholesterol', 'lipids.nonHdl', 'lipids.triglycerides', 'lipids.hdl',
]);

function buildApoeRelevantFinding(apoe: string, snpTable: SnpCatalog): RelevantSnpFinding {
  const entry = snpTable.rs429358 || snpTable.rs7412 || {};
  const isE4 = apoe.includes('\u03B54');
  const isE2E2 = apoe === '\u03B52/\u03B52';
  const isE2E3 = apoe === '\u03B52/\u03B53';
  const effect = isE4 ? (apoe === '\u03B54/\u03B54' ? 'significant' : 'moderate') : isE2E2 ? 'moderate' : isE2E3 ? 'mild' : 'none';
  const valence = isE2E3 ? 'protective' : undefined;
  const note = isE4
    ? `APOE ${apoe} is associated with higher average LDL/ApoB and cardiovascular/neurodegenerative risk context; use measured ApoB, LDL, and personal/family context rather than genotype alone.`
    : isE2E2
      ? `APOE ${apoe} is associated with lower LDL in most people, but in a subset (especially with metabolic stressors) predisposes to elevated triglycerides and remnant lipoproteins (type III dysbetalipoproteinemia).`
      : isE2E3
        ? `APOE ${apoe} is associated with modestly lower average LDL cholesterol than ε3/ε3; a measured lipid panel remains essential.`
        : `APOE ${apoe} is the most common reference haplotype; interpret lipids using measured ApoB, LDL, triglycerides, and HDL.`;
  const presentation = snpFindingPresentation(effect, valence);
  const evidenceProfile = resolveSnpEvidenceProfile(entry);
  return {
    rsid: 'rs429358',
    gene: 'APOE',
    variant: 'haplotype',
    genotype: apoe,
    effect,
    valence,
    note,
    references: entry.references || ['https://pubmed.ncbi.nlm.nih.gov/8346443/'],
    evidence: entry.evidence,
    relevance: entry.relevance,
    presentation,
    evidenceProfile,
    rank: (presentation.rank * 100) + (evidenceProfile.relevanceRank * 10) + evidenceProfile.evidenceRank,
  };
}

// Get SNPs relevant to a specific marker dotKey (e.g. "coagulation.homocysteine")
export function getRelevantSNPs(dotKey: string) {
  const genetics = state.importedData.genetics as GeneticsData | null | undefined;
  if (!genetics || !genetics.snps || !_snpTable) return [];
  const results: RelevantSnpFinding[] = [];
  const apoeRsids = new Set(['rs429358', 'rs7412']);
  if (genetics.apoe && APOE_LIPID_MARKERS.has(dotKey)) {
    results.push(buildApoeRelevantFinding(genetics.apoe, _snpTable));
  }
  for (const compound of resolveGeneticsCompoundHets(genetics.snps)) {
    if (!compound.markers.includes(dotKey)) continue;
    const primaryEntry = _snpTable[compound.rsids[0]] || {};
    const presentation = snpFindingPresentation(compound.effect, compound.valence);
    const evidenceProfile = resolveSnpEvidenceProfile(primaryEntry);
    results.push({
      rsid: compound.rsids[0],
      gene: compound.gene,
      variant: compound.label,
      genotype: compound.genotypes,
      effect: compound.effect,
      valence: compound.valence,
      note: compound.note,
      references: primaryEntry.references || [],
      evidence: primaryEntry.evidence,
      relevance: primaryEntry.relevance,
      presentation,
      evidenceProfile,
      rank: (presentation.rank * 100) + (evidenceProfile.relevanceRank * 10) + evidenceProfile.evidenceRank - 1,
    });
  }
  for (const [rsid, stored] of Object.entries(genetics.snps)) {
    if (genetics.apoe && apoeRsids.has(rsid)) continue;
    const entry = _snpTable[rsid];
    if (!entry || !entry.markers) continue;
    if (!entry.markers.includes(dotKey)) continue;
    const info = findGenotypeInfo(entry, stored.genotype);
    if (!info) continue;
    const presentation = snpFindingPresentation(info.effect, info.valence);
    const evidenceProfile = resolveSnpEvidenceProfile(entry, info);
    results.push({
      rsid,
      gene: stored.gene,
      variant: stored.variant,
      genotype: stored.genotype,
      effect: info.effect,
      valence: info.valence,
      note: info.note,
      references: entry.references || [],
      evidence: entry.evidence,
      relevance: entry.relevance,
      presentation,
      evidenceProfile,
      rank: (presentation.rank * 100) + (evidenceProfile.relevanceRank * 10) + evidenceProfile.evidenceRank,
    });
  }
  results.sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999));
  return results;
}

export {
  HAPLOGROUP_LIST,
  closeMtDNAPreview,
  confirmMtDNAImport,
  deleteMtDNAData,
  detectMtDNAMismatch,
  ensureHaplogroupTable,
  handleMtDNAFile,
  loadHaplogroupTable,
  parseMtDNAMutations,
  resolveHaplogroup,
  setManualHaplogroup,
};

/// Custom confirm dialog so the destructive Delete on the genetics card
/// matches the rest of the app's modal styling and respects PWA/file
/// contexts where the native confirm prompt would feel out of place.
export async function confirmDeleteDNA() {
  const origin = captureDnaImportOrigin(), reviewed = captureDnaReviewOrigin();
  const { base, next } = prepareGeneticsWrite(origin.data);
  if (await confirmDnaDeleteDialog() && reviewed.current()) {
    deleteGeneticsData(next);
    if (!await commitGeneticsWrite(origin.profileId, origin.data, base, next, reviewed.current)) {
      if (!origin.current()) return;
      showNotification('Could not save genetic data deletion. Try again after the app finishes loading.', 'error');
      return;
    }
    if (!origin.current()) return;
    refreshDnaShell('dashboard');
  }
}

configureDnaUi({
  findGenotypeInfo,
  geneticsStalenessHint: _geneticsStalenessHint,
  getSnpCategoryLabel,
  getSnpCategoryLabels: () => SNP_CATEGORY_LABELS,
  getSnpTable: () => _snpTable,
  handleDNAFile,
  loadSnpTable: loadSNPTable,
  resolveAPOE,
  setImportRunning: running => { _dnaImportRunning = !!running; },
});

initDnaActionDelegates({ askAIAboutSnp, triggerDNAFilePicker: triggerDnaFilePicker, closeDNAImportPreview, closeMtDNAPreview, confirmDeleteDNA, confirmDNAImport, confirmMtDNAImport, deleteMtDNAData, importSnpReport, openManualSnpModal, reimportDNA, saveManualSnpFromModal, toggleGeneticsCollapse, toggleGeneticsExpand });

configureDnaModuleBridge({
  buildGeneticsContext, buildSnpAIInterpretationPrompt, getRelevantSNPs,
  dnaStudyReferenceLabel, mtdnaEvidenceIssueUrl, newSnpSuggestionIssueUrl,
  resolveSnpEvidenceProfile, snpEvidenceIssueUrl, snpFindingPresentation, snpFindingRank,
  isDNAFile, isDNAFileByContent, detectDNAFile, parseClinicalSnpReportText, parseManualSnpRows, upsertGeneticsSnp, handleDNAFile, handleSnpReportFile,
  importSnpReport, openManualSnpModal, saveManualSnpFromModal, closeDNAImportPreview, confirmDNAImport, confirmDeleteDNA, deleteGeneticsData,
  getSnpCategoryLabel, SNP_CATEGORY_LABELS, toggleGeneticsCollapse, toggleGeneticsExpand, reimportDNA,
  handleMtDNAFile, closeMtDNAPreview, confirmMtDNAImport, deleteMtDNAData, detectMtDNAMismatch, ensureHaplogroupTable, setManualHaplogroup, HAPLOGROUP_LIST,
});
invalidateLabContextCache();
