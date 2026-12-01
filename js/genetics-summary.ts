// Deterministic summary of stored calls; no profile access or catalog fetch.
import type { GeneticsData, StoredSnpCall } from './dna-runtime.js';
import type { SnpCatalog } from './dna-evidence.js';
import { sortAlleles } from './dna-genotype.js';

export interface CompoundHetSummary {
  id: string;
  gene: string;
  label: string;
  phase: 'unphased';
  rsids: [string, string];
  genotypes: string;
  category: string;
  markers: string[];
  effect: 'moderate' | 'significant';
  valence: 'informational';
  note: string;
}

function normalizedCall(call: (Pick<StoredSnpCall, 'genotype'> & Partial<Pick<StoredSnpCall, 'normalizedGenotype'>>) | undefined) {
  const g = call?.normalizedGenotype || call?.genotype;
  return g && g.length === 2 ? sortAlleles(g.toUpperCase()) : null;
}

export function resolveGeneticsCompoundHets(
  matches: Record<string, Pick<StoredSnpCall, 'genotype'> & Partial<Pick<StoredSnpCall, 'normalizedGenotype'>>>,
): CompoundHetSummary[] {
  const out: CompoundHetSummary[] = [];
  const hfeC282Y = normalizedCall(matches.rs1800562);
  const hfeH63D = normalizedCall(matches.rs1799945);
  if (hfeC282Y === 'AG' && hfeH63D === 'CG') {
    out.push({
      id: 'hfe-c282y-h63d',
      gene: 'HFE',
      label: 'C282Y + H63D double heterozygous (phase unconfirmed)',
      phase: 'unphased',
      rsids: ['rs1800562', 'rs1799945'],
      genotypes: 'rs1800562 GA + rs1799945 CG',
      category: 'iron',
      markers: ['iron.ferritin', 'iron.transferrinSat', 'iron.iron', 'iron.transferrin'],
      effect: 'moderate',
      valence: 'informational',
      note: 'Both HFE C282Y and H63D are heterozygous, but unphased genotype data cannot confirm whether they sit on opposite chromosome copies (trans / compound heterozygous) or the same copy (cis). If in trans — the usual population arrangement — compound heterozygosity is associated with elevated iron-overload predisposition (lower penetrance than C282Y/C282Y, higher than either carrier alone); confirm phase clinically if relevant and monitor ferritin and transferrin saturation.',
    });
  }
  const mthfr677 = normalizedCall(matches.rs1801133);
  const mthfr1298 = normalizedCall(matches.rs1801131);
  if (mthfr677 === 'AG' && mthfr1298 === 'GT') {
    out.push({
      id: 'mthfr-c677t-a1298c',
      gene: 'MTHFR',
      label: 'C677T + A1298C double heterozygous (phase unconfirmed)',
      phase: 'unphased',
      rsids: ['rs1801133', 'rs1801131'],
      genotypes: 'rs1801133 GA + rs1801131 TG',
      category: 'methylation',
      markers: ['coagulation.homocysteine', 'vitamins.folate', 'vitamins.vitaminB12'],
      effect: 'moderate',
      valence: 'informational',
      note: 'Both MTHFR C677T and A1298C are heterozygous, but unphased genotype data cannot confirm whether they sit on opposite chromosome copies (trans / compound heterozygous) or the same copy (cis). If in trans, compound heterozygosity is associated with greater reduction in enzyme activity than either heterozygous variant alone; confirm phase clinically if relevant and use measured homocysteine, folate, and B12 to guide interpretation.',
    });
  }
  return out;
}

export function resolveGeneticsAPOE(matches: Record<string, Pick<StoredSnpCall, 'genotype'> & Partial<Pick<StoredSnpCall, 'normalizedGenotype'>>>) {
  const left = matches.rs429358?.normalizedGenotype || matches.rs429358?.genotype, right = matches.rs7412?.normalizedGenotype || matches.rs7412?.genotype;
  if (!left || !right || left.length !== 2 || right.length !== 2) return null;
  const table: Record<string, string> = {
    'TT|CC': 'ε3/ε3', 'CT|CC': 'ε3/ε4', 'CC|CC': 'ε4/ε4',
    'TT|CT': 'ε2/ε3', 'CT|CT': 'ε2/ε4', 'TT|TT': 'ε2/ε2',
  };
  return table[`${sortAlleles(left)}|${sortAlleles(right)}`] || null;
}
export function recalculateGenetics(genetics: GeneticsData | null | undefined, table?: SnpCatalog | null) {
  if (!genetics) return;
  const apoe = resolveGeneticsAPOE(genetics.snps || {}), effects = { significant: 0, moderate: 0, mild: 0, normal: 0 };
  for (const [id, call] of Object.entries(genetics.snps || {})) {
    if (!call || typeof call !== 'object') continue;
    if (apoe && ['rs429358', 'rs7412'].includes(id)) continue;
    if (call.effect === 'none') effects.normal++;
    else if (call.effect === 'significant' || call.effect === 'moderate' || call.effect === 'mild') effects[call.effect]++;
  }
  genetics.effects = effects;
  genetics.coverage = { found: Object.keys(genetics.snps || {}).length, total: table ? Object.keys(table).filter(key => key.startsWith('rs')).length : genetics.coverage?.total || 0 };
  if (apoe) genetics.apoe = apoe; else delete genetics.apoe;
}
