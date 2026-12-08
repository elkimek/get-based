<script lang="ts">
  import { captureControl, type ChatCaptureView } from '../chat-voice-contract.js';
  import { cancelOwnedChatVoice, sendOwnedChatVoice, toggleOwnedChatVoice } from '../chat-voice-view.js';
  import { COMPOSER_TOOL_BUTTON } from '../chat-composer-classes.js';
  const FALLBACK_LEVELS = [0.14, 0.14, 0.14, 0.14, 0.14, 0.14, 0.14, 0.14, 0.14, 0.14, 0.14, 0.14, 0.14, 0.14];
  let { view, root }: { view: ChatCaptureView; root: HTMLElement; } = $props();
  let control = $derived(captureControl(view));
  let bars = $derived(view.levels && view.levels.length > 0 ? view.levels : FALLBACK_LEVELS);
  let busyLabel = $derived(
    view.mode === 'transcribing'
      ? `Transcribing${view.elapsed ? ` · ${view.elapsed}` : '…'}`
      : view.mode === 'requesting'
        ? 'Allow mic…'
        : 'Preparing…',
  );
  let voiceBtn = $state<HTMLButtonElement | undefined>(undefined);
  let prevVoiceControl: HTMLElement | null = null;
  $effect.pre(() => {
    void view.mode;
    const doc = root?.ownerDocument;
    const active = doc?.activeElement;
    prevVoiceControl = active instanceof HTMLElement
      && (active.id === 'chat-voice-btn' || (Boolean(active.closest('[data-chat-owned-voice]')) && root?.contains(active)))
      ? active
      : null;
  });
  $effect(() => {
    const mode = view.mode;
    const removedControl = prevVoiceControl;
    prevVoiceControl = null;
    if (!removedControl || removedControl.isConnected) return;
    const doc = root?.ownerDocument;
    if (!voiceBtn || !doc || doc.activeElement === voiceBtn) return;
    // Restore focus only when the previously focused voice button was unmounted
    // by a mode transition (never during in-place waveform/timer updates), and
    // do not steal focus from #chat-input after transcription completes.
    if (mode !== 'idle' || doc.activeElement === doc.body || doc.activeElement === null) {
      voiceBtn.focus();
    }
  });
</script>
{#if control.recording}
  <div class="chat-voice-bar" data-chat-owned-voice role="group" aria-label="Voice recording controls">
    <div class="chat-voice-pill">
      <button type="button" class="chat-voice-pill-cancel" aria-label="Cancel recording" title="Cancel recording" onclick={() => cancelOwnedChatVoice(root)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
      <span class="chat-voice-pill-dot" aria-hidden="true"></span>
      <span class="chat-voice-pill-timer" aria-hidden="true">{view.elapsed || '0:00'}</span>
      <span class="chat-voice-waveform" aria-hidden="true">
        {#each bars as level, idx (idx)}
          <span class="chat-voice-bar-item" style:height={`${Math.round(4 + Math.max(0.06, Math.min(1, level)) * 14)}px`}></span>
        {/each}
      </span>
      <button bind:this={voiceBtn} type="button" id="chat-voice-btn" data-chat-action="toggle-voice-recording" data-chat-owned-voice
        class="chat-voice-btn chat-voice-pill-confirm recording"
        aria-label={control.label} aria-pressed="true" title="Stop and insert into message"
        onclick={() => toggleOwnedChatVoice(root)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>
      </button>
    </div>
    <button type="button" class="chat-voice-pill-send" aria-label="Stop and send message" title="Stop, transcribe, and send" onclick={() => sendOwnedChatVoice(root)}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>
    </button>
  </div>
{:else if control.busy}
  <div class="chat-voice-bar" data-chat-owned-voice role="group" aria-label="Voice transcription controls">
    <div class="chat-voice-pill is-busy">
      <span class="chat-voice-busy-dot" aria-hidden="true"></span>
      <span class="chat-voice-busy-label">{busyLabel}</span>
      <button bind:this={voiceBtn} type="button" id="chat-voice-btn" data-chat-action="toggle-voice-recording" data-chat-owned-voice
        class="chat-voice-btn chat-voice-pill-cancel busy"
        disabled={control.disabled} aria-label={control.label} aria-pressed="false" title={control.title}
        onclick={() => toggleOwnedChatVoice(root)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>
  </div>
{:else}
  <button bind:this={voiceBtn} type="button" id="chat-voice-btn" data-chat-action="toggle-voice-recording" data-chat-owned-voice
    class="chat-voice-btn {COMPOSER_TOOL_BUTTON} gb:composer:disabled:opacity-50 gb:composer:disabled:cursor-not-allowed gb:composer:[&.recording]:border-danger gb:composer:[&.recording]:text-danger-ink gb:composer:[&.recording]:bg-[color-mix(in_srgb,var(--red)_14%,var(--bg-card))] gb:composer:[&.recording]:motion-safe:animate-pulse gb:composer:[&.busy]:opacity-70"
    class:recording={control.recording} class:busy={control.busy} disabled={control.disabled}
    aria-label={control.label} aria-pressed={control.recording} title={control.title} onclick={()=>toggleOwnedChatVoice(root)}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v3M8 22h8"/></svg>
  </button>
{/if}
