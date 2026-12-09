<script lang="ts">
  import { chatReviewLifecycle } from '../../shared/chat-review-contract.js';
  import type { AgentDraftCard } from '../agent-draft-presentation.js';
  import { DRAFT_CONTROL } from '../chat-message-actions-classes.js';
  let { cards, index }: { cards: AgentDraftCard[]; index?: string | undefined } = $props();
  const actionablePendingCount = $derived(cards.filter(card => !card.nativeOnly && !card.requiresRefresh && !!card.id && chatReviewLifecycle(card.status, card.nativeOnly).canReview).length);
  const appliedCount = $derived(cards.filter(card => card.status === 'applied').length);
  const collapseBatch = $derived(cards.length >= 3);
  const showNextStepAfterBatchApply = $derived(collapseBatch && actionablePendingCount === 0 && appliedCount >= 3);

  type DraftRow = AgentDraftCard['rows'][number];
  type DisplayGroup = { key: string; label: string; badge?: string; items: DraftRow[] };

  function groupPrimaryRows(rows: DraftRow[]): DisplayGroup[] {
    const primary = rows.filter(row => !row.secondary);
    const hasCurrent = new Set(primary.filter(r => r.label.endsWith(' · current')).map(r => r.label.slice(0, -10)));
    const groups: DisplayGroup[] = [];
    for (let i = 0; i < primary.length; i++) {
      const row = primary[i]!;
      const addMatch = /^(.+?) · add$/.exec(row.label);
      if (addMatch) {
        const base = addMatch[1]!;
        const last = groups.at(-1);
        if (last && last.badge === 'add' && last.label === base) {
          last.items.push(row);
        } else {
          groups.push({ key: `add:${base}:${i}`, label: base, badge: 'add', items: [row] });
        }
        continue;
      }
      const proposedMatch = /^(.+?) · proposed$/.exec(row.label);
      const displayLabel = proposedMatch && !hasCurrent.has(proposedMatch[1]!) ? proposedMatch[1]! : row.label;
      groups.push({ key: row.changeIndex !== undefined ? `${row.label}:${row.changeIndex}` : `${row.label}:${i}`, label: displayLabel, items: [row] });
    }
    return groups;
  }
