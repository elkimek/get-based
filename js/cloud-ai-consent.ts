import {renderLegalConsentModal} from './legal-consent-presentation.js';
import {consentDOMText,consentDOMAttribute,type ConsentPolicyGroup,type ConsentPolicyLink} from './legal-consent-view.js';
// cloud-ai-consent.js — AI transparency plus route-aware processing approval.

import { getAIProcessingDestination } from './ai-provider-policy.js';
import { getSupplementaryDeploymentPolicy } from './deployment-policy.js';
import { isAppExtensionAICredentialOwned, requestAppExtensionAIProcessingApproval } from './app-extension-runtime.js';

import type { AIProcessingDestination, AIProcessingOptions } from './ai-provider-policy.js';
export interface AIProcessingApprovalOptions extends AIProcessingOptions {kind?: string | undefined}
type ConsentDetails = ReturnType<typeof cloudAIConsentDetails>;
interface ApprovalRecord extends Record<string, unknown> {
  version?: unknown;
  acknowledged?: unknown;
  approvals?: Record<string, {accepted?: unknown; recipient?: unknown; provider?: unknown}>;
  confirmations?: Record<string, {confirmed?: unknown; endpointOrigin?: unknown; recipient?: unknown}>;
}
interface PromptTask {
  key: string;
  show: () => Promise<boolean>;
  isSatisfied: () => boolean;
  promise: Promise<boolean>;
  resolve: (value: boolean) => void;
  reject: (reason?: unknown) => void;
}
interface PromptOptions {
  id: string;
  kicker: string;
  title: string;
  description: string;
  points: string[];
  statement: string;
  cancelLabel: string;
  approveLabel: string;
  links?: (() => readonly ConsentPolicyGroup[]) | null;
  onApprove: () => void;
}

export const AI_TRANSPARENCY_VERSION = '2026-08-31';
export const AI_TRANSPARENCY_KEY = 'labcharts-ai-transparency-acknowledgement';
export const AI_ROUTE_CONFIRMATION_VERSION = '2026-08-31';
export const AI_ROUTE_CONFIRMATION_KEY = 'labcharts-ai-route-confirmations';
export const CLOUD_AI_CONSENT_VERSION = '2026-08-31';
export const CLOUD_AI_CONSENT_KEY = 'labcharts-cloud-ai-consent';

const sessionApprovals = new Set<string>();
const sessionApprovalMeta = new Map<string, { accepted: true; provider: string; recipient: string; endpointOrigin: string; route: string }>();
const sessionRouteConfirmations = new Set<string>();
const sessionRouteMeta = new Map<string, { confirmed: true; provider: string; recipient: string; endpointOrigin: string; route: string }>();
let sessionTransparencyAcknowledged = false;
const pendingPrompts = new Map<string, Promise<boolean>>();
const promptQueue: PromptTask[] = [];
let promptRunning = false;

export class AITransparencyDeclinedError extends Error {
  constructor() {
    super('AI transparency was not acknowledged. No AI request was sent.');
    this.name = 'AITransparencyDeclinedError';
  }
}

export class AIRouteConfirmationDeclinedError extends Error {
  constructor() {
    super('The local-network AI destination was not confirmed. No request was sent.');
    this.name = 'AIRouteConfirmationDeclinedError';
  }
}

export class CloudAIConsentDeclinedError extends Error {
  constructor() {
    super('Remote AI sensitive-data approval was not granted. No request was sent.');
    this.name = 'CloudAIConsentDeclinedError';
  }
}

function readRecord(key: string): ApprovalRecord | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || 'null') as ApprovalRecord | null;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function dispatchChange(name: string) {
  globalThis.dispatchEvent?.(new Event(name));
}

export function getAITransparencyRecord() {
  return readRecord(AI_TRANSPARENCY_KEY);
}

export function hasAcknowledgedAITransparency() {
  if (sessionTransparencyAcknowledged) return true;
  const record = getAITransparencyRecord();
  return record?.version === AI_TRANSPARENCY_VERSION && record?.acknowledged === true;
}

