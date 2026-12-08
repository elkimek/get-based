<script lang="ts">
  import { flushSync } from 'svelte';
  import ChatToolActivity from './ChatToolActivity.svelte';
  import type { ChatToolActivity as Activity } from '../../shared/chat-tool-activity.js';
  import ChatMessageActions from './ChatMessageActions.svelte';
  import ChatAttestationBadge from './ChatAttestationBadge.svelte';
  import ChatStoredImages from './ChatStoredImages.svelte';
  import ChatCitations from './ChatCitations.svelte';
  import ChatMessageEditor from './ChatMessageEditor.svelte';
  import ChatRecommendations from './ChatRecommendations.svelte';
  import { ownChatMessageEditorHost, type ChatMessageEditorView } from '../chat-message-editor-component.js';
  import { MESSAGE_BUBBLE, NORMAL_BUBBLE, AUTO_BUBBLE, USER_BUBBLE, ASSISTANT_BUBBLE } from '../chat-transcript-classes.js';
  import type { ChatTranscriptMessage } from '../chat-transcript-presentation.js';
  let { view, liveText = null, activity = [] }: { view: ChatTranscriptMessage; liveText?: string | null; activity?: Activity[] } = $props();
  let editor = $state<ChatMessageEditorView | null>(null);
  let editorBusy = $state(false);
  function editHost(root: HTMLElement) {
    return ownChatMessageEditorHost(root, next => flushSync(() => { editor = next; editorBusy = false; }), value => flushSync(() => { editorBusy = value; }));
  }
