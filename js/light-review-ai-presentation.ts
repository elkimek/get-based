import type { AIVerdictStatus } from './ai-verdict-engine.js';
import type { VerdictControlView } from './light-verdict-control.js';
export type ReviewAIKind = 'today' | 'dashboard' | 'weekly' | 'burden';
export type ReviewAIVariant = AIVerdictStatus | 'stale' | 'cached' | 'heuristic' | 'unavailable';
export interface ReviewAIView extends VerdictControlView {
  readonly kind: ReviewAIKind;
  readonly variant: ReviewAIVariant;
  readonly dot: 'green' | 'yellow' | 'red' | 'gray';
  readonly prefix: string;
  readonly tip: string;
  readonly detail: string;
  readonly message: string;
  readonly buttonLabel: string;
  readonly helper: string;
  readonly heuristic: string;
  /** Genuine internal summary, or explicit existing exported caller-owned HTML compatibility. */
  readonly fallback: Readonly<WeeklyFallbackView> | Readonly<WeeklyPublicFallbackView> | null;
  readonly trends: readonly string[];
}
export interface WeeklyFallbackView {
  readonly kind: 'weekly-fallback';
  readonly headline: string;
  readonly comparison: string;
  readonly nextStep: string;
  readonly empty: boolean;
}
declare const publicFallbackOwnership:unique symbol;
/** Sanitized benign presentation HTML for legacy weekly fallback compatibility. */
export type LightPublicFallbackHTML=string & {readonly [publicFallbackOwnership]:true};
export interface WeeklyPublicFallbackView {readonly kind:'weekly-public-fallback';readonly html:LightPublicFallbackHTML}
export interface DashboardLightFallbackView { readonly kind: 'dashboard-fallback' }
export type ReviewPresentation = ReviewAIView | WeeklyFallbackView | DashboardLightFallbackView;
type SavedAnalysis = Partial<Record<'dot' | 'tip' | 'detail' | 'errorMessage', unknown>>;
const actions = { today: 'refresh-day', dashboard: 'refresh-day', weekly: 'refresh-channel-mix', burden: 'refresh-burden' } as const;

const SAFE_FALLBACK_TAGS = new Set(['div', 'p', 'span', 'strong', 'em', 'b', 'i', 'br', 'ul', 'ol', 'li']);
const VOID_FALLBACK_TAGS = new Set(['br']);
const DROP_CONTENT_TAGS = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template']);

function escapeFallbackText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Strict allowlist sanitizer for legacy weekly fallback HTML: preserves only
// simple structural/text formatting tags and safe `class` tokens, stripping
// scripts, event handlers, and all other elements/attributes in both browser
// and SSR environments.
function sanitizePublicFallbackHtml(raw: unknown): LightPublicFallbackHTML {
  const input = String(raw || '');
  if (!input) return '' as LightPublicFallbackHTML;
  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(input, 'text/html');
      const serialize = (node: Node): string => {
        if (node.nodeType === 3) return escapeFallbackText(node.textContent || '');
        if (node.nodeType !== 1) return '';
        const el = node as Element;
        const tag = el.tagName.toLowerCase();
        if (DROP_CONTENT_TAGS.has(tag)) return '';
        const children = Array.from(el.childNodes).map(serialize).join('');
        if (!SAFE_FALLBACK_TAGS.has(tag)) return children;
        const rawClass = el.getAttribute('class') || '';
        const safeClass = rawClass.split(/\s+/).filter(tok => /^[A-Za-z0-9_-]+$/.test(tok)).join(' ');
        const attr = safeClass ? ` class="${safeClass}"` : '';
        return VOID_FALLBACK_TAGS.has(tag) ? `<${tag}${attr}>` : `<${tag}${attr}>${children}</${tag}>`;
      };
      return Array.from(doc.body?.childNodes || []).map(serialize).join('') as LightPublicFallbackHTML;
    } catch {
      return escapeFallbackText(input) as LightPublicFallbackHTML;
    }
  }
  // SSR fallback when DOMParser is unavailable: single-pass token scan that
  // drops executable subtrees and emits only allowlisted tags with safe class
  // tokens, escaping all text chunks so nested tag splicing cannot form markup.
  let out = '';
  let lastIndex = 0;
  let dropTag: string | null = null;
  let dropDepth = 0;
  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9-]*)([^<>]*)>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(input)) !== null) {
    if (!dropTag) out += escapeFallbackText(input.slice(lastIndex, match.index));
    lastIndex = match.index + match[0].length;
    const isClose = match[0].startsWith('</');
    const tag = match[1]!.toLowerCase();
    if (dropTag) {
      if (tag === dropTag) {
        if (isClose) {
          dropDepth -= 1;
          if (dropDepth <= 0) { dropTag = null; dropDepth = 0; }
        } else if (!match[0].endsWith('/>')) {
          dropDepth += 1;
        }
      }
      continue;
    }
    if (DROP_CONTENT_TAGS.has(tag)) {
      if (!isClose && !match[0].endsWith('/>')) { dropTag = tag; dropDepth = 1; }
      continue;
    }
    if (!SAFE_FALLBACK_TAGS.has(tag)) continue;
    if (isClose) {
      if (!VOID_FALLBACK_TAGS.has(tag)) out += `</${tag}>`;
      continue;
    }
    const clsMatch = /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(match[2] || '');
    const rawClass = clsMatch ? (clsMatch[1] ?? clsMatch[2] ?? '') : '';
    const safeClass = rawClass.split(/\s+/).filter(tok => /^[A-Za-z0-9_-]+$/.test(tok)).join(' ');
    const attr = safeClass ? ` class="${safeClass}"` : '';
    out += `<${tag}${attr}>`;
  }
  if (!dropTag) out += escapeFallbackText(input.slice(lastIndex));
  return out as LightPublicFallbackHTML;
}

