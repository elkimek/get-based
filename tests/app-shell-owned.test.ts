// @vitest-environment jsdom
import fs from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {beforeEach,expect,it} from 'vitest';
import {renderHTML} from '../js/components/AppShell.svelte.html.js';
import {ensureAppShell} from '../js/app-shell-component.js';
import {ensureChatShell} from '../js/chat-shell-component.js';
import {withAppShellSnapshot} from '../scripts/app-shell-snapshot.mjs';
import {staticKitTemplate} from '../scripts/sveltekit-contracts.mjs';
import {publishChatMessageEditing} from '../js/chat-message-editor-view.js';

const original=fs.readFileSync(path.join(process.cwd(),'tests/fixtures/app-shell-original.html.txt'),'utf8');
// Only annotation values actually present in the immutable native shell oracle.
const nativeAnnotationValues=new Set<string|null>();
const nativeOracle=document.createElement('div');nativeOracle.innerHTML=original;
const nativeComments=document.createTreeWalker(nativeOracle,NodeFilter.SHOW_COMMENT);
while(nativeComments.nextNode())nativeAnnotationValues.add(nativeComments.currentNode.nodeValue);
function host(){const node=document.createElement('div');node.id='app-shell-host';node.style.display='contents';node.innerHTML=renderHTML();return node;}
function element(id:string){const node=document.getElementById(id);if(!node)throw Error('Missing '+id);return node;}
function tree(node:Node):unknown {
 if(node.nodeType===8){expect(nativeAnnotationValues.has(node.nodeValue)).toBe(true);return null;}
 if(node instanceof Element)return {tag:node.tagName,namespace:node.namespaceURI,attrs:[...node.attributes].map(attr=>[attr.name,attr.value]),children:[...node.childNodes].filter(child=>child.nodeType!==8).map(tree)};
 return {type:node.nodeType,value:node.nodeValue};
}
beforeEach(()=>{document.body.replaceChildren(host());});
it('preserves every native element, ordered attribute, text, control default and SVG namespace',()=>{
 const native=document.createElement('div');native.innerHTML=original;const current=element('app-shell-host');
 // The only reviewed native accessibility delta makes the initially closed rail inert.
 const rails=native.querySelectorAll('#chat-thread-rail');expect(rails).toHaveLength(1);
 const rail=rails[0]!;expect([...rail.attributes].map(attr=>[attr.name,attr.value])).toEqual([['class','chat-thread-rail'],['id','chat-thread-rail']]);
 rail.setAttribute('inert','');expect(current.querySelectorAll('#chat-thread-rail[inert]')).toHaveLength(1);
  const toggle=native.querySelector('#sidebar-toggle')!;expect(toggle.hasAttribute('aria-controls')).toBe(false);expect(toggle.hasAttribute('aria-expanded')).toBe(false);
  toggle.setAttribute('aria-controls','sidebar-nav');toggle.setAttribute('aria-expanded','false');
  // Reviewed PR #1790 UX/a11y deltas: header "+ New conversation" button,
  // "Manage AI context" menu item, and keyboard-scrollable #chat-messages.
  const summaryBtn=native.querySelector('.chat-summary-btn')!;
  expect(native.querySelector('.chat-header-new-btn')).toBeNull();
  const newBtnHost=document.createElement('div');
  newBtnHost.innerHTML=`<button type="button" class="chat-header-new-btn gb:header:inline-flex gb:header:items-center gb:header:justify-center gb:header:shrink-0 gb:header:size-[30px] gb:header:border-0 gb:header:rounded-control gb:header:theme-cyber:rounded-none gb:header:bg-transparent gb:header:p-0 gb:header:text-secondary gb:header:cursor-pointer gb:header:leading-none gb:header:hover:bg-hover gb:header:hover:text-ink gb:header:focus-visible:outline-2 gb:header:focus-visible:outline-accent gb:header:focus-visible:outline-offset-2 gb:header:disabled:opacity-50 gb:header:disabled:cursor-default gb:header:pointer-coarse:min-h-11 gb:header:pointer-coarse:min-w-11" data-chat-action="create-thread" title="New conversation" aria-label="New conversation"><svg class="gb:header:block gb:header:size-4 gb:header:fill-none gb:header:stroke-current gb:header:stroke-2 gb:header:[stroke-linecap:round] gb:header:[stroke-linejoin:round]" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg></button> `;
  summaryBtn.before(...newBtnHost.childNodes);
  expect(current.querySelectorAll('.chat-header-new-btn')).toHaveLength(1);
  const clearBtn=native.querySelector('.chat-clear-btn')!;
  expect(native.querySelector('.chat-more-menu-popover [data-chat-action="open-chat-context"]')).toBeNull();
  const contextBtnHost=document.createElement('div');
  contextBtnHost.innerHTML=`<button type="button" class="gb:header:w-full gb:header:rounded-control gb:header:border-0 gb:header:bg-transparent gb:header:text-left gb:header:px-2.5 gb:header:py-[9px] gb:header:font-body gb:header:text-xs gb:header:text-ink gb:header:cursor-pointer gb:header:hover:bg-hover gb:header:focus-visible:outline-2 gb:header:focus-visible:outline-accent gb:header:pointer-coarse:min-h-11" data-chat-action="open-chat-context">Manage AI context</button> `;
  clearBtn.before(...contextBtnHost.childNodes);
  expect(current.querySelectorAll('.chat-more-menu-popover [data-chat-action="open-chat-context"]')).toHaveLength(1);
  const messages=native.querySelector('#chat-messages')!;
  expect([...messages.attributes].map(attr=>[attr.name,attr.value])).toEqual([
   ['class','chat-messages'],['id','chat-messages'],['role','log'],
   ['aria-live','off'],['aria-busy','false'],['aria-label','Conversation'],
  ]);
  for(const attr of [...messages.attributes])messages.removeAttribute(attr.name);
  for(const [name,value] of [
   ['class','chat-messages'],['id','chat-messages'],['role','log'],['tabindex','0'],
   ['aria-live','off'],['aria-busy','false'],['aria-label','Conversation'],
  ] as const)messages.setAttribute(name,value);
  expect(current.querySelector('#chat-messages')?.getAttribute('tabindex')).toBe('0');
  // Reviewed web-search audit delta: generalized auto-search header tooltip.
  const webSearchLabel = native.querySelector('.chat-websearch-toggle-label')!;
  expect(webSearchLabel.getAttribute('title')).toBe('Let AI search the web for current information (Venice & OpenRouter)');
  webSearchLabel.setAttribute('title', 'Let AI search the web automatically when needed');
  expect(current.querySelector('.chat-websearch-toggle-label')?.getAttribute('title')).toBe('Let AI search the web automatically when needed');
  // Reviewed theme-review delta: accent-driven glass/synth/neuro persona popup borders and glows.
  const personalityOptions = native.querySelector('#chat-personality-options')!;
  const originalPersonalityClass = 'chat-personality-options gb:persona:absolute gb:persona:top-[calc(100%+8px)] gb:persona:left-2.5 gb:persona:right-2.5 gb:persona:z-8 gb:persona:max-h-[min(420px,calc(100dvh-188px))] gb:persona:overflow-auto gb:persona:overscroll-contain gb:persona:p-2 gb:persona:border gb:persona:border-line gb:persona:rounded-[var(--radius)] gb:persona:bg-select-popup gb:persona:shadow-[0_18px_44px_rgba(0,0,0,.32)] gb:persona:[&[hidden]]:hidden gb:persona:max-[600px]:left-2 gb:persona:max-[600px]:right-2 gb:persona:theme-glass:border-[rgba(255,255,255,.22)] gb:persona:theme-glass:shadow-[0_26px_70px_-26px_rgba(0,0,0,.88),0_0_0_1px_rgba(201,134,255,.16)] gb:persona:theme-glass:backdrop-blur-[28px] gb:persona:theme-glass:backdrop-saturate-[150%] gb:persona:theme-synth:border-[rgba(255,43,214,.46)] gb:persona:theme-synth:shadow-[0_26px_72px_-26px_rgba(0,0,0,.9),0_0_34px_-14px_rgba(255,43,214,.65)] gb:persona:theme-neuro:border-[rgba(0,229,255,.4)] gb:persona:theme-neuro:shadow-[0_28px_72px_-28px_rgba(0,0,0,.92),0_0_36px_-16px_rgba(0,229,255,.62)]';
  const themedPersonalityClass = 'chat-personality-options gb:persona:absolute gb:persona:top-[calc(100%+8px)] gb:persona:left-2.5 gb:persona:right-2.5 gb:persona:z-8 gb:persona:max-h-[min(420px,calc(100dvh-188px))] gb:persona:overflow-auto gb:persona:overscroll-contain gb:persona:p-2 gb:persona:border gb:persona:border-line gb:persona:rounded-[var(--radius)] gb:persona:bg-select-popup gb:persona:shadow-[0_18px_44px_rgba(0,0,0,.32)] gb:persona:[&[hidden]]:hidden gb:persona:max-[600px]:left-2 gb:persona:max-[600px]:right-2 gb:persona:theme-glass:border-[rgba(255,255,255,.22)] gb:persona:theme-glass:shadow-[0_26px_70px_-26px_rgba(0,0,0,.88),0_0_0_1px_color-mix(in_srgb,var(--accent)_16%,transparent)] gb:persona:theme-glass:backdrop-blur-[28px] gb:persona:theme-glass:backdrop-saturate-[150%] gb:persona:theme-synth:border-[color-mix(in_srgb,var(--accent)_46%,transparent)] gb:persona:theme-synth:shadow-[0_26px_72px_-26px_rgba(0,0,0,.9),0_0_34px_-14px_color-mix(in_srgb,var(--accent)_65%,transparent)] gb:persona:theme-neuro:border-[color-mix(in_srgb,var(--accent)_40%,transparent)] gb:persona:theme-neuro:shadow-[0_28px_72px_-28px_rgba(0,0,0,.92),0_0_36px_-16px_color-mix(in_srgb,var(--accent)_62%,transparent)]';
  expect(personalityOptions.getAttribute('class')).toBe(originalPersonalityClass);
  personalityOptions.setAttribute('class', themedPersonalityClass);
  expect(current.querySelector('#chat-personality-options')?.getAttribute('class')).toBe(themedPersonalityClass);
  // Reviewed PR #1817 voice shortcut delta: Alt+M tooltip on idle dictation button.
  const voiceBtn = native.querySelector('#chat-voice-btn')!;
  expect(voiceBtn.getAttribute('title')).toBe('Speak message');
  voiceBtn.setAttribute('title', 'Speak message (Alt+M)');
  expect(current.querySelector('#chat-voice-btn')?.getAttribute('title')).toBe('Speak message (Alt+M)');
  // Components add inert compiler comments; constrain every candidate annotation
 // while retaining complete native elements, ordered attributes and text.
 const comments=document.createTreeWalker(current,NodeFilter.SHOW_COMMENT);while(comments.nextNode())tree(comments.currentNode);
 expect([...current.children].map(tree)).toEqual([...native.children].flatMap(child=>child.id==='chat-shell-host'?[...child.children].map(tree):[tree(child)]));
 expect(current.querySelectorAll('#chat-panel')).toHaveLength(1);expect(current.querySelector('#chat-panel')!.hasAttribute('inert')).toBe(true);
 const input=current.querySelector<HTMLInputElement>('#pdf-input')!,old=native.querySelector<HTMLInputElement>('#pdf-input')!;
 expect([input.type,input.multiple,input.accept,input.value,input.disabled]).toEqual([old.type,old.multiple,old.accept,old.value,old.disabled]);
});
it('hydrates once retaining Welcome, controls, focus, restored values and live feature hosts',()=>{
 const header=document.querySelector('.header')!,welcome=document.querySelector('[data-prerendered-welcome]')!;
 const input=element('chat-input') as HTMLTextAreaElement;input.value='Browser restored draft';input.focus();
 const menu=element('sidebar-toggle'),main=element('main-content'),sidebar=element('sidebar-nav'),modal=element('detail-modal');
 expect(ensureAppShell()).toBe(true);expect(ensureChatShell()).toBe(true);expect(document.querySelector('.header')).toBe(header);expect(document.querySelector('[data-prerendered-welcome]')).toBe(welcome);
 expect(element('chat-input')).toBe(input);expect(input.value).toBe('Browser restored draft');expect(document.activeElement).toBe(input);
 const live=document.createElement('article');live.textContent='Router-owned page';main.replaceChildren(live);
 const navigation=document.createElement('button');navigation.textContent='Router-owned category';sidebar.append(navigation);
 const dialog=document.createElement('input');dialog.value='Unsaved modal';modal.append(dialog);
 publishChatMessageEditing(true);publishChatMessageEditing(false);ensureAppShell();ensureChatShell();
 expect(element('main-content')).toBe(main);expect(main.firstChild).toBe(live);expect(sidebar.firstChild).toBe(navigation);expect(modal.firstChild).toBe(dialog);
 expect(element('sidebar-toggle')).toBe(menu);expect(element('chat-input')).toBe(input);expect(input.value).toBe('Browser restored draft');
});
it('retires replaced native ownership and does not hydrate the Kit-owned route again',()=>{
 ensureAppShell();const old=element('chat-input');document.body.replaceChildren(host());expect(ensureAppShell()).toBe(true);expect(element('chat-input')).not.toBe(old);
 const kit=document.createElement('div');kit.id='kit-root';kit.innerHTML=renderHTML();document.body.replaceChildren(kit);
 const input=element('chat-input');expect(ensureAppShell()).toBe(true);expect(ensureChatShell()).toBe(true);expect(element('chat-input')).toBe(input);
});
it('mounts the emitted Kit page once and disposes its shell without touching sibling hosts', async () => {
 const load = createRequire(import.meta.url);
 const page = load('../js/kit/routes/app/+page.svelte.native.js') as typeof import('../js/kit/routes/app/+page.svelte.native.js');
 const reference = host(), root = document.createElement('div'), sibling = document.createElement('div');
 root.id = 'kit-root';
 sibling.textContent = 'Independent host';
 document.body.replaceChildren(root, sibling);
 const view = page.mount(page.default, {target: root});
 try {
  page.flushSync();
  const control = element('chat-input') as HTMLTextAreaElement;
  const originalControl = reference.querySelector<HTMLTextAreaElement>('#chat-input')!;
  expect(root.querySelectorAll('#chat-input')).toHaveLength(1);
  expect(root.querySelectorAll('[data-prerendered-welcome]')).toHaveLength(1);
  expect([...root.children].map(node => node.id)).toEqual([...reference.children].map(node => node.id));
  expect({placeholder: control.placeholder, value: control.value, disabled: control.disabled})
   .toEqual({placeholder: originalControl.placeholder, value: originalControl.value, disabled: originalControl.disabled});
  control.value = 'Existing draft in the Kit route';
  control.focus();
  expect(ensureAppShell()).toBe(true);
  expect(ensureChatShell()).toBe(true);
  expect(element('chat-input')).toBe(control);
  expect(document.activeElement).toBe(control);
  expect(control.value).toBe('Existing draft in the Kit route');
 } finally {
  await page.unmount(view);
 }
 expect(root.children).toHaveLength(0);
 expect(sibling.isConnected).toBe(true);
 expect(sibling.textContent).toBe('Independent host');
});
it('changes only shell snapshot bytes and fails closed for missing or duplicate shell markers',()=>{
 const before='<!doctype html><html><head></head><body><div id="legal-consent-overlay">Gate</div><script src="js/legal-consent-bootstrap.js"></script>';
 const after='<script src="version.js" defer></script><script type="module" src="js/main.js"></script></body></html>';
 const source=before+'<!-- APP_SVELTE_SHELL_START -->old<!-- APP_SVELTE_SHELL_END -->'+after;
 const snapshot=withAppShellSnapshot(source,renderHTML());expect(snapshot.startsWith(before)).toBe(true);expect(snapshot.endsWith(after)).toBe(true);
 expect(withAppShellSnapshot(snapshot,renderHTML())).toBe(snapshot);expect(snapshot.match(/id="main-content"/g)).toHaveLength(1);expect(snapshot.match(/id="chat-panel"/g)).toHaveLength(1);
 expect(()=>withAppShellSnapshot('',renderHTML())).toThrow('one generated App');expect(()=>withAppShellSnapshot(source+source,renderHTML())).toThrow('one generated App');
});
it('gives the Kit route the whole shell while retaining the original document and bootstrap order',()=>{
 const index=fs.readFileSync(path.join(process.cwd(),'index.html'),'utf8');const output=staticKitTemplate(index);
 expect(output.startsWith('<!DOCTYPE html>')).toBe(index.startsWith('<!DOCTYPE html>'));
 const begin=index.indexOf('<!-- APP_SVELTE_SHELL_START'),end=index.indexOf('<!-- APP_SVELTE_SHELL_END -->')+'<!-- APP_SVELTE_SHELL_END -->'.length;
 expect(begin).toBeGreaterThan(index.indexOf('PRODUCTION_LEGAL_BOOTSTRAP_END'));expect(end).toBeLessThan(index.indexOf('src="version.js"'));
 expect(output).toContain('id="legal-consent-overlay"');expect(output).not.toContain('id="main-content"');expect(output).not.toContain('class="header"');expect(output).not.toContain('class="app-footer"');expect(output).not.toContain('id="chat-panel"');
 expect(output.match(/%sveltekit.body%/g)).toHaveLength(1);expect(output.match(/%sveltekit.head%/g)).toHaveLength(1);
 expect(output.indexOf('legal-consent-bootstrap.js')).toBeLessThan(output.indexOf('%sveltekit.body%'));expect(output.indexOf('%sveltekit.body%')).toBeLessThan(output.indexOf('version.js'));
 expect(output).toContain('src="/js/service-worker-update.js"');expect(output).toContain('src="/js/analytics-bootstrap.js"');expect(output).not.toContain('src="js/main.js"');
 expect(()=>staticKitTemplate(index.replace('APP_SVELTE_SHELL_END','BROKEN'))).toThrow('one generated App');expect(()=>staticKitTemplate(index.replace('<!-- APP_SVELTE_SHELL_END -->','<!-- APP_SVELTE_SHELL_END --><!-- APP_SVELTE_SHELL_START --><!-- APP_SVELTE_SHELL_END -->'))).toThrow('one generated App');
 expect(fs.readFileSync(path.join(process.cwd(),'js/kit/routes/app/+page.svelte'),'utf8')).toContain('<AppShell />');
});
