<svelte:options runes={true}/>
<script lang="ts">
  import {tipsClasses as c} from '../tips-classes.js';
</script>
<div data-tips-view class={c('rec-disclosure-banner')}>
  General educational information only — getbased is not a medical device. These tips are not medical advice, instructions, or a care plan, and are not intended to diagnose, treat, cure, mitigate, or prevent any disease or condition. Do not start, stop, or change any medication or supplement based on these tips. Consult a qualified healthcare professional first, especially if pregnant, nursing, or taking medications. Intended for adults. Product links may be affiliate links — brands cannot pay for placement.
  <button class={c('rec-disclosure-btn')} data-rec-action="accept-disclosure">I understand</button>
</div>
