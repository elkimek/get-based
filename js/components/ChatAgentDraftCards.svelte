<script lang="ts">
  import { chatReviewLifecycle } from '../../shared/chat-review-contract.js';
  import type { AgentDraftCard } from '../agent-draft-presentation.js';
  import { DRAFT_CONTROL } from '../chat-message-actions-classes.js';
  let { cards, index }: { cards: AgentDraftCard[]; index?: string | undefined } = $props();
  const actionablePendingCount = $derived(cards.filter(card => !card.nativeOnly && !card.requiresRefresh && !!card.id && chatReviewLifecycle(card.status, card.nativeOnly).canReview).length);
</script>
{#if actionablePendingCount >= 2}
  <div class="chat-agent-draft-batch gb:message-actions:mt-3 gb:message-actions:flex gb:message-actions:flex-wrap gb:message-actions:items-center gb:message-actions:justify-between gb:message-actions:gap-2 gb:message-actions:text-xs" data-chat-agent-draft-batch>
    <span class="gb:message-actions:text-secondary gb:message-actions:font-semibold">{actionablePendingCount} pending proposals</span>
    <div class="gb:message-actions:flex gb:message-actions:flex-wrap gb:message-actions:gap-[7px]">
      <button type="button" class="chat-agent-draft-apply-all {DRAFT_CONTROL} gb:message-actions:bg-accent gb:message-actions:text-on-accent gb:message-actions:border-accent" data-chat-message-action="apply-all-agent-drafts" data-chat-message-index={index}>Apply all ({actionablePendingCount})</button>
      <button type="button" class="chat-agent-draft-discard-all {DRAFT_CONTROL} gb:message-actions:bg-surface gb:message-actions:text-secondary" data-chat-message-action="discard-all-agent-drafts" data-chat-message-index={index}>Discard all</button>
    </div>
  </div>
{/if}
{#each cards as card, cardIdx (card.id || cardIdx)}
  <section class="chat-agent-draft chat-agent-draft-{card.status} gb:message-actions:mt-3 gb:message-actions:p-3 gb:message-actions:border gb:message-actions:border-[color-mix(in_srgb,var(--accent)_38%,var(--border))] gb:message-actions:rounded-[10px] gb:message-actions:bg-[color-mix(in_srgb,var(--accent)_7%,var(--bg-card))] gb:message-actions:text-ink gb:message-actions:[&.chat-agent-draft-discarded]:opacity-[.72] gb:message-actions:[&.chat-agent-draft-applying]:opacity-70" aria-label="Agent-proposed change" data-chat-agent-draft-view>
    <div class="chat-agent-draft-heading gb:message-actions:flex gb:message-actions:items-center gb:message-actions:justify-between gb:message-actions:gap-2.5 gb:message-actions:text-xs gb:message-actions:font-bold">
      <span>{card.nativeOnly ? 'Previous proposal' : 'Proposed change'}</span>
      <span class="gb:message-actions:flex gb:message-actions:items-center gb:message-actions:gap-2">
        {#if card.canOpenDestination && !card.nativeOnly}<button type="button" class="chat-agent-draft-open gb:message-actions:bg-transparent gb:message-actions:border-0 gb:message-actions:p-0 gb:message-actions:text-[11px] gb:message-actions:font-semibold gb:message-actions:text-accent gb:message-actions:cursor-pointer" data-chat-message-action="open-draft-destination" data-chat-message-index={index} data-chat-message-draft-id={card.id}>Open</button>{/if}
        <small class="gb:message-actions:text-secondary gb:message-actions:text-[10px] gb:message-actions:uppercase gb:message-actions:tracking-[.04em]">{chatReviewLifecycle(card.status, card.nativeOnly).label}</small>
      </span>
    </div>
    <p class="gb:message-actions:my-[7px] gb:message-actions:text-xs gb:message-actions:[overflow-wrap:anywhere]">{card.summary}</p>
    <div class="chat-agent-draft-details gb:message-actions:grid gb:message-actions:gap-1">
      {#each card.rows.filter(row => !row.secondary) as row, rowIdx (row.changeIndex !== undefined ? `${row.label}:${row.changeIndex}` : `${row.label}:${rowIdx}`)}<div class="chat-agent-draft-row gb:message-actions:grid gb:message-actions:grid-cols-[minmax(72px,.35fr)_minmax(0,1fr)] gb:message-actions:max-[480px]:grid-cols-1 gb:message-actions:max-[480px]:gap-y-0.5 gb:message-actions:gap-[9px] gb:message-actions:text-[11px]"><span class="gb:message-actions:text-secondary gb:message-actions:[overflow-wrap:anywhere]">{row.label}</span><strong class="gb:message-actions:font-medium gb:message-actions:whitespace-pre-wrap gb:message-actions:[overflow-wrap:anywhere]">{row.value}{#if row.changeIndex !== undefined && card.id} <button type="button" class="chat-agent-draft-omit gb:message-actions:ml-1.5 gb:message-actions:bg-transparent gb:message-actions:border-0 gb:message-actions:p-0 gb:message-actions:text-[10px] gb:message-actions:text-secondary gb:message-actions:underline gb:message-actions:cursor-pointer" data-chat-message-action="omit-context-change" data-chat-message-index={index} data-chat-message-draft-id={card.id} data-chat-change-index={row.changeIndex} aria-label="Remove {row.label}">Remove</button>{/if}</strong></div>{/each}
    </div>
    {#if card.rows.some(row => row.secondary)}
      <details class="chat-agent-draft-meta gb:message-actions:mt-2 gb:message-actions:text-[11px]">
        <summary class="gb:message-actions:cursor-pointer gb:message-actions:text-secondary gb:message-actions:select-none gb:message-actions:focus-visible:outline-2 gb:message-actions:focus-visible:outline-accent gb:message-actions:focus-visible:outline-offset-2">Why &amp; source</summary>
        <div class="gb:message-actions:mt-1.5 gb:message-actions:grid gb:message-actions:gap-1">
          {#each card.rows.filter(row => row.secondary) as row, rowIdx (`${row.label}:${rowIdx}`)}<div class="chat-agent-draft-row gb:message-actions:grid gb:message-actions:grid-cols-[minmax(72px,.35fr)_minmax(0,1fr)] gb:message-actions:max-[480px]:grid-cols-1 gb:message-actions:max-[480px]:gap-y-0.5 gb:message-actions:gap-[9px] gb:message-actions:text-[11px]"><span class="gb:message-actions:text-secondary gb:message-actions:[overflow-wrap:anywhere]">{row.label}</span><strong class="gb:message-actions:font-medium gb:message-actions:whitespace-pre-wrap gb:message-actions:[overflow-wrap:anywhere]">{row.value}</strong></div>{/each}
        </div>
      </details>
    {/if}
    {#if card.nativeOnly}
      <p role="status" class="gb:message-actions:mt-2.5 gb:message-actions:text-xs gb:message-actions:text-secondary">This historical proposal cannot change data through chat. Use its native editor.</p>
    {:else}
    {#if chatReviewLifecycle(card.status, card.nativeOnly).canReview}
      {#if card.requiresRefresh}<p class="gb:message-actions:mt-2.5 gb:message-actions:text-xs gb:message-actions:text-secondary">This older proposal needs a fresh review. Refreshing reads current data and does not save the change.</p>{/if}
      <div class="chat-agent-draft-controls gb:message-actions:flex gb:message-actions:flex-wrap gb:message-actions:gap-[7px] gb:message-actions:mt-2.5">
        <button type="button" class="chat-agent-draft-apply {DRAFT_CONTROL} gb:message-actions:bg-accent gb:message-actions:text-on-accent gb:message-actions:border-accent" data-chat-message-action="apply-agent-draft" data-chat-message-index={index} data-chat-message-draft-id={card.id}>{card.requiresRefresh ? 'Refresh review' : 'Apply'}</button>
        <button type="button" class="chat-agent-draft-discard {DRAFT_CONTROL} gb:message-actions:bg-surface gb:message-actions:text-secondary" data-chat-message-action="discard-agent-draft" data-chat-message-index={index} data-chat-message-draft-id={card.id}>Discard</button>
      </div>
    {:else}
      {#if card.status!=='pending'}
        <div class="chat-agent-draft-status chat-agent-draft-status-{card.status} gb:message-actions:mt-[9px] gb:message-actions:flex gb:message-actions:flex-wrap gb:message-actions:items-center gb:message-actions:gap-2 gb:message-actions:text-[11px] gb:message-actions:font-semibold gb:message-actions:text-secondary">
          <span>{card.status === 'applying' ? 'Applying…' : card.status === 'applied' ? 'Applied to getbased' : card.status === 'undone' ? 'Undone' : card.status === 'discarded' ? 'Discarded' : card.status === 'superseded' ? 'Replaced by a newer proposal. Review the latest card.' : card.status === 'conflict' ? 'Data changed — ask for a new proposal. Nothing was applied.' : 'Outcome unconfirmed — check your data before proposing this change again.'}</span>
          {#if card.status === 'applied' && card.canUndo && card.id}<button type="button" class="chat-agent-draft-undo {DRAFT_CONTROL} gb:message-actions:bg-surface gb:message-actions:text-secondary" data-chat-message-action="undo-agent-draft" data-chat-message-index={index} data-chat-message-draft-id={card.id}>Undo</button>{/if}
        </div>
      {/if}
    {/if}
    {/if}
  </section>
{/each}
