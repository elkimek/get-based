// @vitest-environment jsdom

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { applyInlineMarkdown, renderMarkdown } from '../js/markdown.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Chat presentation imports install one document-owned tooltip. Remove its host
// while JSDOM's EventTarget APIs are still alive, then let the ownership observer
// dispose the component and its document/window listeners before teardown.
afterAll(async () => {
  document.querySelectorAll('[data-chat-attestation-host]').forEach(host => host.remove());
  await new Promise<void>(resolve => setTimeout(resolve, 0));
});
const ALLOWED_TAGS = new Set([
  'A', 'BLOCKQUOTE', 'CODE', 'DEL', 'DIV', 'EM', 'HR', 'LI', 'OL', 'PRE',
  'STRONG', 'TABLE', 'TBODY', 'TD', 'TH', 'THEAD', 'TR', 'UL',
]);

function renderIntoDom(markdown: unknown) {
  const root = document.createElement('main');
  root.innerHTML = renderMarkdown(markdown);
  return root;
}

function expectAllowlistedDom(root: HTMLElement) {
  for (const element of root.querySelectorAll('*')) {
    expect(ALLOWED_TAGS.has(element.tagName), `unexpected tag <${element.tagName.toLowerCase()}>`).toBe(true);
    if (element.tagName === 'DEL') {
      expect(element.attributes.length).toBe(0);
    }
    const isMarkdownHeading = element.tagName === 'DIV' && /^chat-h[1-3]$/.test(element.className);
    if (isMarkdownHeading) {
      expect(element.getAttribute('role')).toBe('heading');
      expect(element.getAttribute('aria-level')).toMatch(/^[3-6]$/);
    }
    for (const attribute of element.attributes) {
      expect(attribute.name.startsWith('on'), `event attribute ${attribute.name}`).toBe(false);
      if (element.tagName === 'A') {
        expect(['href', 'target', 'rel'].includes(attribute.name)).toBe(true);
      } else if (isMarkdownHeading) {
        expect(['class', 'role', 'aria-level'].includes(attribute.name)).toBe(true);
      } else {
        expect(attribute.name).toBe('class');
      }
    }
  }

  for (const anchor of root.querySelectorAll('a')) {
    expect(anchor.getAttribute('href')).toMatch(/^(?:https?:\/\/|mailto:|#)/i);
    expect(anchor.getAttribute('target')).toBe('_blank');
    expect(anchor.rel.split(/\s+/)).toEqual(expect.arrayContaining(['noopener', 'noreferrer']));
  }
}

describe('Markdown renderer DOM security boundary', () => {
  it('renders every supported chat shape through the fixed tag allowlist', () => {
    const root = renderIntoDom([
      '# Main heading',
      '## Subheading',
      '#### Deep heading',
      'A **strong**, *emphasized*, and ~~struck~~ paragraph with `inline <code>`.',
      '[Source & details](https://example.com/path?a=1&b=2)',
      'Bare link: https://example.org/report.',
      '> A quoted result',
      '- first item',
      '- second item',
      '1. ordered item',
      '| Marker | Value |',
      '|---|---|',
      '| hs-CRP | &lt;1.0 |',
      '```js',
      'const marker = "<unsafe-looking>";',
      '```',
      '```',
      'plain **callout**',
      '```',
    ].join('\n'));

    expectAllowlistedDom(root);
    const del = root.querySelector('del');
    expect(del?.textContent).toBe('struck');
    expect(del?.attributes.length).toBe(0);
    expect(root.querySelector('.chat-h1')?.getAttribute('role')).toBe('heading');
    expect(root.querySelector('.chat-h1')?.getAttribute('aria-level')).toBe('3');
    expect(root.querySelector('.chat-h2')?.getAttribute('aria-level')).toBe('4');
    expect(root.querySelector('.chat-h3')?.getAttribute('aria-level')).toBe('6');
    expect(root.textContent).toContain('Source & details');
    expect(root.textContent).toContain('https://example.org/report.');
    expect(root.textContent).toContain('hs-CRP');
    expect(root.textContent).toContain('<1.0');
    expect(root.textContent).toContain('const marker = "<unsafe-looking>";');
  });

  it('keeps a representative HTML, SVG, MathML, and attribute attack corpus inert', () => {
    const attacks = [
      '<script>globalThis.__markdownPwned = true</script>',
      '<img src=x onerror=alert(1)>',
      '<svg><animate onbegin=alert(1) attributeName=x></animate></svg>',
      '<math><mtext><table><mglyph><style><!--</style><img title=--><img src=1 onerror=alert(1)>',
      '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
      '<a href=javascript:alert(1)>click</a>',
      '&lt;img src=x onerror=alert(1)&gt;',
      '&#60;svg onload=alert(1)&#62;',
      '# <script>alert(1)</script>',
      '- <img src=x onerror=alert(1)>',
      '> <svg onload=alert(1)>',
      '| value |\n|---|\n| <iframe src=javascript:alert(1)> |',
      '```\n<img src=x onerror=alert(1)>\n```',
      '```html\n<script>alert(1)</script>\n```',
    ];

    for (const attack of attacks) {
      const root = renderIntoDom(attack);
      expectAllowlistedDom(root);
      expect(root.querySelector('script,img,svg,math,iframe,object,embed,style,form,input')).toBeNull();
    }
    expect((globalThis as { __markdownPwned?: unknown }).__markdownPwned).toBeUndefined();
  });

  it('allows only explicit web and email links without nested anchors or code autolinks', () => {
    const root = renderIntoDom([
      '[web](HTTPS://example.com/path)',
      '[mail](mailto:person@example.com)',
      '[script](javascript:alert(1))',
      '[data](data:text/html,<script>alert(1)</script>)',
      '[spaced]( https://example.com)',
      '[internal space](https://example.com/a b)',
      '[A & B](https://example.com)',
      '[https://label.example](https://target.example)',
      '`https://inside-code.example`',
      'https://bare.example/path.',
    ].join('\n'));

    expectAllowlistedDom(root);
    const anchors = [...root.querySelectorAll('a')];
    expect(anchors.filter(anchor => anchor.textContent === 'https://label.example')).toHaveLength(1);
    expect(root.querySelector('a a')).toBeNull();
    expect(root.querySelector('code a')).toBeNull();
    expect(root.querySelector('code')?.textContent).toBe('https://inside-code.example');
    expect(anchors.find(anchor => anchor.textContent === 'A & B')).toBeTruthy();
    expect(anchors.find(anchor => anchor.textContent === 'script')?.getAttribute('href')).toBe('#');
    expect(anchors.find(anchor => anchor.textContent === 'data')?.getAttribute('href')).toBe('#');
    expect(anchors.find(anchor => anchor.textContent === 'spaced')?.getAttribute('href')).toBe('#');
    expect(anchors.find(anchor => anchor.textContent === 'internal space')?.getAttribute('href')).toBe('#');
    expect(anchors.find(anchor => anchor.textContent === 'https://bare.example/path.')?.getAttribute('href'))
      .toBe('https://bare.example/path.');
  });

  it('preserves URL-valid suffixes and delimits adjacent protected Markdown', () => {
    const root = renderIntoDom([
      'https://example.com/path. https://example.com/path, https://example.com/path;',
      'https://example.com/path: https://example.com/path! https://example.com/query?',
      'https://source.example/report[details](https://target.example/report)',
      'https://code.example/result`code`',
    ].join('\n'));

    expectAllowlistedDom(root);
    const anchors = [...root.querySelectorAll('a')];
    for (const suffix of ['.', ',', ';', ':', '!', '?']) {
      expect(anchors.some(anchor => anchor.getAttribute('href') === `https://example.com/${suffix === '?' ? 'query' : 'path'}${suffix}`)).toBe(true);
    }
    expect(anchors.find(anchor => anchor.textContent === 'https://source.example/report')?.getAttribute('href'))
      .toBe('https://source.example/report');
    expect(anchors.find(anchor => anchor.textContent === 'details')?.getAttribute('href'))
      .toBe('https://target.example/report');
    expect(anchors.find(anchor => anchor.textContent === 'https://code.example/result')?.getAttribute('href'))
      .toBe('https://code.example/result');
    expect(root.querySelector('code')?.textContent).toBe('code');
    expect(root.querySelector('a a')).toBeNull();
    expect(root.querySelector('a code')).toBeNull();
  });

  it('normalizes comparison entities once while leaving encoded tags as text', () => {
    const root = renderIntoDom('&lt;1, &gt;3, &le;4.5, &ge;10; &#60;script&#62;safe&#60;/script&#62;');
    expect(root.textContent).toBe('<1, >3, ≤4.5, ≥10; <script>safe</script>');
    expect(root.querySelector('script')).toBeNull();
    expectAllowlistedDom(root);
  });

  it('bounds pathological quote nesting and handles non-string empty values', () => {
    const root = renderIntoDom(`${'>'.repeat(12_000)} deeply quoted`);
    expect(root.querySelectorAll('blockquote').length).toBeLessThanOrEqual(9);
    expect(root.textContent).toContain('deeply quoted');
    expect(renderMarkdown(null)).toBe('');
    expect(applyInlineMarkdown(undefined)).toBe('');
  });

  it('resolves dense protected Markdown without leaking internal placeholders', () => {
    const dense = Array.from({ length: 2_000 }, (_, index) => index % 2 === 0
      ? `\`code-${index}\``
      : `[link-${index}](https://example.com/${index})`).join(' ');
    const html = applyInlineMarkdown(dense);
    expect(html).not.toContain('\u0000gbmd:');
    expect((html.match(/<code>/g) || [])).toHaveLength(1_000);
    expect((html.match(/<a href=/g) || [])).toHaveLength(1_000);
  });
});

describe('AI Markdown rendering paths', () => {
  it('keeps chat streaming text inert and routes final and restored model text through renderMarkdown', async () => {
    const source = (name: string) => fs.readFileSync(path.join(ROOT, 'js', name), 'utf8');
    expect(source('chat-send.js')).toContain('publishChatLiveText(el,');
    expect(source('chat-send.js')).toContain('completeChatLiveMessage(aiMsgEl,');
    expect(source('chat-render.js')).toContain('renderChatTranscript(container, projectChatTranscript(');
    expect(source('chat-discussion-round-view.js')).toContain('snapshotChatCompatibilityMessage(message)');
    expect(source('chat-summaries.js')).toContain('body.innerHTML = renderMarkdown(partial)');

    const live = await import('../js/chat-live-message-component.js');
    const transcript = await import('../js/chat-transcript-component.js');
    const { projectChatTranscriptMessage } = await import('../js/chat-transcript-presentation.js');
    const host = document.createElement('main');
    const restored = document.createElement('main');
    document.body.append(host, restored);
    const message = { role: 'assistant' as const, content: '**Safe emphasis**\n\n<img src=x onerror=alert(1)>\n\n[bad](javascript:alert(1))' };
    const handle = live.createChatLiveMessage(host, {}, () => true);
    try {
      live.publishChatLiveText(handle.element, message.content.slice(0, 35));
      expect(handle.element.textContent).toBe(message.content.slice(0, 35));
      expect(handle.element.querySelector('strong, img')).toBeNull();
      live.publishChatLiveText(handle.element, message.content);
      expect(handle.element.textContent).toBe(message.content);
      expect(handle.element.querySelector('strong, img')).toBeNull();
      expect(live.completeChatLiveMessage(handle.element, message)).toBe(true);
      transcript.renderChatTranscript(restored, { entries: [{ key: message, persona: null, message: projectChatTranscriptMessage(message, -1) }], earlier: 0, fork: null });
      const discussion = live.snapshotChatCompatibilityMessage(message).message;
      for (const root of [handle.element, restored, discussion]) {
        expect(root.querySelector('strong')?.textContent).toBe('Safe emphasis');
        expect(root.querySelector('img, script, svg, [onerror], a[href^="javascript:"]')).toBeNull();
        expect(root.textContent).toContain('<img src=x onerror=alert(1)>');
      }
    } finally {
      handle.dispose(); transcript.disposeChatTranscript(); host.remove(); restored.remove();
    }
  });

  it('routes Biology Score and EMF model output through the same renderer', () => {
    const biologySections = fs.readFileSync(path.join(ROOT, 'js', 'biology-score-sections.js'), 'utf8');
    const biologyScores = fs.readFileSync(path.join(ROOT, 'js', 'biology-scores.js'), 'utf8');
    const emfInterpretation = fs.readFileSync(path.join(ROOT, 'js', 'emf-interpretation.js'), 'utf8');

    const biologyAI = fs.readFileSync(path.join(ROOT, 'js', 'components', 'BiologyAIPresentation.svelte'), 'utf8');
    const biologyAnswer = fs.readFileSync(path.join(ROOT, 'js', 'components', 'BiologyAIAnswer.svelte'), 'utf8');
    expect(biologySections).toContain("from './components/BiologyAIPresentation.svelte.html.js'");
    expect(biologySections).toContain("return renderBiologyAI({ kind: 'answer', view: projectBiologyAIAnswer(score, getBiologyAIState(score)) });");
    expect(biologyAI).toContain("import BiologyAIAnswer from './BiologyAIAnswer.svelte'");
    expect(biologyAI).toContain('<BiologyAIAnswer view={props.view}/>');
    expect(biologyAnswer).toContain("import {renderMarkdown} from '../markdown.js'");
    expect(biologyAnswer).toContain('{@html renderMarkdown(view.text)}');
    expect(biologyScores).toContain('replaceScoreMarkup(panel, renderScoreAIAnswer(current))');
    expect(emfInterpretation).toContain('body.innerHTML = renderMarkdown(clean)');
    expect(emfInterpretation).toContain("const finalHTML = finalText ? renderMarkdown(finalText) : renderEMFInterpretationStatus('No response received.');");
    expect(emfInterpretation.split('body.innerHTML = finalHTML;')).toHaveLength(3);
    expect(emfInterpretation).not.toContain('body.innerHTML = finalText;');
  });
});

it('keeps saved Biology interpretation and summary payloads inert in rendered cards', async () => {
  const { state } = await import('../js/state.js');
  const { renderScoreAIAnswer, renderScoreAISummary } = await import('../js/biology-score-sections.js');
  const previous = state.importedData;
  const score = { id: 'markdown-security', available: [], missing: [], flags: [], profileContext: {} };
  try {
    (state as { importedData: unknown }).importedData = { biologyScoreAI: { [score.id]: {
      text: '**Safe emphasis**\n\n<img src=x onerror=alert(1)>\n\n[bad](javascript:alert(1))',
      summary: '<svg onload=alert(1)>Summary</svg>', updatedAt: 1,
    } } };
    const root = document.createElement('div');
    root.innerHTML = renderScoreAIAnswer(score) + renderScoreAISummary(score);
    expect(root.querySelector('strong')?.textContent).toBe('Safe emphasis');
    expect(root.querySelector('img, svg, script, [onload], [onerror], a[href^="javascript:"]')).toBeNull();
    expect(root.textContent).toContain('<svg onload=alert(1)>Summary</svg>');
  } finally { (state as { importedData: unknown }).importedData = previous; }
});

describe('private native conversation source links', () => {
  const href = '#getbased-chat-source-v1/profile-a/thread-b/12/user/' + 'a'.repeat(64);
  it('renders only an exact opaque source hash as an inert native action link', () => {
    const root = renderIntoDom(`[Historical <source>](${href})`), link = root.querySelector('a')!;
    expect(link.getAttributeNames().sort()).toEqual(['data-chat-message-action', 'href']);
    expect(link.getAttribute('href')).toBe(href); expect(link.dataset.chatMessageAction).toBe('open-conversation-result');
    expect(link.textContent).toBe('Historical <source>'); expect(link.querySelector('source')).toBeNull();
  });
  it.each([href + '/delete', href + '?profile=other', href + '#extra', '#getbased-chat-source-v1/arbitrary', 'javascript:' + href, href + '" onclick="alert(1)'])('keeps malformed source URL inert: %s', url => {
    const root = renderIntoDom(`[Source](${url})`), link = root.querySelector('a')!;
    expect(link.dataset.chatMessageAction).toBeUndefined(); expect(link.getAttribute('href')).toBe('#'); expect(root.querySelector('[onclick]')).toBeNull();
  });

  it('preserves asterisks in Markdown link URLs without corrupting href with emphasis tags', () => {
    const root = renderIntoDom('[**Lab** guide](https://example.com/a*b*c?x=**1**)'), link = root.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('https://example.com/a*b*c?x=**1**');
    expect(link.querySelector('strong')?.textContent).toBe('Lab');
  });

  it('preserves paired tildes and asterisks inside bare URLs while still wrapping delimited URLs', () => {
    const bare = renderIntoDom('See https://example.com/~~draft~~ and https://example.com/a*b*c');
    expectAllowlistedDom(bare);
    const bareLinks = Array.from(bare.querySelectorAll('a'));
    expect(bareLinks.map(a => a.getAttribute('href'))).toEqual([
      'https://example.com/~~draft~~',
      'https://example.com/a*b*c',
    ]);
    expect(bare.querySelector('del, em')).toBeNull();

    const wrapped = renderIntoDom('~~https://example.com/old~~ and **see https://example.com/bold**');
    expectAllowlistedDom(wrapped);
    expect(wrapped.querySelector('del > a')?.getAttribute('href')).toBe('https://example.com/old');
    expect(wrapped.querySelector('strong > a')?.getAttribute('href')).toBe('https://example.com/bold');
  });

  it('stays linear-time on large messages with thousands of delimiter-terminated bare URLs', () => {
    const payload = 'https://a.example/* '.repeat(5000);
    const start = performance.now();
    const html = renderMarkdown(payload);
    const elapsedMs = performance.now() - start;
    expect(elapsedMs).toBeLessThan(500);
    expect(html.includes('href="https://a.example/*"')).toBe(true);
  });
});