</script>
{#snippet draftCard(card: AgentDraftCard)}
  {@const groups = groupPrimaryRows(card.rows)}
  {@const showSummary = !card.title || (card.summary && card.summary !== card.title && !(groups.length === 1 && groups[0]!.badge === 'add'))}
  <section class="chat-agent-draft chat-agent-draft-{card.status} gb:message-actions:mt-3 gb:message-actions:p-3.5 gb:message-actions:border gb:message-actions:border-[color-mix(in_srgb,var(--accent)_32%,var(--border))] gb:message-actions:rounded-[12px] gb:message-actions:bg-[color-mix(in_srgb,var(--accent)_5%,var(--bg-card))] gb:message-actions:text-ink gb:message-actions:[&.chat-agent-draft-discarded]:opacity-[.72] gb:message-actions:[&.chat-agent-draft-applying]:opacity-70" aria-label="Agent-proposed change" data-chat-agent-draft-view>
    <div class="chat-agent-draft-heading gb:message-actions:flex gb:message-actions:items-center gb:message-actions:justify-between gb:message-actions:gap-2.5 gb:message-actions:text-[13px] gb:message-actions:font-semibold">
      <span>{card.nativeOnly ? 'Previous proposal' : (card.title || 'Proposed change')}</span>
      <span class="gb:message-actions:flex gb:message-actions:items-center gb:message-actions:gap-2">
        {#if card.canOpenDestination && !card.nativeOnly}<button type="button" class="chat-agent-draft-open gb:message-actions:bg-transparent gb:message-actions:border-0 gb:message-actions:p-0 gb:message-actions:text-[11px] gb:message-actions:font-semibold gb:message-actions:text-accent gb:message-actions:cursor-pointer" data-chat-message-action="open-draft-destination" data-chat-message-index={index} data-chat-message-draft-id={card.id}>Open</button>{/if}
        <small class="gb:message-actions:text-secondary gb:message-actions:text-[10px] gb:message-actions:font-medium gb:message-actions:uppercase gb:message-actions:tracking-[.04em]">{chatReviewLifecycle(card.status, card.nativeOnly).label}</small>
      </span>
    </div>
    {#if showSummary}
      <p class="gb:message-actions:mt-1 gb:message-actions:mb-2 gb:message-actions:text-[11px] gb:message-actions:text-secondary gb:message-actions:[overflow-wrap:anywhere]">{card.summary}</p>
    {/if}
    <div class="chat-agent-draft-details gb:message-actions:mt-2 gb:message-actions:grid gb:message-actions:gap-1.5">
      {#each groups as group (group.key)}
        {#if group.badge === 'add'}
          <div class="chat-agent-draft-row gb:message-actions:grid gb:message-actions:grid-cols-[minmax(88px,.32fr)_minmax(0,1fr)] gb:message-actions:max-[480px]:grid-cols-1 gb:message-actions:max-[480px]:gap-y-1 gb:message-actions:gap-x-3 gb:message-actions:text-[11.5px]">
            <span class="gb:message-actions:text-secondary gb:message-actions:font-medium gb:message-actions:[overflow-wrap:anywhere]">{group.label} <span class="gb:message-actions:text-[10px] gb:message-actions:text-muted">+{group.items.length}</span></span>
            <ul class="gb:message-actions:m-0 gb:message-actions:p-0 gb:message-actions:list-none gb:message-actions:grid gb:message-actions:gap-1">
              {#each group.items as row, itemIdx (row.changeIndex !== undefined ? `${row.label}:${row.changeIndex}` : `${row.label}:${itemIdx}`)}
                <li class="gb:message-actions:flex gb:message-actions:items-baseline gb:message-actions:justify-between gb:message-actions:gap-2">
                  <strong class="gb:message-actions:font-medium gb:message-actions:whitespace-pre-wrap gb:message-actions:[overflow-wrap:anywhere]">{row.value}</strong>
                  {#if row.changeIndex !== undefined && card.id}<button type="button" class="chat-agent-draft-omit gb:message-actions:shrink-0 gb:message-actions:bg-transparent gb:message-actions:border-0 gb:message-actions:p-0 gb:message-actions:text-[10px] gb:message-actions:text-muted gb:message-actions:hover:text-ink gb:message-actions:cursor-pointer" data-chat-message-action="omit-context-change" data-chat-message-index={index} data-chat-message-draft-id={card.id} data-chat-change-index={row.changeIndex} aria-label="Remove {row.value} from {group.label}">Remove</button>{/if}
                </li>
              {/each}
            </ul>
          </div>
        {:else}
          {@const row = group.items[0]!}
          <div class="chat-agent-draft-row gb:message-actions:grid gb:message-actions:grid-cols-[minmax(88px,.32fr)_minmax(0,1fr)] gb:message-actions:max-[480px]:grid-cols-1 gb:message-actions:max-[480px]:gap-y-0.5 gb:message-actions:gap-x-3 gb:message-actions:text-[11.5px]"><span class="gb:message-actions:text-secondary gb:message-actions:[overflow-wrap:anywhere]">{group.label}</span><strong class="gb:message-actions:font-medium gb:message-actions:whitespace-pre-wrap gb:message-actions:[overflow-wrap:anywhere]">{row.value}{#if row.changeIndex !== undefined && card.id} <button type="button" class="chat-agent-draft-omit gb:message-actions:ml-1.5 gb:message-actions:bg-transparent gb:message-actions:border-0 gb:message-actions:p-0 gb:message-actions:text-[10px] gb:message-actions:text-muted gb:message-actions:hover:text-ink gb:message-actions:cursor-pointer" data-chat-message-action="omit-context-change" data-chat-message-index={index} data-chat-message-draft-id={card.id} data-chat-change-index={row.changeIndex} aria-label="Remove {row.label}">Remove</button>{/if}</strong></div>
        {/if}
      {/each}
    </div>
    {#if card.rows.some(row => row.secondary)}
      <details class="chat-agent-draft-meta gb:message-actions:mt-2 gb:message-actions:text-[11px]">
        <summary class="gb:message-actions:cursor-pointer gb:message-actions:text-muted gb:message-actions:hover:text-secondary gb:message-actions:select-none gb:message-actions:focus-visible:outline-2 gb:message-actions:focus-visible:outline-accent gb:message-actions:focus-visible:outline-offset-2">Why &amp; source</summary>
        <div class="gb:message-actions:mt-1.5 gb:message-actions:grid gb:message-actions:gap-1">
          {#each card.rows.filter(row => row.secondary) as row, rowIdx (`${row.label}:${rowIdx}`)}<div class="chat-agent-draft-row gb:message-actions:grid gb:message-actions:grid-cols-[minmax(88px,.32fr)_minmax(0,1fr)] gb:message-actions:max-[480px]:grid-cols-1 gb:message-actions:max-[480px]:gap-y-0.5 gb:message-actions:gap-x-3 gb:message-actions:text-[11px]"><span class="gb:message-actions:text-secondary gb:message-actions:[overflow-wrap:anywhere]">{row.label}</span><strong class="gb:message-actions:font-medium gb:message-actions:whitespace-pre-wrap gb:message-actions:[overflow-wrap:anywhere]">{row.value}</strong></div>{/each}
        </div>
      </details>
    {/if}
    {#if card.nativeOnly}
      <p role="status" class="gb:message-actions:mt-2.5 gb:message-actions:text-xs gb:message-actions:text-secondary">This historical proposal cannot change data through chat. Use its native editor.</p>
    {:else}
    {#if chatReviewLifecycle(card.status, card.nativeOnly).canReview}
      {#if card.requiresRefresh}<p class="gb:message-actions:mt-2.5 gb:message-actions:text-xs gb:message-actions:text-secondary">This older proposal needs a fresh review. Refreshing reads current data and does not save the change.</p>{/if}
      <div class="chat-agent-draft-controls gb:message-actions:flex gb:message-actions:flex-wrap gb:message-actions:gap-[7px] gb:message-actions:mt-3">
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
{/snippet}
{#if actionablePendingCount >= 2}
  <div class="chat-agent-draft-batch gb:message-actions:mt-3 gb:message-actions:flex gb:message-actions:flex-wrap gb:message-actions:items-center gb:message-actions:justify-between gb:message-actions:gap-2 gb:message-actions:p-3 gb:message-actions:rounded-[12px] gb:message-actions:border gb:message-actions:border-[color-mix(in_srgb,var(--accent)_35%,var(--border))] gb:message-actions:bg-[color-mix(in_srgb,var(--accent)_6%,var(--bg-card))] gb:message-actions:text-xs" data-chat-agent-draft-batch>
    <span class="gb:message-actions:text-ink gb:message-actions:font-semibold">{actionablePendingCount} pending proposals</span>
    <div class="gb:message-actions:flex gb:message-actions:flex-wrap gb:message-actions:gap-[7px]">
      <button type="button" class="chat-agent-draft-apply-all {DRAFT_CONTROL} gb:message-actions:bg-accent gb:message-actions:text-on-accent gb:message-actions:border-accent" data-chat-message-action="apply-all-agent-drafts" data-chat-message-index={index}>Apply all ({actionablePendingCount})</button>
      <button type="button" class="chat-agent-draft-discard-all {DRAFT_CONTROL} gb:message-actions:bg-surface gb:message-actions:text-secondary" data-chat-message-action="discard-all-agent-drafts" data-chat-message-index={index}>Discard all</button>
    </div>
  </div>
{/if}
{#if showNextStepAfterBatchApply}
  <div class="chat-agent-draft-next-step gb:message-actions:mt-3 gb:message-actions:p-3 gb:message-actions:rounded-[12px] gb:message-actions:border gb:message-actions:border-[color-mix(in_srgb,var(--green)_35%,var(--border))] gb:message-actions:bg-[color-mix(in_srgb,var(--green)_6%,var(--bg-card))] gb:message-actions:flex gb:message-actions:flex-wrap gb:message-actions:items-center gb:message-actions:justify-between gb:message-actions:gap-2 gb:message-actions:text-xs" data-chat-agent-draft-next-step>
    <span class="gb:message-actions:text-ink gb:message-actions:font-semibold">Saved {appliedCount} updates to your profile</span>
    <div class="gb:message-actions:flex gb:message-actions:flex-wrap gb:message-actions:gap-[7px]">
      <button type="button" class="{DRAFT_CONTROL} gb:message-actions:bg-accent gb:message-actions:text-on-accent gb:message-actions:border-accent" data-chat-message-action="start-blood-tests-next-step" data-chat-message-index={index}>Recommend starter blood tests →</button>
      <button type="button" class="{DRAFT_CONTROL} gb:message-actions:bg-surface gb:message-actions:text-secondary" data-chat-message-action="import-health-file-from-draft" data-chat-message-index={index}>Import existing labs</button>
    </div>
  </div>
{/if}
{#if collapseBatch}
  <details class="chat-agent-drafts-disclosure gb:message-actions:mt-2" data-chat-agent-drafts-disclosure>
    <summary class="gb:message-actions:cursor-pointer gb:message-actions:py-1 gb:message-actions:text-xs gb:message-actions:font-medium gb:message-actions:text-secondary gb:message-actions:hover:text-ink gb:message-actions:select-none gb:message-actions:focus-visible:outline-2 gb:message-actions:focus-visible:outline-accent gb:message-actions:focus-visible:outline-offset-2">
      {actionablePendingCount > 0 ? `Review ${cards.length} proposed updates individually` : `View ${cards.length} proposal details`}
    </summary>
    {#each cards as card, cardIdx (card.id || cardIdx)}
      {@render draftCard(card)}
    {/each}
  </details>
{:else}
  {#each cards as card, cardIdx (card.id || cardIdx)}
    {@render draftCard(card)}
  {/each}
{/if}
