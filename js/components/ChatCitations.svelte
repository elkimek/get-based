<script lang="ts">
  import type { ChatCitations } from '../chat-message-content-contract.js';
  import { CITATION_BODY, CITATION_CARD, CITATION_DETAILS, CITATION_LIST, CITATION_SUMMARY, CITATION_SUMMARY_ROW } from '../chat-message-content-classes.js';
  let { view }: { view: ChatCitations } = $props();
  function containClicks(root: HTMLDetailsElement) {
    const contain = (event: Event) => event.stopPropagation();
    root.addEventListener('click', contain);
    return { destroy() { root.removeEventListener('click', contain); } };
  }
</script>
<details class="chat-lens-sources {CITATION_DETAILS}" data-chat-message-content data-chat-message-action="contain-click" use:containClicks>
  <summary class="chat-lens-sources-summary {CITATION_SUMMARY_ROW}">📎 {view.chunks.length} excerpt{view.chunks.length !== 1 ? 's' : ''} from {view.label}</summary>
  <div class="chat-lens-sources-body {CITATION_LIST}">
    {#each view.chunks as chunk}
      <details class="chat-lens-source {CITATION_CARD}" data-chat-message-action="contain-click">
        <summary class="chat-lens-source-summary {CITATION_SUMMARY} gb:message-content:gap-2 gb:message-content:px-2.5 gb:message-content:py-1.5">
          <span class="chat-lens-source-name gb:message-content:flex-1 gb:message-content:min-w-0 gb:message-content:truncate gb:message-content:font-mono gb:message-content:text-ink">{chunk.source}</span>
          {#if chunk.score !== null}<span class="chat-lens-source-score gb:message-content:shrink-0 gb:message-content:px-1.5 gb:message-content:py-px gb:message-content:rounded-[3px] gb:message-content:bg-[color-mix(in_srgb,var(--accent)_15%,var(--bg-card))] gb:message-content:text-ink gb:message-content:font-mono gb:message-content:text-[10px]" title="Cosine similarity">{chunk.score}</span>{/if}
        </summary>
        <div class="chat-lens-source-text {CITATION_BODY} gb:message-content:pt-2 gb:message-content:border-t gb:message-content:border-line gb:message-content:whitespace-pre-wrap">{#each chunk.lines as line, index}{line}{#if index < chunk.lines.length - 1}<br>{/if}{/each}</div>
      </details>
    {/each}
  </div>
</details>