</script>
<ChatToolActivity activity={liveText !== null ? activity : view.toolActivity} live={liveText !== null && (liveText === '' || activity.some(step => step.status === 'running'))} />
<div class="chat-msg chat-{view.role === 'user' ? 'user' : 'ai'} chat-avatar-anchor {MESSAGE_BUBBLE} {view.auto ? AUTO_BUBBLE : NORMAL_BUBBLE + ' ' + (view.role === 'user' ? USER_BUBBLE : ASSISTANT_BUBBLE)}"
  class:chat-msg-auto={view.auto} class:chat-avatar-photo={view.avatar.photo} class:chat-avatar-branded={view.avatar.branded}
  id={view.index >= 0 ? `chat-msg-${view.index}` : undefined} role="article" aria-label={view.label}
  data-chat-transcript-message data-chat-avatar-role={view.role} data-chat-avatar-text={view.avatar.text}
  data-chat-streaming={liveText !== null ? 'true' : undefined} style:display={liveText === '' ? 'none' : null}
  style:--chat-avatar-image={view.avatar.image ? `url("${view.avatar.image}")` : null} style:--chat-avatar-image-size={view.avatar.size}
  use:editHost>
  {#if editor}
    <ChatMessageEditor draft={editor.draft} current={editor.current} cancel={editor.cancel} submit={editor.submit} busy={editorBusy}/>
  {:else if liveText !== null}
    <div class="gb:transcript:whitespace-pre-wrap">{liveText}</div><div class="chat-live-working" aria-hidden="true"><span></span><span></span><span></span></div>
  {:else}
    {#if view.images}<ChatStoredImages view={view.images}/>{/if}
    {#if view.error !== null}
      <span class="gb:transcript:text-[var(--red)]">{view.error}</span>
      {#if view.errorDetail}
        <details class="chat-error-details gb:transcript:mt-1.5 gb:transcript:text-xs gb:transcript:text-secondary">
          <summary class="gb:transcript:cursor-pointer gb:transcript:select-none gb:transcript:hover:text-ink">Error details</summary>
          <p class="gb:transcript:mt-1 gb:transcript:mb-0 gb:transcript:font-mono gb:transcript:text-[11px] gb:transcript:whitespace-pre-wrap gb:transcript:[overflow-wrap:anywhere]">{view.errorDetail}</p>
        </details>
      {/if}
    {:else}<div class="chat-msg-body">{@html view.body}</div>{/if}
    {#if view.stopped}<div class="chat-stopped-note gb:transcript:mt-1.5 gb:transcript:italic gb:transcript:text-[11px] gb:transcript:text-secondary">[stopped]</div>{/if}
    {#if view.truncated}<div class="chat-stopped-note gb:transcript:mt-1.5 gb:transcript:flex gb:transcript:flex-wrap gb:transcript:items-center gb:transcript:gap-2 gb:transcript:italic gb:transcript:text-[11px] gb:transcript:text-secondary"><span>[output limit reached - ask "continue" to finish]</span>{#if view.actions?.retry}<button type="button" class="chat-continue-truncated gb:transcript:not-italic gb:transcript:rounded-control gb:transcript:border gb:transcript:border-accent gb:transcript:bg-transparent gb:transcript:px-2 gb:transcript:py-0.5 gb:transcript:text-[11px] gb:transcript:font-semibold gb:transcript:text-accent gb:transcript:cursor-pointer gb:transcript:hover:bg-accent gb:transcript:hover:text-on-accent gb:transcript:focus-visible:outline-2 gb:transcript:focus-visible:outline-accent" data-chat-message-action="continue-truncated">Continue</button>{/if}</div>{/if}
    {#if view.usage}<div class="chat-cost-footnote gb:transcript:mt-1.5 gb:transcript:text-[11px] gb:transcript:text-secondary">{view.usage.text}{#if view.usage.receipt}<ChatAttestationBadge view={view.usage.receipt.badge} footnote/>{/if}</div>{/if}
    {#if view.attribution}<div class="chat-provider-attribution gb:transcript:font-[650] gb:transcript:mt-1.5 gb:transcript:text-[11px] gb:transcript:text-secondary">{view.attribution}</div>{/if}
    {#if view.actions}<ChatMessageActions view={view.actions}/>{/if}
    {#if view.webSources}
      <details class="chat-web-sources gb:transcript:mt-2 gb:transcript:border-t gb:transcript:border-line gb:transcript:pt-2" data-chat-message-action="contain-click">
        <summary class="chat-web-sources-summary gb:transcript:list-none gb:transcript:cursor-pointer gb:transcript:select-none gb:transcript:flex gb:transcript:items-center gb:transcript:gap-1.5 gb:transcript:py-0.5 gb:transcript:text-[11px] gb:transcript:text-secondary gb:transcript:hover:text-ink gb:transcript:[&::-webkit-details-marker]:hidden gb:transcript:pointer-coarse:min-h-11 gb:transcript:focus-visible:outline-2 gb:transcript:focus-visible:outline-accent gb:transcript:focus-visible:outline-offset-2"><span aria-hidden="true">🌐</span> {view.webSources.length} web source{view.webSources.length !== 1 ? 's' : ''}</summary>
        <ul class="chat-web-sources-list gb:transcript:mt-1.5 gb:transcript:mb-0 gb:transcript:pl-0 gb:transcript:list-none gb:transcript:flex gb:transcript:flex-col gb:transcript:gap-1">
          {#each view.webSources as source}
            <li class="chat-web-source gb:transcript:border gb:transcript:border-line gb:transcript:rounded-sm gb:transcript:bg-secondary-surface gb:transcript:px-2.5 gb:transcript:py-1.5 gb:transcript:text-[11px] gb:transcript:min-w-0">
              <a href={source.url} target="_blank" rel="noopener noreferrer" class="chat-web-source-link gb:transcript:flex gb:transcript:items-center gb:transcript:gap-2 gb:transcript:text-accent gb:transcript:no-underline gb:transcript:hover:underline gb:transcript:min-w-0">
                <span class="gb:transcript:flex-1 gb:transcript:min-w-0 gb:transcript:truncate gb:transcript:font-medium">{source.title}</span>
                <span class="gb:transcript:shrink-0 gb:transcript:font-mono gb:transcript:text-[10px] gb:transcript:text-secondary">{source.host}</span>
              </a>
              {#if source.snippet}<p class="gb:transcript:mt-1 gb:transcript:mb-0 gb:transcript:text-secondary gb:transcript:leading-normal gb:transcript:line-clamp-2">{source.snippet}</p>{/if}
            </li>
          {/each}
        </ul>
      </details>
    {/if}
    {#if view.citations}<ChatCitations view={view.citations}/>{/if}
    {#if view.emfHint}<div class="chat-emf-hint gb:transcript:text-xs gb:transcript:text-secondary gb:transcript:mt-2.5 gb:transcript:py-1.5 gb:transcript:px-2.5 gb:transcript:bg-accent-fill gb:transcript:border-l-[3px] gb:transcript:border-accent gb:transcript:rounded-r gb:transcript:leading-normal"><span aria-hidden="true">💡</span> Curious about your EMF environment? <button type="button" class="gb:transcript:border-0 gb:transcript:bg-transparent gb:transcript:p-0 gb:transcript:text-accent gb:transcript:font-medium gb:transcript:cursor-pointer gb:transcript:underline gb:transcript:focus-visible:outline-2 gb:transcript:focus-visible:outline-accent" data-chat-message-action="open-emf-assessment" data-umami-event="emf-nudge-chat">Open the assessment →</button></div>{/if}
    {#if view.recommendations}<ChatRecommendations view={view.recommendations} index={view.index} attention={view.recommendationAttention}/>{/if}
  {/if}
</div>