function storeAITransparencyAcknowledgement() {
  sessionTransparencyAcknowledged = true;
  try {
    localStorage.setItem(AI_TRANSPARENCY_KEY, JSON.stringify({
      version: AI_TRANSPARENCY_VERSION,
      acknowledged: true,
      acknowledgedAt: new Date().toISOString(),
      disclosure: 'AI-generated output and automatic AI insights',
    }));
  } catch {
    // The acknowledgement remains valid for this tab when storage is blocked.
  }
  dispatchChange('ai-transparency-changed');
}

export function withdrawAITransparencyAcknowledgement() {
  sessionTransparencyAcknowledged = false;
  try { localStorage.removeItem(AI_TRANSPARENCY_KEY); } catch {}
  dispatchChange('ai-transparency-changed');
}

export function cloudAIConsentDetails(provider: string, options: AIProcessingOptions = {}) {
  const details = getAIProcessingDestination(provider, options);
  return {
    ...details,
    required: details.boundary === 'remote',
  };
}

export function getCloudAIConsentRecord() {
  const stored = readRecord(CLOUD_AI_CONSENT_KEY);
  if (sessionApprovalMeta.size === 0) return stored;
  const baseApprovals = stored?.version === CLOUD_AI_CONSENT_VERSION
    && stored?.approvals && typeof stored.approvals === 'object'
    ? stored.approvals
    : {};
  const merged: Record<string, { accepted?: unknown; recipient?: unknown; provider?: unknown }> = { ...baseApprovals };
  for (const [scope, entry] of sessionApprovalMeta) {
    if (merged[scope]?.accepted !== true) merged[scope] = entry;
  }
  return {
    ...(stored?.version === CLOUD_AI_CONSENT_VERSION ? stored : {}),
    version: CLOUD_AI_CONSENT_VERSION,
    approvals: merged,
  };
}

export function hasCloudAIConsent(provider: string, options: AIProcessingOptions = {}) {
  const details = cloudAIConsentDetails(provider, options);
  if (!details.required) return true;
  if (sessionApprovals.has(details.scope)) return true;
  const record = getCloudAIConsentRecord();
  return record?.version === CLOUD_AI_CONSENT_VERSION
    && record?.approvals?.[details.scope]?.accepted === true;
}

function storeRemoteApproval(details: ConsentDetails) {
  sessionApprovals.add(details.scope);
  sessionApprovalMeta.set(details.scope, {
    accepted: true,
    provider: details.provider,
    recipient: details.label,
    endpointOrigin: details.origin,
    route: details.route,
  });
  const previous = readRecord(CLOUD_AI_CONSENT_KEY);
  const approvals = previous?.version === CLOUD_AI_CONSENT_VERSION
    && previous?.approvals && typeof previous.approvals === 'object'
    ? previous.approvals
    : {};
  const acceptedAt = new Date().toISOString();
  try {
    localStorage.setItem(CLOUD_AI_CONSENT_KEY, JSON.stringify({
      version: CLOUD_AI_CONSENT_VERSION,
      approvals: {
        ...approvals,
        [details.scope]: {
          accepted: true,
          provider: details.provider,
          recipient: details.label,
          endpointOrigin: details.origin,
          route: details.route,
          purpose: 'AI and voice processing, including automatic insights after relevant profile or data changes',
          acceptedAt,
        },
      },
    }));
  } catch {
    // The express choice remains valid for this tab when storage is blocked.
  }
  dispatchChange('cloud-ai-consent-changed');
}

export function withdrawCloudAIConsent() {
  sessionApprovals.clear();
  sessionApprovalMeta.clear();
  try { localStorage.removeItem(CLOUD_AI_CONSENT_KEY); } catch {}
  dispatchChange('cloud-ai-consent-changed');
}

export function getAIRouteConfirmationRecord() {
  const stored = readRecord(AI_ROUTE_CONFIRMATION_KEY);
  if (sessionRouteMeta.size === 0) return stored;
  const baseConfirmations = stored?.version === AI_ROUTE_CONFIRMATION_VERSION
    && stored?.confirmations && typeof stored.confirmations === 'object'
    ? stored.confirmations
    : {};
  const merged: Record<string, { confirmed?: unknown; endpointOrigin?: unknown; recipient?: unknown }> = { ...baseConfirmations };
  for (const [scope, entry] of sessionRouteMeta) {
    if (merged[scope]?.confirmed !== true) merged[scope] = entry;
  }
  return {
    ...(stored?.version === AI_ROUTE_CONFIRMATION_VERSION ? stored : {}),
    version: AI_ROUTE_CONFIRMATION_VERSION,
    confirmations: merged,
  };
}

