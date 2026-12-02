// sun-spectrum-actions.js — Biological action-spectrum weighting curves.

// Gaussian proxy shared by the modeled optical action curves.
function gaussianWeight(nm: number, center: number, sigma: number) {
  return Math.exp(-Math.pow(nm - center, 2) / (2 * sigma * sigma));
}

// Erythemal action spectrum — McKinlay-Diffey 1987 (CIE Journal 6:17),
// codified as CIE S 007 / ISO 17166:1999. Peaks at 297nm, drops sharply.
export function erythemalAt(nm: number) {
  if (nm < 250) return 0;
  if (nm <= 298) return 1.0;
  if (nm <= 328) return Math.pow(10, 0.094 * (298 - nm));
  if (nm <= 400) return Math.pow(10, 0.015 * (140 - nm));
  return 0;
}

// ICNIRP 2004 UV-hazard relative spectral effectiveness S(lambda). This is
// deliberately separate from the CIE erythema curve: it peaks at 270 nm, and
// the 30 J/m2 effective exposure limit for unprotected skin/eye is defined
// with this weighting. ICNIRP supplies formulas for 210–400 nm; the short-wave
// anchors cover 180–210 nm. Our solar/device grid starts at 280 nm, but keeping
// the whole published domain makes this helper independently auditable.
const ACTINIC_UV_SHORT_TABLE: Array<[number, number]> = [
  [180, 0.012], [190, 0.019], [200, 0.030], [205, 0.051], [210, 0.075],
];

export function actinicUVAt(nm: number) {
  if (!Number.isFinite(nm) || nm < 180 || nm > 400) return 0;
  if (nm < 210) {
    for (let i = 0; i < ACTINIC_UV_SHORT_TABLE.length - 1; i++) {
      const [n1, v1] = ACTINIC_UV_SHORT_TABLE[i]!;
      const [n2, v2] = ACTINIC_UV_SHORT_TABLE[i + 1]!;
      if (nm < n1 || nm > n2) continue;
      const t = (nm - n1) / (n2 - n1);
      return v1 + t * (v2 - v1);
    }
  }
  if (nm <= 270) return Math.pow(0.959, 270 - nm);
  if (nm <= 300) return 1 - 0.36 * Math.pow((nm - 270) / 20, 1.64);
  return 0.3 * Math.pow(0.736, nm - 300) + Math.pow(10, 2 - 0.0163 * nm);
}

// CIE 174:2006 (Bouillon et al. 2006) previtamin-D3 action spectrum in human skin.
// Tabulated values normalized to peak = 1.000 at 298 nm, interpolated in log-space.
const CIE_174_VITAMIN_D_TABLE: ReadonlyArray<readonly [number, number]> = [
  [252, 0.088], [255, 0.107], [260, 0.145], [265, 0.200], [270, 0.281],
  [275, 0.371], [280, 0.453], [285, 0.546], [290, 0.678], [295, 0.946],
  [298, 1.000], [300, 0.916], [305, 0.497], [310, 0.111], [315, 0.0193],
  [320, 0.0029], [325, 0.00043], [330, 0.000055],
];

export function vitaminDAt(nm: number) {
  if (!Number.isFinite(nm) || nm < 252 || nm > 330) return 0;
  for (let i = 0; i < CIE_174_VITAMIN_D_TABLE.length - 1; i++) {
    const [n1, v1] = CIE_174_VITAMIN_D_TABLE[i]!;
    const [n2, v2] = CIE_174_VITAMIN_D_TABLE[i + 1]!;
    if (nm >= n1 && nm <= n2) {
      const t = (nm - n1) / (n2 - n1);
      return Math.pow(10, Math.log10(v1) + t * (Math.log10(v2) - Math.log10(v1)));
    }
  }
  return 0;
}

