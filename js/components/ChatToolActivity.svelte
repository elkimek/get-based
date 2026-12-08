<script lang="ts">
  import { chatToolActivityLabel, type ChatToolActivity } from '../../shared/chat-tool-activity.js';
  import ChatMessageIcon from './ChatMessageIcon.svelte';
  let { activity, live = false }: { activity?: ChatToolActivity[] | undefined; live?: boolean } = $props();
  let details = $state<HTMLDetailsElement>();
  let elapsedSec = $state(0);
  $effect(() => {
    if (!details) return;
    details.open = live;
  });
  $effect(() => {
    if (!live) { elapsedSec = 0; return; }
    const started = Date.now();
    elapsedSec = 0;
    const timer = setInterval(() => { elapsedSec = Math.floor((Date.now() - started) / 1000); }, 1000);
    return () => clearInterval(timer);
  });
  function toolIcon(tool: string): 'file-read' | 'card-draft' | 'search' | 'compass' {
    if (tool.startsWith('getbased_search_')) return 'search';
    if (tool === 'getbased_navigate') return 'compass';
    if (tool.startsWith('getbased_draft_') || tool === 'getbased_request_app') return 'card-draft';
    return 'file-read';
  }
  function formatElapsed(sec: number): string {
    const mins = Math.floor(sec / 60);
    const rem = sec % 60;
    return `${mins}:${rem < 10 ? '0' : ''}${rem}`;
  }
  const active = $derived(activity?.findLast(step => step.status === 'running'));
  const issue = $derived(activity?.find(step => step.status === 'failed') || activity?.find(step => step.status === 'interrupted'));
  const totalCount = $derived(activity?.length || 0);
  const completedCount = $derived(activity?.filter(step => step.status === 'completed').length || 0);
  const failedCount = $derived(activity?.filter(step => step.status === 'failed').length || 0);
  const readDoneCount = $derived(activity?.filter(step => step.status === 'completed' && step.tool.startsWith('getbased_read_')).length || 0);
  const draftDoneCount = $derived(activity?.filter(step => step.status === 'completed' && step.tool.startsWith('getbased_draft_')).length || 0);
  const runningLabel = $derived(active
    ? chatToolActivityLabel(active).replace(/^(Read|Prepare|Find|Search|Open|Check) /, word => ({ 'Read ': 'Reading ', 'Prepare ': 'Preparing ', 'Find ': 'Finding ', 'Search ': 'Searching ', 'Open ': 'Opening ', 'Check ': 'Checking ' } as Record<string, string>)[word] || word)
    : '');
  const betweenRoundLabel = $derived(draftDoneCount > 0
    ? 'Finishing summary & recommendations…'
    : readDoneCount > 0
      ? 'Preparing review cards…'
      : 'Preparing response…');
  const summary = $derived(active
    ? (totalCount > 1 ? `${runningLabel}… (${completedCount + 1}/${totalCount})` : `${runningLabel}…`)
    : live
      ? (draftDoneCount > 0
        ? `Prepared ${draftDoneCount} ${draftDoneCount === 1 ? 'review card' : 'review cards'} · finishing response…`
        : readDoneCount > 0
          ? `Read ${readDoneCount} ${readDoneCount === 1 ? 'source' : 'sources'} · preparing drafts…`
          : completedCount > 0
            ? `${completedCount} ${completedCount === 1 ? 'step' : 'steps'} done · preparing response…`
            : 'Preparing response…')
      : issue
        ? (issue.status === 'failed'
          ? (completedCount > 0 ? `Action needs attention (${completedCount} completed, ${failedCount} failed)` : 'Action needs attention')
          : 'Action interrupted')
        : `${totalCount} ${totalCount === 1 ? 'action' : 'actions'} completed`);
</script>
{#if activity?.length}
  <details class="chat-tool-activity" data-chat-tool-activity data-tool-live={live ? 'true' : undefined} aria-label="App activity" bind:this={details}>
    <summary>
      <span class="chat-tool-glyph" class:chat-tool-running={live} aria-hidden="true"><ChatMessageIcon name={live ? 'refresh' : issue ? 'x' : 'check'} /></span>
      <span class="chat-tool-summary" role={live ? 'status' : undefined} aria-live={live ? 'polite' : undefined}>{summary}</span>
      {#if live}<span class="chat-tool-live-badge" aria-hidden="true">Working{#if elapsedSec > 0} · {formatElapsed(elapsedSec)}{/if}</span>{/if}
      <span class="chat-tool-chevron" aria-hidden="true">›</span>
    </summary>
    <ol>
      {#each activity as step (step.id)}
        <li data-tool-status={step.status} data-tool-icon={toolIcon(step.tool)}>
          <span class="chat-tool-kind-glyph" aria-hidden="true"><ChatMessageIcon name={toolIcon(step.tool)} /></span>
          <span class="chat-tool-step-body">
            <span class="chat-tool-step-label">{chatToolActivityLabel(step)}</span>
            <span class="chat-tool-step-status">{step.status === 'running' ? 'Running' : step.status === 'completed' ? 'Completed' : step.status === 'failed' ? 'Failed' : 'Interrupted'}</span>
          </span>
          <span class="chat-tool-glyph chat-tool-state-glyph" aria-hidden="true"><ChatMessageIcon name={step.status === 'completed' ? 'check' : step.status === 'running' ? 'refresh' : 'x'} /></span>
        </li>
      {/each}
      {#if live && !active}
        <li class="chat-tool-thinking-row" data-tool-status="running" aria-hidden="true">
          <span class="chat-tool-glyph chat-tool-running"><ChatMessageIcon name="refresh" /></span>
          <span class="chat-tool-step-body"><span class="chat-tool-step-label">{betweenRoundLabel}</span></span>
        </li>
      {/if}
    </ol>
    <p>Proposed changes still require Apply.</p>
  </details>
{/if}
