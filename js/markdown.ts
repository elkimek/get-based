// markdown.js — Markdown rendering for chat messages, focus card, EMF reports

import { escapeHTML } from './utils.js';
import { parseConversationSourceLink } from '../shared/conversation-search-contract.js';

const MAX_BLOCKQUOTE_DEPTH = 8;
const MARKDOWN_CACHE_LIMIT = 250;
const markdownRenderCache = new Map<string, string>();

function normalizeComparisonEntities(text: string) {
  return text
    .replace(/&(?:lt|#0*60|#x0*3c);/gi, '<')
    .replace(/&(?:gt|#0*62|#x0*3e);/gi, '>')
    .replace(/&(?:le|#0*8804|#x0*2264);/gi, '≤')
    .replace(/&(?:ge|#0*8805|#x0*2265);/gi, '≥');
}

function safeMarkdownHref(url: string) {
  const candidate = url.trim();
  if (candidate !== url || /[\s\u0000\u007f]/.test(candidate)) return '#';
  if (!/^(?:https?:\/\/|mailto:)/i.test(candidate)) return '#';
  return candidate.replace(/"/g, '&quot;');
}

export function applyInlineMarkdown(text: unknown) {
  const protectedHtml: string[] = [];
  const protect = (html: string) => {
    const token = `\u0000gbmd:${protectedHtml.length}\u0000`;
    protectedHtml.push(html);
    return token;
  };

  const formatEmphasis = (value: string) => value
    .replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/~~(.+?)~~/g, '<del>$1</del>')
    .replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '<em>$1</em>');

  const countToken = (value: string, pattern: RegExp) => (value.match(pattern) || []).length;
  const bareUrlDelims = [
    { delim: '***', pattern: /\*\*\*/g },
    { delim: '**', pattern: /(?<!\*)\*\*(?!\*)/g },
    { delim: '~~', pattern: /~~/g },
    { delim: '*', pattern: /(?<!\*)\*(?!\*)/g },
  ] as const;
  type BareUrlDelim = (typeof bareUrlDelims)[number]['delim'];
  const openCounts: Record<BareUrlDelim, number> = { '***': 0, '**': 0, '~~': 0, '*': 0 };
  let scannedTo = 0;
  const advanceDelimiterCounts = (source: string, to: number) => {
    let idx = scannedTo;
    while (idx < to) {
      const ch = source[idx];
      if (ch === '*') {
        let run = 1;
        while (idx + run < to && source[idx + run] === '*') run++;
        if (run === 1) openCounts['*']++;
        else if (run === 2) openCounts['**']++;
        else openCounts['***'] += Math.floor(run / 3);
        idx += run;
      } else if (ch === '~' && idx + 1 < to && source[idx + 1] === '~') {
        openCounts['~~']++;
        idx += 2;
      } else {
        idx++;
      }
    }
    scannedTo = to;
  };

  let html = formatEmphasis(escapeHTML(normalizeComparisonEntities(String(text ?? ''))
    // NUL is reserved for internal placeholders and has no useful display form.
    .replace(/\u0000/g, '\ufffd'))
    // Protect code before processing links or emphasis inside it.
    .replace(/`([^`\n]+?)`/g, (_, code) => protect(`<code>${code}</code>`))
    // Protect Markdown links before emphasis so '*' or '~~' inside URLs is never rewritten.
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, url) => {
      const formattedLabel = formatEmphasis(label);
      const source = parseConversationSourceLink(url);
      if (source) return protect(`<a href="${url}" data-chat-message-action="open-conversation-result">${formattedLabel}</a>`);
      const safe = safeMarkdownHref(url);
      // The whole input, including the label, was escaped before Markdown tags
      // were introduced. Protect the complete anchor from the bare-URL pass.
      return protect(`<a href="${safe}" target="_blank" rel="noopener noreferrer">${formattedLabel}</a>`);
    })
    // Protect bare URLs before emphasis so '*' or '~~' inside URLs (e.g.
    // https://example.com/~~draft~~) is never rewritten into inline tags.
    // Maintain running O(n) delimiter counts across the single pass and trim a
    // trailing emphasis delimiter only when it closes an open delimiter started
    // before the URL (e.g. ~~https://example.com~~ or **see https://example.com**).
    // NUL also delimits protected Markdown that immediately follows a URL.
    .replace(/(?<!")(https?:\/\/[^\s\u0000<>")\]]+)/g, (url, _group, offset: number, source: string) => {
      advanceDelimiterCounts(source, offset);
      let dest = url;
      let trailing = '';
      let trimmed = true;
      while (trimmed) {
        trimmed = false;
        for (const { delim, pattern } of bareUrlDelims) {
          if (!dest.endsWith(delim)) continue;
          if (openCounts[delim] % 2 !== 1) continue;
          const candidate = dest.slice(0, -delim.length);
          if (candidate.length <= 'https://'.length) continue;
          if (countToken(candidate, pattern) % 2 === 0) {
            dest = candidate;
            trailing = delim + trailing;
            openCounts[delim]++;
            trimmed = true;
            break;
          }
        }
      }
      scannedTo = offset + url.length;
      return protect(`<a href="${safeMarkdownHref(dest)}" target="_blank" rel="noopener noreferrer">${dest}</a>`) + trailing;
    }));

  // Resolve placeholders recursively so a protected link label can contain a
  // protected inline-code span without repeatedly rescanning the whole output.
  function restoreProtected(value: string): string {
    return value.replace(/\u0000gbmd:(\d+)\u0000/g, (_, index) => {
      const protectedValue = protectedHtml[Number(index)];
      return protectedValue === undefined ? '' : restoreProtected(protectedValue);
    });
  }
  return restoreProtected(html);
}

export function renderMarkdown(text: unknown) {
  const source = String(text ?? '');
  if (!source) return '';
  const cached = markdownRenderCache.get(source);
  if (cached !== undefined) {
    markdownRenderCache.delete(source);
    markdownRenderCache.set(source, cached);
    return cached;
  }
  const html = renderMarkdownBlocks(source, 0);
  if (markdownRenderCache.size >= MARKDOWN_CACHE_LIMIT) {
    const oldest = markdownRenderCache.keys().next().value;
    if (oldest !== undefined) markdownRenderCache.delete(oldest);
  }
  markdownRenderCache.set(source, html);
  return html;
}

function renderMarkdownBlocks(text: string, blockquoteDepth: number): string {
  const lines = text.split('\n');
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;

    // Fenced code block
    if (line.trimStart().startsWith('```')) {
      const lang = line.trimStart().slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trimStart().startsWith('```')) {
        codeLines.push(lines[i]!);
        i++;
      }
      i++; // skip closing ```
      if (lang) {
        // Language-tagged: render as code
        const escaped = codeLines.join('\n').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        blocks.push(`<pre class="chat-code-block"><code>${escaped}</code></pre>`);
      } else {
        // No language tag: render as styled callout (AI often uses ``` for non-code structured text)
        blocks.push(`<div class="chat-callout">${codeLines.map(l => applyInlineMarkdown(l)).join('<br>')}</div>`);
      }
      continue;
    }

    // Horizontal rule
    if (/^(\s*[-*_]\s*){3,}$/.test(line)) {
      blocks.push('<hr class="chat-hr">');
      i++;
      continue;
    }

    // Headings (# through ######)
    const headingMatch = line.match(/^(#{1,6})\s+(.+)/);
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1]!.length);
      blocks.push(`<div class="chat-h${level}" role="heading" aria-level="${Math.min(6, headingMatch[1]!.length + 2)}">${applyInlineMarkdown(headingMatch[2]!)}</div>`);
      i++;
      continue;
    }

    // Blockquote (> lines)
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) {
        quoteLines.push(lines[i]!.replace(/^\s*>\s?/, ''));
        i++;
      }
      let quoteText = quoteLines.join('\n');
      if (blockquoteDepth >= MAX_BLOCKQUOTE_DEPTH) {
        quoteText = quoteText.split('\n').map(quoteLine => quoteLine.replace(/^(?:\s*>\s?)+/, '')).join('\n');
      }
      blocks.push(`<blockquote class="chat-blockquote">${renderMarkdownBlocks(quoteText, blockquoteDepth + 1)}</blockquote>`);
      continue;
    }

    // Table (pipe-delimited: | header | ... then |---| separator then | data | rows)
    if (/^\s*\|.+\|/.test(line) && i + 1 < lines.length && /^\s*\|[\s:]*-+/.test(lines[i + 1]!)) {
      const headerCells = line.split('|').slice(1, -1).map(c => applyInlineMarkdown(c.trim()));
      i += 2; // skip header + separator
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.+\|/.test(lines[i]!)) {
        rows.push(lines[i]!.split('|').slice(1, -1).map(c => applyInlineMarkdown(c.trim())));
        i++;
      }
      let tableHtml = '<div class="chat-table-wrap"><table class="chat-table"><thead><tr>' + headerCells.map(c => `<th>${c}</th>`).join('') + '</tr></thead><tbody>';
      for (const row of rows) tableHtml += '<tr>' + row.map(c => `<td>${c}</td>`).join('') + '</tr>';
      tableHtml += '</tbody></table></div>';
      blocks.push(tableHtml);
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i]!)) {
        items.push(applyInlineMarkdown(lines[i]!.replace(/^\s*[-*+]\s+/, '')));
        i++;
      }
      blocks.push(`<ul class="chat-list">${items.map(it => `<li>${it}</li>`).join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i]!)) {
        items.push(applyInlineMarkdown(lines[i]!.replace(/^\s*\d+[.)]\s+/, '')));
        i++;
      }
      blocks.push(`<ol class="chat-list">${items.map(it => `<li>${it}</li>`).join('')}</ol>`);
      continue;
    }

    // Empty line
    if (line.trim() === '') {
      i++;
      continue;
    }

    // Paragraph — collect consecutive non-empty, non-special lines
    const paraLines: string[] = [];
    while (i < lines.length && lines[i]!.trim() !== '' &&
      !lines[i]!.trimStart().startsWith('```') &&
      !/^(#{1,6})\s+/.test(lines[i]!) &&
      !/^\s*>\s?/.test(lines[i]!) &&
      !/^\s*[-*+]\s+/.test(lines[i]!) &&
      !/^\s*\d+[.)]\s+/.test(lines[i]!) &&
      !/^(\s*[-*_]\s*){3,}$/.test(lines[i]!) &&
      !(/^\s*\|.+\|/.test(lines[i]!) && i + 1 < lines.length && /^\s*\|[\s:]*-+/.test(lines[i + 1]!))) {
      paraLines.push(lines[i]!);
      i++;
    }
    if (paraLines.length > 0) {
      blocks.push(`<div class="chat-para">${applyInlineMarkdown(paraLines.join(' '))}</div>`);
    }
  }

  return blocks.join('');
}
