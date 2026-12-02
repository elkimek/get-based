<script lang="ts">
  let {failed = false}: {failed?: boolean} = $props();
</script><svelte:options preserveWhitespace={true}/>{#if failed}<div class="dashboard-widget-empty" role="status">
      Light &amp; Sun could not load. Reload or open Light &amp; Sun to retry.
    </div>{:else}<div class="dashboard-widget-empty" aria-busy="true" aria-live="polite">
      Loading Light &amp; Sun…
    </div>{/if}