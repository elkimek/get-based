import { INITIAL_CHAT_CAPTURE, type ChatCaptureMode, type ChatCaptureView } from './chat-voice-contract.js';
interface CaptureOwner { root: HTMLElement; render(view: ChatCaptureView): void; }
let owner: CaptureOwner | null = null;
let view = { ...INITIAL_CHAT_CAPTURE };
let toggle: (() => unknown) | null = null;
let cancel: (() => unknown) | null = null;
let send: (() => unknown) | null = null;
let submit: (() => unknown) | null = null;
function current(candidate: CaptureOwner): boolean {
  return owner === candidate && candidate.root.isConnected && candidate.root.ownerDocument.querySelector('[data-chat-voice-view]') === candidate.root;
}
export function configureChatVoiceActions(next: () => unknown): void { toggle = next; }
export function configureChatVoiceCancellation(next: () => unknown): void { cancel = next; }
export function configureChatVoiceSend(next: () => unknown): void { send = next; }
export function configureChatVoiceSubmit(next: () => unknown): void { submit = next; }
export function toggleOwnedChatVoice(root: HTMLElement): void { if (owner?.root === root && current(owner)) void toggle?.(); }
export function cancelOwnedChatVoice(root: HTMLElement): void { if (owner?.root === root && current(owner)) void cancel?.(); }
export function sendOwnedChatVoice(root: HTMLElement): void { if (owner?.root === root && current(owner)) void send?.(); }
export function submitOwnedChatVoice(): void { void submit?.(); }
export function publishChatCapture(
  mode: ChatCaptureMode,
  text = '',
  extras?: { elapsed?: string; levels?: readonly number[]; preview?: string },
): void {
  view = {
    available: view.available,
    mode,
    text,
    ...(extras?.elapsed !== undefined ? { elapsed: extras.elapsed } : {}),
    ...(extras?.levels !== undefined ? { levels: extras.levels } : {}),
    ...(extras?.preview !== undefined ? { preview: extras.preview } : {}),
  };
  if (owner && current(owner)) owner.render(view);
}
export function setChatVoiceAvailable(available: boolean): void {
  if (!available && view.available) cancel?.();
  view = { ...view, available };
  if (owner && current(owner)) owner.render(view);
}
/** Disposing a composer cancels capture while spoken replies may continue. */
export function ownChatCapture(root: HTMLElement, render: CaptureOwner['render']): { destroy(): void; } {
  if (owner) cancel?.();
  const entry = { root, render }; owner = entry;
  render(view);
  return { destroy() { if (owner === entry) { cancel?.(); owner = null; } } };
}