export function hasAIRouteConfirmation(provider: string, options: AIProcessingOptions = {}) {
  const details = cloudAIConsentDetails(provider, options);
  if (details.boundary !== 'private-network') return true;
  if (sessionRouteConfirmations.has(details.scope)) return true;
  const record = getAIRouteConfirmationRecord();
  return record?.version === AI_ROUTE_CONFIRMATION_VERSION
    && record?.confirmations?.[details.scope]?.confirmed === true;
}

function storeRouteConfirmation(details: ConsentDetails) {
  sessionRouteConfirmations.add(details.scope);
  sessionRouteMeta.set(details.scope, {
    confirmed: true,
    provider: details.provider,
    recipient: details.label,
    endpointOrigin: details.origin,
    route: details.route,
  });
  const previous = readRecord(AI_ROUTE_CONFIRMATION_KEY);
  const confirmations = previous?.version === AI_ROUTE_CONFIRMATION_VERSION
    && previous?.confirmations && typeof previous.confirmations === 'object'
    ? previous.confirmations
    : {};
  try {
    localStorage.setItem(AI_ROUTE_CONFIRMATION_KEY, JSON.stringify({
      version: AI_ROUTE_CONFIRMATION_VERSION,
      confirmations: {
        ...confirmations,
        [details.scope]: {
          confirmed: true,
          provider: details.provider,
          recipient: details.label,
          endpointOrigin: details.origin,
          route: details.route,
          confirmedAt: new Date().toISOString(),
        },
      },
    }));
  } catch {
    // The express choice remains valid for this tab when storage is blocked.
  }
  dispatchChange('ai-route-confirmation-changed');
}

export function withdrawAIRouteConfirmations() {
  sessionRouteConfirmations.clear();
  sessionRouteMeta.clear();
  try { localStorage.removeItem(AI_ROUTE_CONFIRMATION_KEY); } catch {}
  dispatchChange('ai-route-confirmation-changed');
}

function purposeCopy(kind: string) {
  if (kind === 'connection-selection') return 'selecting this AI destination for future requests';
  if (kind === 'report') return 'generating an AI overview from the report facts and questions you selected';
  if (kind === 'activation') return 'activating this AI connection';
  if (kind === 'meal-photo') return 'analyzing the selected meal photos and any details you entered';
  if (kind === 'voice-input') return 'transcribing the audio you choose to record';
  if (kind === 'voice-output') return 'generating speech from the text selected for playback';
  if (kind === 'automatic-insight') return 'generating an automatic AI insight after relevant profile or data changes';
  return 'generating AI responses and insights';
}

/** Snapshot native link-setter reads in their original order. */
function projectPolicyLinks(details:ConsentDetails):readonly ConsentPolicyGroup[]{
 const groups:ConsentPolicyGroup[]=[];
 const links=(privacy:()=>string,terms:()=>string):ConsentPolicyLink[]=>{
  const rows:ConsentPolicyLink[]=[];
  for(const [label,read] of [['Privacy',privacy],['Terms',terms]] as const){const url=read();if(url)rows.push({url:consentDOMAttribute(url,document),label});}
  return rows;
 };
 if(details.privacyUrl||details.termsUrl){
  const label=`${details.label}: `;
  const rows=links(()=>details.privacyUrl,()=>details.termsUrl);
  groups.push({leadingBreak:false,label,links:rows});
 }
 const supplementary=getSupplementaryDeploymentPolicy();
 const duplicatesRecipient=supplementary&&supplementary.privacyUrl===details.privacyUrl&&supplementary.termsUrl===details.termsUrl;
 if(!supplementary||duplicatesRecipient)return groups;
 const label=details.provider==='routstr'
  ?`${supplementary.name||'Deployment operator'} app policies (these do not govern the selected Routstr node): `
  :`Supplementary ${supplementary.name||'deployment operator'} policies: `;
 groups.push({leadingBreak:groups.length>0,label,links:links(()=>supplementary.privacyUrl,()=>supplementary.termsUrl)});
 return groups;
}

