export interface ChangelogEntry {
  version: string;
  date: string;
  title: string;
  items: string[];
  forceShow?: boolean;
}
// Current release kept separate so the historical archive remains bounded.
export const CURRENT_RELEASE = { version: '1.29.0', date: '2026-12-09', title: 'Conversational onboarding, web search citations, and a full app-wide audit', items: [
  '<b>A calmer first visit with conversational onboarding.</b> Set up your health background just by talking or typing in chat. getbased gathers your goals, routine, and history into compact review cards you approve before saving, then guides you to blood tests as a clear next step.',
  '<b>Smarter chat with on-demand web search and citations.</b> Supported cloud models now search the web only when your question needs current information and show clickable sources. Web search starts on by default — you can toggle it off anytime in chat, and your preference carries across backups and encrypted sync.',
  '<b>Faster, clearer AI chat and voice.</b> Streaming replies feel snappier, live progress shows what chat is doing step by step, and suggested health updates support batch review and Undo. Voice dictation adds a live streaming preview right in the composer.',
  '<b>More ways to run AI locally and self-host.</b> vLLM and llama.cpp join Ollama, LM Studio, and Unsloth Studio as first-class Local AI options, Antigravity joins self-hosted CLI agents, CLI agent setup and Companion controls are unified and easier to pair, and Companion installation is smoother on macOS, Linux, and Windows. You can also explore getbased in read-only Demo Mode or deploy your own copy with 1-click Vercel and Cloudflare buttons.',
  '<b>Upgraded Biology Scores, Genome, Nutrition, and Supplements.</b> Biology Scores use calibrated optimal scoring with clearer context guardrails and trend callouts, Genome expands to 89 curated health SNPs, Nutrition refreshes History and quick drink logging, and Supplements adds an expanded mitochondrial evidence catalog.',
  '<b>More accurate lab units and wearable data.</b> Fixed lab unit conversions across EU, US, Australia/NZ, and PDF imports, preserved open reference ranges cleanly, and improved wearable and body-measurement reliability across Apple Health, Oura, WHOOP, Polar, Withings, and Google Health.',
  '<b>End-to-end reliability, privacy, and accessibility audit.</b> Every major area of getbased — from PDF privacy redaction, Cycle tracking, Sun & Light, EMF, and Knowledge Base to Encrypted Sync, Backups, Custom Personas, and Themes — went through a thorough audit, tightening privacy controls, syncing profile height and preferences reliably, and improving theme contrast and screen-reader labels.',
] } satisfies ChangelogEntry;
