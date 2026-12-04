// supplement-action-delegates.js - Delegated Supplement editor actions.

export interface SupplementActions {
  openEditor: (idx?: number) => void;
  toggleAccordion: (idx: number) => void;
  toggleAddForm: () => void;
  closeModal: () => void;
  askMito: () => void;
  addIngredient: () => void;
  removeIngredient: (btn: Element) => void;
  addQualityTest: () => void;
  removeQualityTest: (btn: Element) => void;
  applyIngredientDoseToPeriod: (button: Element) => void;
  addPeriod: () => void;
  removePeriod: (btn: Element) => void;
  fetchUrl: () => Promise<void> | void;
  triggerLabelPicker: () => void;
  scanLabel: (input: HTMLInputElement) => Promise<void> | void;
  save: (idx: number) => void;
  delete: (idx: number) => Promise<void> | void;
  pause: (idx: number) => void;
  end: (idx: number) => void;
  restart: (idx: number) => void;
  changeDose: (idx: number) => void;
  applyImport: () => void;
  keepSafetyQuality: () => void;
  discardImport: () => void;
  refreshImpact: (idx: number) => Promise<void> | void;
  updateIngredientTotal: (input: Element) => void;
  updateAllIngredientTotals: () => void;
  updateIngredientUnit: (input: Element) => void;
}

const SUPPLEMENT_DELEGATE_ROOTS = '.supp-timeline-section, #detail-modal, .supp-impact-section';

export function suppActionAttrs(action: string, extra = '') {
  return `data-supp-action="${action}"${extra ? ` ${extra}` : ''}`;
}

function closestSuppElement(target: EventTarget | null, selector: string): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest(selector);
  if (!(el instanceof HTMLElement)) return null;
  return el.closest(SUPPLEMENT_DELEGATE_ROOTS) ? el : null;
}

function getSuppActionIndex(el: HTMLElement): number {
  const idx = Number.parseInt(el.dataset.suppIndex || '', 10);
  return Number.isInteger(idx) ? idx : -1;
}

function hasNestedInteractiveTarget(actionEl: HTMLElement, target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const interactive = target.closest('a, button, input, select, textarea, label');
  return interactive instanceof Element && interactive !== actionEl && actionEl.contains(interactive);
}


function makeClickHandler(actions: SupplementActions): (event: MouseEvent) => void {
  return event => {
    const actionEl = closestSuppElement(event.target, '[data-supp-action]');
    if (!actionEl || hasNestedInteractiveTarget(actionEl, event.target)) return;
    const action = actionEl.dataset.suppAction || '';
    const idx = getSuppActionIndex(actionEl);
    switch (action) {
      case 'open-editor':
        actions.openEditor(idx >= 0 ? idx : undefined);
        break;
      case 'toggle-accordion':
        if (idx >= 0) actions.toggleAccordion(idx);
        break;
      case 'toggle-add-form':
        actions.toggleAddForm();
        break;
      case 'close-modal':
        actions.closeModal();
        break;
      case 'ask-mito':
        actions.askMito();
        break;
      case 'add-ingredient':
        actions.addIngredient();
        break;
      case 'remove-ingredient':
        actions.removeIngredient(actionEl);
        break;
      case 'add-quality-test':
        actions.addQualityTest();
        break;
      case 'remove-quality-test':
        actions.removeQualityTest(actionEl);
        break;
      case 'use-ingredient-dose':
        actions.applyIngredientDoseToPeriod(actionEl);
        break;
      case 'add-period':
        actions.addPeriod();
        break;
      case 'remove-period':
        actions.removePeriod(actionEl);
        break;
      case 'fetch-url':
        void actions.fetchUrl();
        break;
      case 'scan-label':
        actions.triggerLabelPicker();
        break;
      case 'save':
        actions.save(idx);
        break;
      case 'delete':
        if (idx >= 0) void actions.delete(idx);
        break;
      case 'pause':
        if (idx >= 0) actions.pause(idx);
        break;
      case 'end':
        if (idx >= 0) actions.end(idx);
        break;
      case 'restart':
        if (idx >= 0) actions.restart(idx);
        break;
      case 'change-dose':
        if (idx >= 0) actions.changeDose(idx);
        break;
      case 'apply-import':
        actions.applyImport();
        break;
      case 'quality-safety-only':
        actions.keepSafetyQuality();
        break;
      case 'discard-import':
        actions.discardImport();
        break;
      case 'refresh-impact':
        if (idx >= 0) void actions.refreshImpact(idx);
        break;
      default:
        break;
    }
  };
}

function handleSupplementKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const actionEl = closestSuppElement(event.target, '[data-supp-action]');
  if (!actionEl || hasNestedInteractiveTarget(actionEl, event.target)) return;
  if (actionEl.matches('button, a, input, select, textarea')) return;
  event.preventDefault();
  actionEl.click();
}

function makeInputHandler(actions: SupplementActions): (event: Event) => void {
  return event => {
    const input = closestSuppElement(event.target, '.supp-ing-amount, .supp-ing-unit-custom, .supp-ing-times, #supp-times');
    if (!input) return;
    if (input.id === 'supp-times') {
      actions.updateAllIngredientTotals();
    } else {
      actions.updateIngredientTotal(input);
    }
  };
}

function makeChangeHandler(actions: SupplementActions): (event: Event) => void {
  return event => {
    const target = closestSuppElement(event.target, '#supp-label-input, .supp-ing-unit, #supp-schedule-mode, .supp-period-ingredient-choice');
    if (target instanceof HTMLInputElement) void actions.scanLabel(target);
    else if (target instanceof HTMLSelectElement) {
      if (target.id === 'supp-schedule-mode') actions.updateAllIngredientTotals();
      else actions.updateIngredientUnit(target);
    }
  };
}

let supplementDelegatesBound = false;

export function initSupplementActionDelegates(actions: SupplementActions) {
  if (supplementDelegatesBound || typeof document === 'undefined') return;
  supplementDelegatesBound = true;
  document.addEventListener('click', makeClickHandler(actions));
  document.addEventListener('keydown', handleSupplementKeydown);
  document.addEventListener('input', makeInputHandler(actions));
  document.addEventListener('change', makeChangeHandler(actions));
}