function recipientPracticesPoint(details: AIProcessingDestination) {
  if (details.scope.startsWith('cli-agent:')) return 'The CLI controls its model-provider routing. Review its configured recipient and that recipient’s privacy, retention and security policies before approving. This app cannot verify those external settings; changes require a new review.';
  if (details.provider === 'routstr') {
    return 'Routstr is a decentralized protocol, not the recipient. The selected independent node receives the request and may pass it to an upstream model provider; the node may publish no privacy policy or terms.';
  }
  return 'The recipient and any model provider it routes to may process requests under their own privacy, retention, and security practices. Changing the recipient requires a new approval.';
}

function showPrompt({
  id,
  kicker,
  title,
  description,
  points,
  statement,
  cancelLabel,
  approveLabel,
  links = null,
  onApprove,
}: PromptOptions) {
  if (typeof document === 'undefined' || typeof HTMLElement === 'undefined' || !document.body) return Promise.resolve(false);
  document.getElementById(id)?.remove();
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const overlay = document.createElement('div');
  overlay.id = id;
  overlay.className = 'modal-overlay legal-consent-overlay show';
  const titleId=`${id}-title`,descId=`${id}-desc`;
  const kickerText=consentDOMText(kicker,document),titleText=consentDOMText(title,document),descriptionText=consentDOMText(description,document);
  const pointTexts:string[]=[];for(const point of points)pointTexts.push(consentDOMText(point,document));
  const statementText=consentDOMText(statement,document);
  const policyGroups=links?links():[];
  const checkboxId=id==='cloud-ai-consent-overlay'?'cloud-ai-consent-checkbox':`${id}-checkbox`;
  const cancelText=consentDOMText(cancelLabel,document),approveText=consentDOMText(approveLabel,document);
  overlay.innerHTML=renderLegalConsentModal({kind:'cloud',kicker:kickerText,title:titleText,description:descriptionText,
    titleId,descriptionId:descId,checkboxId,points:pointTexts,statement:statementText,policyGroups,
    cancelLabel:cancelText,approveLabel:approveText,remote:id==='cloud-ai-consent-overlay'});
  const checkbox=overlay.querySelector<HTMLInputElement>('input[type="checkbox"]');
  const approve=overlay.querySelector<HTMLButtonElement>('[data-ai-processing-action="approve"]');

  document.body.appendChild(overlay);
  document.body.classList.add('cloud-ai-consent-visible');
  return new Promise<boolean>(resolve => {
    let settled = false;
    let focusTimer: ReturnType<typeof setTimeout> | null = null;
    const onKeydown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const visible = document.querySelectorAll('.modal-overlay.show,.confirm-overlay.show,[data-modal-focus-trap]');
      if (visible.length > 0 && visible[visible.length - 1] !== overlay) return;
      event.preventDefault();
      finish(false);
    };
    const observer = typeof MutationObserver === 'function'
      ? new MutationObserver(() => { if (!overlay.isConnected) finish(false); })
      : null;
    const finish = (granted: boolean) => {
      if (settled) return;
      settled = true;
      if (focusTimer !== null) { clearTimeout(focusTimer); focusTimer = null; }
      observer?.disconnect();
      document.removeEventListener('keydown', onKeydown);
      overlay.remove();
      document.body.classList.remove('cloud-ai-consent-visible');
      if (previousFocus?.isConnected) previousFocus.focus();
      resolve(granted);
    };
    checkbox?.addEventListener('change', () => {
      if (approve) approve.disabled = !checkbox.checked;
    });
    overlay.addEventListener('click', event => {
      if (settled) return;
      const target = event.target instanceof Element
        ? event.target.closest('[data-ai-processing-action]')
        : null;
      if (!target || !overlay.contains(target)) return;
      const action = target.getAttribute('data-ai-processing-action');
      if (action === 'cancel') finish(false);
      if (action === 'approve' && checkbox?.checked) {
        onApprove();
        finish(true);
      }
    });
    document.addEventListener('keydown', onKeydown);
    observer?.observe(document.body, { childList: true });
    focusTimer = setTimeout(() => {
      focusTimer = null;
      if (!settled && overlay.isConnected) checkbox?.focus();
    }, 30);
  });
}