// CIE S 026/E:2018 melanopic spectral sensitivity s_mel(lambda) at 5 nm spacing
// (380–650 nm, normalized to 1.000 at 490 nm). Integrates to ~84.5 nm, matching
// the CIE S 026 D65 melanopic radiant efficacy denominator (1.3262 mW/lm).
// Note: modeled solar/device outputs remain estimates without a measured SPD.
const CIE_S026_MELANOPIC_TABLE: ReadonlyArray<readonly [number, number]> = [
  [380, 0.0009], [385, 0.0022], [390, 0.0054], [395, 0.0130], [400, 0.0289],
  [405, 0.0566], [410, 0.1000], [415, 0.1594], [420, 0.2330], [425, 0.3198],
  [430, 0.4150], [435, 0.5117], [440, 0.6056], [445, 0.6929], [450, 0.7722],
  [455, 0.8407], [460, 0.8965], [465, 0.9403], [470, 0.9718], [475, 0.9905],
  [480, 0.9977], [485, 0.9999], [490, 1.0000], [495, 0.9854], [500, 0.9553],
  [505, 0.9098], [510, 0.8498], [515, 0.7770], [520, 0.6948], [525, 0.6064],
  [530, 0.5157], [535, 0.4265], [540, 0.3424], [545, 0.2662], [550, 0.2000],
  [555, 0.1453], [560, 0.1021], [565, 0.0695], [570, 0.0459], [575, 0.0294],
  [580, 0.0183], [585, 0.0111], [590, 0.0066], [595, 0.0038], [600, 0.0022],
  [605, 0.0012], [610, 0.0007], [615, 0.0004], [620, 0.0002], [625, 0.0001],
  [630, 0.00006], [635, 0.00003], [640, 0.00002], [645, 0.00001], [650, 0],
];

export function melanopicAt(nm: number) {
  if (!Number.isFinite(nm) || nm < 380 || nm >= 650) return 0;
  for (let i = 0; i < CIE_S026_MELANOPIC_TABLE.length - 1; i++) {
    const [n1, v1] = CIE_S026_MELANOPIC_TABLE[i]!;
    const [n2, v2] = CIE_S026_MELANOPIC_TABLE[i + 1]!;
    if (nm >= n1 && nm <= n2) {
      const t = (nm - n1) / (n2 - n1);
      return v1 + t * (v2 - v1);
    }
  }
  return 0;
}

// OPN5 (neuropsin) short-wavelength violet activation peak (~380 nm, Kojima 2011 /
// Buhr 2019). The ~471 nm peak of bistable OPN5 is the metarhodopsin photo-reversion
// band (deactivation), not additive violet activation, so it is excluded here.
export function opn5At(nm: number) {
  if (!Number.isFinite(nm) || nm < 340 || nm > 420) return 0;
  return gaussianWeight(nm, 380, 15);
}

// CCO red+NIR (Karu 1999) — broad, peaks at 620, 670, 760, 830nm.
// Immutable model data shared across wavelength evaluations.
const CCO_PEAKS: ReadonlyArray<{ readonly c: number; readonly w: number; readonly h: number }> = [
  { c: 620, w: 18, h: 0.5 },
  { c: 670, w: 22, h: 0.9 },
  { c: 760, w: 30, h: 0.7 },
  { c: 830, w: 38, h: 1.0 },
];

export function ccoAt(nm: number) {
  if (nm < 580 || nm > 1100) return 0;
  const peaks = CCO_PEAKS;
  let sum = 0;
  for (const peak of peaks) {
    sum += peak.h * gaussianWeight(nm, peak.c, peak.w);
  }
  return Math.min(1, sum);
}

// NO release in skin (Liu 2014 / Oplander 2011) — UVA + near-violet (320-420nm), peak ~350nm.
export function noReleaseAt(nm: number) {
  if (!Number.isFinite(nm) || nm < 320 || nm > 420) return 0;
  return gaussianWeight(nm, 350, 25);
}

// NIR-solar broadband model (600-1400nm optical tissue window).
export function nirSolarAt(nm: number) {
  if (nm < 600 || nm > 1400) return 0;
  return 0.5 + 0.5 * gaussianWeight(nm, 900, 200);
}

// PBM bands — unweighted radiant fluence windows (600-700nm red, 700-1100nm NIR)
// for narrowband artificial therapy panels so reported J/cm² matches physical
// radiant fluence (mW/cm² × s / 1000) across 630/660/670 and 760/810/830/850/940/1060nm.
export function pbmRedAt(nm: number) {
  if (!Number.isFinite(nm) || nm < 600 || nm > 700) return 0;
  return 1.0;
}

export function pbmNirAt(nm: number) {
  if (!Number.isFinite(nm) || nm <= 700 || nm > 1100) return 0;
  return 1.0;
}
