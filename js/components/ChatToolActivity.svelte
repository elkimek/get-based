<script lang="ts">
  import { chatToolActivityLabel, type ChatToolActivity } from '../../shared/chat-tool-activity.js';
  import ChatMessageIcon from './ChatMessageIcon.svelte';
  let { activity, live = false }: { activity?: ChatToolActivity[] | undefined; live?: boolean } = $props();
  let details = $state<HTMLDetailsElement>();
  let elapsedSec = $state(0);
  let workedSec = $state(0);
  $effect(() => { if (!live && details) details.open = false; });
  $effect(() => {
    if (!live) return;
    const started = Date.now();
    elapsedSec = 0;
    const timer = setInterval(() => {
      const next = Math.floor((Date.now() - started) / 1000);
      elapsedSec = next;
      workedSec = next;
    }, 1000);
    return () => {
      workedSec = Math.max(workedSec, Math.floor((Date.now() - started) / 1000));
      clearInterval(timer);
    };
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
    return mins > 0 ? `${mins}m ${rem}s` : `${rem}s`;
  }
  function runningVerb(step: ChatToolActivity): string {
    return chatToolActivityLabel(step).replace(/^(Read|Prepare|Find|Search|Open|Check) /, word => (
      { 'Read ': 'Reading ', 'Prepare ': 'Preparing ', 'Find ': 'Finding ', 'Search ': 'Searching ', 'Open ': 'Opening ', 'Check ': 'Checking ' } as Record<string, string>
    )[word] || word);
  }
  const active = $derived(activity?.findLast(step => step.status === 'running'));
  const issue = $derived(activity?.find(step => step.status === 'failed') || activity?.find(step => step.status === 'interrupted'));
  const totalCount = $derived(activity?.length || 0);
  const completedCount = $derived(activity?.filter(step => step.status === 'completed').length || 0);
  const failedCount = $derived(activity?.filter(step => step.status === 'failed').length || 0);
  const readDoneCount = $derived(activity?.filter(step => step.status === 'completed' && toolIcon(step.tool) === 'file-read').length || 0);
  const draftDoneCount = $derived(activity?.filter(step => step.status === 'completed' && toolIcon(step.tool) === 'card-draft').length || 0);
  const searchDoneCount = $derived(activity?.filter(step => step.status === 'completed' && toolIcon(step.tool) === 'search').length || 0);
  const navDoneCount = $derived(activity?.filter(step => step.status === 'completed' && toolIcon(step.tool) === 'compass').length || 0);
  const runningLabel = $derived(active ? runningVerb(active) : '');
  const betweenRoundLabel = $derived(draftDoneCount > 0 ? 'Finishing response…' : 'Preparing response…');
  const summary = $derived(active
    ? `${runningLabel}…`
    : live
      ? (draftDoneCount > 0
        ? `Prepared ${draftDoneCount} ${draftDoneCount === 1 ? 'review card' : 'review cards'} · finishing response…`
        : readDoneCount > 0
          ? `Read ${readDoneCount} ${readDoneCount === 1 ? 'source' : 'sources'} · preparing response…`
          : completedCount > 0
            ? `${completedCount} ${completedCount === 1 ? 'step' : 'steps'} done · preparing response…`
            : 'Preparing response…')
      : issue
        ? (issue.status === 'failed'
          ? (completedCount > 0 ? `Action needs attention (${completedCount} completed, ${failedCount} failed)` : 'Action needs attention')
          : 'Action interrupted')
        : `${totalCount} ${totalCount === 1 ? 'action' : 'actions'} completed`);

  interface LiveTimelineRow { key: string; icon: 'file-read' | 'card-draft' | 'search' | 'compass' | 'refresh'; text: string; status: 'running' | 'completed' }
  const liveTimeline = $derived.by((): LiveTimelineRow[] => {
    if (!live || !activity?.length) return [];
    const rows: LiveTimelineRow[] = [];
    if (readDoneCount > 0) {
      rows.push({ key: 'reads', icon: 'file-read', text: `Read ${readDoneCount} ${readDoneCount === 1 ? 'source' : 'sources'}`, status: 'completed' });
    }
    if (searchDoneCount > 0) {
      rows.push({ key: 'searches', icon: 'search', text: `Searched ${searchDoneCount} ${searchDoneCount === 1 ? 'query' : 'queries'}`, status: 'completed' });
    }
    if (draftDoneCount > 0) {
      rows.push({ key: 'drafts', icon: 'card-draft', text: `Prepared ${draftDoneCount} ${draftDoneCount === 1 ? 'review card' : 'review cards'}`, status: 'completed' });
    }
    if (navDoneCount > 0) {
      rows.push({ key: 'nav', icon: 'compass', text: `Opened ${navDoneCount} ${navDoneCount === 1 ? 'view' : 'views'}`, status: 'completed' });
    }
    if (active) {
      rows.push({ key: `active:${active.id}`, icon: toolIcon(active.tool), text: `${runningVerb(active)}…`, status: 'running' });
    } else {
      rows.push({ key: 'thinking', icon: 'refresh', text: betweenRoundLabel, status: 'running' });
    }
    return rows;
  });
</script>
{#if activity?.length}
  <div class="chat-tool-activity-wrap" data-tool-live={live ? 'true' : undefined}>
    <details class="chat-tool-activity" data-chat-tool-activity data-tool-live={live ? 'true' : undefined} aria-label="App activity" bind:this={details}>
      <summary>
        <span class="chat-tool-glyph" class:chat-tool-running={live} aria-hidden="true"><ChatMessageIcon name={live ? 'refresh' : issue ? 'x' : 'check'} /></span>
        <span class="chat-tool-summary" role={live ? 'status' : undefined} aria-live={live ? 'polite' : undefined}>{summary}</span>
        {#if live && elapsedSec > 0}<span class="chat-tool-elapsed" aria-hidden="true">{formatElapsed(elapsedSec)}</span>{:else if !live && workedSec > 0}<span class="chat-tool-elapsed" aria-hidden="true">Worked for {formatElapsed(workedSec)}</span>{/if}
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
      </ol>
      <p>Proposed changes still require Apply.</p>
    </details>
    {#if live && liveTimeline.length}
      <ul class="chat-tool-timeline" aria-hidden="true">
        {#each liveTimeline as item (item.key)}
          <li data-tool-timeline-status={item.status} data-tool-icon={item.icon}>
            <span class="chat-tool-kind-glyph" class:chat-tool-running={item.status === 'running'}><ChatMessageIcon name={item.icon} /></span>
            <span>{item.text}</span>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
{/if}