function drainPromptQueue() {
  if (promptRunning) return;
  const task = promptQueue.shift();
  if (!task) return;
  if (task.isSatisfied()) {
    pendingPrompts.delete(task.key);
    task.resolve(true);
    drainPromptQueue();
    return;
  }
  promptRunning = true;
  let decision: Promise<boolean>;
  try {
    decision = task.show();
  } catch (error) {
    pendingPrompts.delete(task.key);
    promptRunning = false;
    task.reject(error);
    drainPromptQueue();
    return;
  }
  Promise.resolve(decision).then(
    granted => {
      if (pendingPrompts.get(task.key) === task.promise) pendingPrompts.delete(task.key);
      promptRunning = false;
      task.resolve(granted);
      drainPromptQueue();
    },
    error => {
      if (pendingPrompts.get(task.key) === task.promise) pendingPrompts.delete(task.key);
      promptRunning = false;
      task.reject(error);
      drainPromptQueue();
    },
  );
}

function runPrompt(key: string, show: () => Promise<boolean>, isSatisfied: () => boolean) {
  if (isSatisfied()) return Promise.resolve(true);
  const pending = pendingPrompts.get(key);
  if (pending) return pending;
  let resolve: (value: boolean) => void = () => {};
  let reject: (reason?: unknown) => void = () => {};
  const promise = new Promise<boolean>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  pendingPrompts.set(key, promise);
  promptQueue.push({ key, show, isSatisfied, promise, resolve, reject });
  drainPromptQueue();
  return promise;
}

function showAITransparencyPrompt() {
  return showPrompt({
    id: 'ai-transparency-overlay',
    kicker: 'AI transparency',
    title: 'Turn on AI-generated features?',
    description: 'getbased uses generative AI for optional responses, summaries, and insights. This notice is separate from any approval to send sensitive data to a remote recipient.',
    points: [
      'AI output is generated or altered by AI and may be incomplete, inaccurate, or unsuitable for health decisions.',
      'AI output is educational, not medical advice or a diagnosis; important conclusions need independent review.',
      'After AI is activated, automatic insights may make later requests following relevant profile or data changes. The applicable destination approval is checked before every request.',
    ],
    statement: 'I understand which getbased content is AI-generated and that automatic AI insights may run after relevant data changes.',
    cancelLabel: 'Not now',
    approveLabel: 'Acknowledge & continue',
    onApprove: storeAITransparencyAcknowledgement,
  });
}

export function requestAITransparencyAcknowledgement() {
  return runPrompt('transparency', showAITransparencyPrompt, hasAcknowledgedAITransparency);
}

function requestCombinedDestinationActivation(details: ConsentDetails, kind: string) {
  const privateNetwork = details.boundary === 'private-network';
  const id = privateNetwork ? 'ai-route-confirmation-overlay' : 'cloud-ai-consent-overlay';
  const destination = details.origin || details.label;
  return showPrompt({
    id,
    kicker: 'AI connection',
    title: `Activate ${details.label}?`,
    description: kind === 'activation'
      ? 'The connection check succeeded. Before getbased sends profile or request content, review how AI features work and where that content will go.'
      : 'Before getbased sends profile or request content, review how AI features work and where that content will go.',
    points: [
      'AI-generated output may be incomplete or inaccurate, is educational rather than medical advice, and should be independently reviewed for important health decisions.',
      'After activation, relevant profile or data changes may trigger later automatic AI insight requests through this destination.',
      privateNetwork
        ? `Relevant content will leave this browser device and go directly to ${destination} on your local network.`
        : `Requests may include health, genetic, biometric, wearable, voice, image, or other sensitive information sent ${details.route}.`,
      privateNetwork
        ? 'Only continue if this is an endpoint you or your organization controls and trusts. Changing its origin requires a new confirmation.'
        : recipientPracticesPoint(details),
    ],
    statement: privateNetwork
      ? `I understand the AI disclosure and confirm ${destination} as a trusted local-network destination for relevant content, including later automatic insights.`
      : `I understand the AI disclosure and approve sending relevant sensitive data to ${details.label}, including for later automatic insights.`,
    cancelLabel: 'Not now',
    approveLabel: 'Allow & activate',
    links: privateNetwork ? null : () => projectPolicyLinks(details),
    onApprove: () => {
      storeAITransparencyAcknowledgement();
      if (privateNetwork) storeRouteConfirmation(details);
      else storeRemoteApproval(details);
    },
  });
}

