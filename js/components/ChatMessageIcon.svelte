<script lang="ts">
  import { MESSAGE_ACTION_ICON } from '../chat-message-actions-classes.js';
  let { name }: { name: 'copy' | 'check' | 'x' | 'refresh' | 'edit' | 'fork' | 'file-read' | 'card-draft' | 'search' | 'compass' } = $props();
</script>
<svg width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" aria-hidden="true" class={MESSAGE_ACTION_ICON}>
  {#if name === 'copy'}<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
  {:else if name === 'check'}<path d="M20 6 9 17l-5-5"/>
  {:else if name === 'x'}<path d="M18 6 6 18"/><path d="m6 6 12 12"/>
  {:else if name === 'refresh'}<path d="M21 12a9 9 0 0 1-15.6 6.1"/><path d="M3 12A9 9 0 0 1 18.6 5.9"/><path d="M18 2v4h4"/><path d="M6 22v-4H2"/>
  {:else if name === 'edit'}<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>
  {:else if name === 'file-read'}<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M8 13h8"/><path d="M8 17h5"/>
  {:else if name === 'card-draft'}<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9h6"/><path d="M7 13h4"/><path d="M16 11v4"/><path d="M14 13h4"/>
  {:else if name === 'search'}<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>
  {:else if name === 'compass'}<circle cx="12" cy="12" r="9"/><polygon points="16 8 14 14 8 16 10 10 16 8"/>
  {:else}<circle cx="6" cy="5" r="2"/><circle cx="18" cy="5" r="2"/><circle cx="12" cy="19" r="2"/><path d="M6 7v2a4 4 0 0 0 4 4h2"/><path d="M18 7v2a4 4 0 0 1-4 4h-2v4"/>{/if}
</svg>