// Data/provider/fingerprint gates and requests belong to the stable adapters.
export function projectReviewAI(input: {
  kind: ReviewAIKind;
  status: AIVerdictStatus;
  variant: ReviewAIVariant;
  analysis: SavedAnalysis | null | undefined;
  actionOwner: string;
  heuristic?: unknown;
  fallback?: Readonly<WeeklyFallbackView> | Readonly<{kind:'public-html';value:unknown}> | null;
  trends?: string[];
}): ReviewAIView {
  const { kind, status, variant, analysis } = input;
  const rawDot = analysis?.dot;
  const dot = rawDot === 'green' || rawDot === 'yellow' || rawDot === 'red' ? rawDot : 'gray';
  const error = analysis?.errorMessage ? `Analysis failed — ${String(analysis.errorMessage)}` : 'Analysis failed.';
  const message = kind === 'today' ? status === 'analyzing' ? 'Synthesizing your day…' : status === 'error' ? error : "Get an AI read on today's full picture — sun, devices, environment, trends."
    : kind === 'dashboard' ? status === 'analyzing' ? "Analyzing today's light…" : status === 'error' ? String(analysis?.errorMessage || 'AI verdict failed — retry') : "✨ Get today's AI verdict"
    : kind === 'weekly' ? status === 'error' ? error : 'Comparing the past two weeks…'
    : 'Analyzing your burden mix…';
  const buttonLabel = kind === 'today' ? status === 'ok' ? '↻' : status === 'error' ? 'Try again' : "Run today's verdict"
    : kind === 'weekly' ? variant === 'ok' ? '↻' : status === 'error' ? 'Try again' : variant === 'stale' ? 'Refresh review' : 'Generate weekly review'
    : kind === 'burden' ? status === 'error' ? 'AI verdict failed — retry' : variant === 'stale' ? 'Refresh AI verdict (your setup changed)' : '✨ Get AI verdict' : '↻';
  return {
    kind, status, variant, mode: 'detail', targetId: '', action: actions[kind], actionOwner: input.actionOwner,
    dot, prefix: dot === 'green' ? '✓' : dot === 'yellow' ? '⚠' : dot === 'red' ? '▲' : '·',
    tip: String(analysis?.tip || ''), detail: String(analysis?.detail || ''), message, buttonLabel,
    helper: variant === 'stale' ? 'Your logs changed since this review was generated.' : 'Compares the past 7 days with the 7 before them.',
    heuristic: String(input.heuristic || ''), fallback: input.fallback?.kind === 'public-html' ? {kind:'weekly-public-fallback',html:sanitizePublicFallbackHtml(input.fallback.value)} : input.fallback || null,
    trends: status === 'ok' && dot === 'green' ? [] : (input.trends || []).slice(0, 2),
  };
}