function requestRouteConfirmation(details: ConsentDetails, kind: string) {
  const activating = kind === 'activation';
  return showPrompt({
    id: 'ai-route-confirmation-overlay',
    kicker: activating ? 'AI connection' : 'Private-network AI destination',
    title: activating ? `Activate ${details.label}?` : 'Confirm this local-network endpoint',
    description: activating
      ? `The connection check succeeded. Before getbased sends profile or request content, confirm ${details.origin || details.label} as a trusted local-network destination.`
      : `For ${purposeCopy(kind)}, getbased will send data ${details.route}. Recipient: ${details.label}. The data leaves this browser device even though the destination is on a private network.`,
    points: [
      `Destination: ${details.origin || details.label}.`,
      'Only continue if this is an endpoint you or your organization controls and trusts.',
      'Changing the endpoint origin requires a new confirmation.',
    ],
    statement: `I recognize ${details.origin || details.label} as a trusted private-network AI destination and approve sending relevant data there.`,
    cancelLabel: activating ? 'Not now' : 'Keep data on this device',
    approveLabel: activating ? 'Allow & activate' : 'Confirm destination',
    onApprove: () => storeRouteConfirmation(details),
  });
}

function requestRemoteSensitiveDataApproval(details: ConsentDetails, kind: string) {
  const activating = kind === 'activation';
  const selecting = kind === 'connection-selection';
  return showPrompt({
    id: 'cloud-ai-consent-overlay',
    kicker: activating ? 'AI connection' : 'Remote AI privacy',
    title: selecting ? `Select ${details.label}?` : activating ? `Activate ${details.label}?` : 'Approve sensitive-data processing',
    description: selecting ? 'Selecting a connection sends no conversation content. Before saving it for future requests, review the destination and its processing approval.' : activating
      ? `The connection check succeeded. Before getbased sends profile or request content, approve ${details.label} as this AI destination.`
      : `For ${purposeCopy(kind)}, getbased is ready to send data ${details.route}. Recipient: ${details.label}. Nothing is sent until you approve.`,
    points: [
      'Requests can include health, genetic, biometric, wearable, voice, image, or other sensitive information from the active profile and current operation.',
      recipientPracticesPoint(details),
      'This approval covers later requests to the same recipient, including automatic AI insights after relevant profile or data changes. You can withdraw it in Settings → Privacy.',
    ],
    statement: `I approve sending relevant sensitive data to ${details.label} for AI and voice processing, including later automatic insights.`,
    cancelLabel: activating ? 'Not now' : 'Keep data on this device',
    approveLabel: selecting ? 'Approve & select' : activating ? 'Allow & activate' : 'Approve & send',
    links: () => projectPolicyLinks(details),
    onApprove: () => storeRemoteApproval(details),
  });
}

function processingApprovalSatisfied(provider: string, options: AIProcessingOptions) {
  const details = cloudAIConsentDetails(provider, options);
  if (details.boundary === 'same-device') return true;
  if (!hasAcknowledgedAITransparency()) return false;
  if (details.boundary === 'private-network') {
    return hasAIRouteConfirmation(provider, { ...options, endpoint: details.endpoint });
  }
  return hasCloudAIConsent(provider, {
    endpoint: details.endpoint,
    modelId: options.modelId,
    agentId: options.agentId,
    targetId: options.targetId,
  });
}

