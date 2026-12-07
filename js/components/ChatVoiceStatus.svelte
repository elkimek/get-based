<script lang="ts">
  import type { ChatCaptureView } from '../chat-voice-contract.js';
  import { cancelOwnedChatVoice } from '../chat-voice-view.js';
  let { view, root }: { view: ChatCaptureView; root?: HTMLElement | undefined; } = $props();
</script>
<div id="chat-voice-status" class="chat-voice-status gb:composer:min-h-3.5 gb:composer:flex gb:composer:items-center gb:composer:gap-2 gb:composer:font-mono gb:composer:text-[9.5px] gb:composer:leading-[1.4] gb:composer:text-secondary gb:composer:[&.error]:text-danger-ink gb:composer:[&[hidden]]:hidden" class:error={view.mode==='error'} role="status" aria-live="polite" hidden={!view.text}><span>{view.text}</span>{#if view.mode==='recording' && root}<button type="button" class="chat-voice-discard gb:composer:border-0 gb:composer:bg-transparent gb:composer:p-0 gb:composer:font-body gb:composer:text-[11px] gb:composer:text-danger-ink gb:composer:underline gb:composer:cursor-pointer gb:composer:focus-visible:outline-2 gb:composer:focus-visible:outline-accent" onclick={() => cancelOwnedChatVoice(root)}>Discard</button>{/if}</div>
