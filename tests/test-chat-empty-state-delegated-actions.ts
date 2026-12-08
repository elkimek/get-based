#!/usr/bin/env node
import { readRepositorySource } from './helpers/repository-source.js';
import { createLegacyAssertions } from './helpers/legacy-assertions.js';
// Chat empty-state delegated-action source guards.

const src = readRepositorySource('js/chat-empty-state.js', 'utf8');
const profileView = readRepositorySource('js/components/ChatProfileSetup.svelte');
const emptyView = readRepositorySource('js/components/ChatEmptyState.svelte');
const emptyProjection = readRepositorySource('js/chat-empty-presentation.ts');

const { assert, results: legacyAssertions } = createLegacyAssertions(" -- ");

console.log('=== Chat Empty State Delegated Actions ===');

const inlineHandlerRe = /\bon(?:click|change|input|submit|keydown|keyup)=/;
const directAssignmentRe = /\.(?:onclick|onchange|oninput)\s*=/;

assert('chat-empty-state.js has no inline event attributes',
  !inlineHandlerRe.test(src));
assert('chat-empty-state.js avoids direct event property assignment',
  !directAssignmentRe.test(src));
assert('Chat empty state installs click/change/input delegates on the container',
  /container\.addEventListener\('click', handleChatEmptyClick\)/.test(src)
    && /container\.addEventListener\('change', handleChatEmptyChange\)/.test(src)
    && /container\.addEventListener\('input', handleChatEmptyInput\)/.test(src));
assert('renderEmptyChatState installs delegates before rendering branches',
  /export function renderEmptyChatState\(container, panel\) \{\s*installChatEmptyStateDelegates\(container\);/.test(src));
assert('Chat empty actions are scoped to the current container',
  /event\.currentTarget\?\.contains\(actionEl\)/.test(src));
assert('Chat empty click delegate does not blanket-prevent defaults',
  !/event\.preventDefault\(\)/.test(src));
assert('Chat empty click delegate only stops propagation for scoped action set',
  /CHAT_EMPTY_STOP_PROPAGATION_ACTIONS\.has\(action\)[\s\S]*event\.stopPropagation\(\)/.test(src));
assert('mtDNA import input lookup is scoped to the current container',
  /event\.currentTarget\?\.querySelector\('#mtdna-onboard-input'\)/.test(src)
    && !/document\.getElementById\('mtdna-onboard-input'\)/.test(src));
assert('Rendered chat empty-state buttons declare button type',
  !/<button(?! type=)/.test(src));

[
  'save-profile',
  'set-profile-sex',
  'height-unit-changed',
  'save-location',
  'save-profile-advance',
  'resume-ai',
  'skip-extras',
  'open-cycle-editor',
  'open-supplements-editor',
  'import-dna',
  'import-mtdna',
  'import-mtdna-file',
  'open-wearables-settings',
  'start-context-interview',
  'use-prompt',
  'request-lab-import-provider',
  'open-provider-quiz',
  'scroll-context-cards',
  'start-lab-import',
  'set-onboarding-focus',
].forEach(action => {
  assert(`Chat empty action ${action} is rendered or handled`,
    src.includes(`data-chat-empty-action="${action}"`) || src.includes(`action === '${action}'`)
      || src.includes(`actionEl.dataset.chatEmptyAction === '${action}'`));
});

assert('Profile sex action passes sex through data attribute',
  profileView.includes("[['male', 'Male'], ['female', 'Female']]")
    && profileView.includes('data-chat-empty-action="set-profile-sex" data-sex={value}')
    && /setChatProfileSex\(actionEl\.dataset\.sex/.test(src));
assert('Prompt buttons store prompt text in data attributes',
  emptyView.includes('data-chat-empty-action={item.action} data-prompt={item.prompt}')
    && emptyProjection.includes("action: 'use-prompt'")
    && /useChatPrompt\(actionEl\.dataset\.prompt/.test(src));
assert('mtDNA file import clears the file input after handoff',
  /action === 'import-mtdna-file'[\s\S]*handleMtDNAFile[\s\S]*actionEl\.value = '';/.test(src));

console.log(`\nResults: ${legacyAssertions.pass} passed, ${legacyAssertions.fail} failed, ${legacyAssertions.pass + legacyAssertions.fail} total`);
if (legacyAssertions.fail > 0) process.exit(1);