/**
 * Provider-neutral first-use gate. Same-device local inference never leaves
 * the user's machine and proceeds without a blocking transparency modal;
 * private-network and remote destinations require explicit approval.
 */
export function requestAIProcessingApproval(provider: string, { kind = 'text', endpoint = '', modelId = '', agentId, targetId }: AIProcessingApprovalOptions = {}) {
  if (isAppExtensionAICredentialOwned(provider)) {
    return (async () => {
      if (!hasAcknowledgedAITransparency()) {
        if (kind === 'automatic-insight' || !await requestAITransparencyAcknowledgement()) return false;
      }
      return requestAppExtensionAIProcessingApproval({ provider, kind, endpoint, modelId,
        interactive: kind !== 'automatic-insight' });
    })();
  }
  const initialOptions: AIProcessingOptions = { endpoint, modelId, agentId, targetId };
  const initialDetails = cloudAIConsentDetails(provider, initialOptions);
  if (initialDetails.boundary === 'same-device') return Promise.resolve(true);
  // Pin the resolved endpoint so a queued request approves the exact destination
  // it started with even if live settings change while another prompt is open.
  const options: AIProcessingOptions = {
    endpoint: endpoint || initialDetails.endpoint,
    modelId,
    agentId,
    targetId,
  };
  const promptKey = `processing:${initialDetails.scope}`;
  return runPrompt(promptKey, async () => {
    const details = cloudAIConsentDetails(provider, options);
    if (details.boundary === 'same-device') return true;
    const needsTransparency = !hasAcknowledgedAITransparency();
    const needsDestination = details.boundary === 'private-network'
      ? !hasAIRouteConfirmation(provider, { ...options, endpoint: details.endpoint })
      : !hasCloudAIConsent(provider, { endpoint: details.endpoint, modelId, agentId, targetId });
    if (needsTransparency && needsDestination) return requestCombinedDestinationActivation(details, kind);
    if (needsTransparency && !await showAITransparencyPrompt()) return false;
    if (details.boundary === 'private-network') {
      if (!needsDestination) return true;
      return requestRouteConfirmation(details, kind);
    }
    if (!needsDestination) return true;
    return requestRemoteSensitiveDataApproval(details, kind);
  }, () => processingApprovalSatisfied(provider, options));
}

export function requestAIProviderActivation(provider: string, options: AIProcessingOptions = {}) {
  return requestAIProcessingApproval(provider, { ...options, kind: 'activation' });
}

export async function requireAIProcessingApproval(provider: string, options: AIProcessingApprovalOptions = {}) {
  if (isAppExtensionAICredentialOwned(provider)) {
    if (await requestAIProcessingApproval(provider, options)) return true;
    if (!hasAcknowledgedAITransparency()) throw new AITransparencyDeclinedError();
    throw new CloudAIConsentDeclinedError();
  }
  const details = cloudAIConsentDetails(provider, options);
  if (details.boundary === 'same-device') return true;
  const destinationApproved = (details.boundary === 'private-network' && hasAIRouteConfirmation(provider, options))
    || (details.boundary === 'remote' && hasCloudAIConsent(provider, options));
  if (options.kind === 'automatic-insight' && (!hasAcknowledgedAITransparency() || !destinationApproved)) {
    if (!hasAcknowledgedAITransparency()) throw new AITransparencyDeclinedError();
    if (details.boundary === 'private-network') throw new AIRouteConfirmationDeclinedError();
    throw new CloudAIConsentDeclinedError();
  }
  if (await requestAIProcessingApproval(provider, options)) return true;
  if (!hasAcknowledgedAITransparency()) throw new AITransparencyDeclinedError();
  if (details.boundary === 'private-network') throw new AIRouteConfirmationDeclinedError();
  throw new CloudAIConsentDeclinedError();
}

// Backward-compatible names retained for callers and extension integrations.
// They now run the complete transparency + destination-specific gate.
export function requestCloudAIConsent(provider: string, options?: AIProcessingApprovalOptions) {
  return requestAIProcessingApproval(provider, options);
}

export function requireCloudAIConsent(provider: string, options?: AIProcessingApprovalOptions) {
  return requireAIProcessingApproval(provider, options);
}
