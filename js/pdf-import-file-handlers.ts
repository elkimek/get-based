// pdf-import-file-handlers.js — single-file PDF and image import workflows

import { getErrorName } from './caught-error.js';
import { state } from './state.js';
import { calculateCost, trackUsage } from './schema.js';
import { showNotification, showConfirmDialog, isDebugMode, isPIIReviewEnabled, hashString } from './utils.js';
import { getAIProvider, getActiveModelId } from './api.js';
import { obfuscatePDFText, sanitizeWithOllama, sanitizeWithOllamaStreaming, checkOllamaPII, reviewPIIBeforeSend } from './pii.js';
import { closeModalOverlay, openModalOverlay } from './modal-lifecycle.js';
import { renderPdfImageMode } from './pdf-preflight-rendering.js';
import {
  assessTextQuality,
  extractPDFImages,
  extractPDFText,
  reencodeImageFileWithoutMetadata,
} from './pdf-import-file-utils.js';
import { runPreflightChecks } from './pdf-import-preflight.js';
import {
  hideImportProgress,
  showImportProgress,
  updateImportProgressPct,
} from './pdf-import-progress.js';
import { isCsvTextFile, isTextImportFile, isXlsxFile } from './pdf-import-spreadsheet.js';
import { getUsageTokens, formatImportError } from './pdf-import-ai-utils.js';
import { showImportPreview } from './pdf-import-review.js';
import {
  benchmarkResultPatch,
  captureImportBenchmarkReviewBaseline,
  finishImportBenchmark,
  startImportBenchmark,
  updateImportBenchmark,
} from './import-benchmarks.js';
import { logPrivacyDiagnostic } from './privacy-safe-diagnostics.js';
import { hasAssistantFeatureProvider } from './ai-feature-routing.js';

import type { PendingImport } from './pdf-import-review-runtime.js';
import type { ImportedPDFImage } from './pdf-import-file-utils.js';

export interface FileImportImage extends Omit<ImportedPDFImage, 'mediaType'> { mediaType: string }
type NormalizedImportMarker = ReturnType<typeof import('./pdf-import-marker-normalization.js').normalizeParsedImportMarkers>['markers'][number];
type ForwardedImportMetadata = 'rawName' | 'unit' | 'refMin' | 'refMax' | 'group' | 'suggestedName' | 'suggestedCategoryLabel' | 'suggestedGroup';
export type FileImportMarker = Omit<NormalizedImportMarker, ForwardedImportMetadata> & { [Field in ForwardedImportMetadata]?: unknown };
export interface FileImportResult extends Pick<PendingImport,
  'fileName' | 'sampleTime' | 'fasting' | 'diagnostics' | 'imageMode' | 'importHash' | 'benchmarkId' |
  'privacyMethod' | 'privacyOriginal' | 'privacyObfuscated' | 'privacyReplacements' | 'costInfo' | 'timings' | '_importProfileId'> {
  date?: unknown;
  testType?: unknown;
  markers: FileImportMarker[];
  provider?: string | null;
  modelId?: string | null;
  usage?: Parameters<typeof getUsageTokens>[0];
  [key: string]: unknown;
}
export interface PdfImportFileHandlerDependencies {
  parseLabPDFWithAI?: (text: string, fileName: string, onProgress?: typeof updateImportProgressPct) => Promise<FileImportResult>;
  parseLabPDFWithAIImages?: (images: FileImportImage[], fileName: string, onProgress?: typeof updateImportProgressPct) => Promise<FileImportResult>;
  showAINeededDialog?: (action?: string) => void;
}
type ImageModeChoice = 'cancel' | 'text' | 'image';
type BenchmarkPatch = NonNullable<Parameters<typeof updateImportBenchmark>[1]>;

const fileHandlerDeps: { [Key in keyof PdfImportFileHandlerDependencies]-?: NonNullable<PdfImportFileHandlerDependencies[Key]> | null } = {
  parseLabPDFWithAI: null,
  parseLabPDFWithAIImages: null,
  showAINeededDialog: null,
};

export function configurePdfImportFileHandlers(deps: PdfImportFileHandlerDependencies = {}) {
  if (typeof deps.parseLabPDFWithAI === 'function') fileHandlerDeps.parseLabPDFWithAI = deps.parseLabPDFWithAI;
  if (typeof deps.parseLabPDFWithAIImages === 'function') fileHandlerDeps.parseLabPDFWithAIImages = deps.parseLabPDFWithAIImages;
  if (typeof deps.showAINeededDialog === 'function') fileHandlerDeps.showAINeededDialog = deps.showAINeededDialog;
}

async function _showImageModeDialog() {
  return new Promise<ImageModeChoice>(resolve => {
    let overlay = document.getElementById('confirm-dialog-overlay');
    // A pending confirmation owns this shared host until its choice settles.
    if (overlay?.classList.contains('show')) { resolve('cancel'); return; }
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'confirm-dialog-overlay';
      overlay.className = 'confirm-overlay';
      document.body.appendChild(overlay);
    }
    let dialog = overlay.querySelector<HTMLElement>('#confirm-dialog');
    if (!dialog) {
      dialog = document.createElement('div');
      dialog.id = 'confirm-dialog';
      dialog.className = 'confirm-dialog';
      dialog.setAttribute('role', 'alertdialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.setAttribute('aria-label', 'Scanned PDF');
      overlay.replaceChildren(dialog);
    }
    const previousEscapeOwner = overlay.dataset.escapeOwner;
    overlay.dataset.escapeOwner = 'pdf-image-mode';
    dialog.innerHTML = renderPdfImageMode();
    let settled = false;
    const closeWithChoice = (choice: ImageModeChoice) => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKey);
      closeModalOverlay(overlay);
      if (overlay.dataset.escapeOwner === 'pdf-image-mode') {
        if (previousEscapeOwner === undefined) delete overlay.dataset.escapeOwner;
        else overlay.dataset.escapeOwner = previousEscapeOwner;
      }
      resolve(choice);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeWithChoice('cancel');
      }
    };
    document.addEventListener('keydown', onKey);
    dialog.querySelectorAll('button').forEach(btn => {
      btn.addEventListener('click', () => {
        const action = btn.textContent?.trim();
        if (action === 'Cancel') closeWithChoice('cancel');
        else if (action === 'Try text anyway') closeWithChoice('text');
        else closeWithChoice('image');
      }, { once: true });
    });
    openModalOverlay(overlay, { initialFocus: 'button', focusDelay: 50 });
  });
}

export async function handlePDFFileWorkflow(file: File, forceImageMode = false, preExtractedText: string | null = null) {
  const { parseLabPDFWithAI, parseLabPDFWithAIImages, showAINeededDialog } = fileHandlerDeps;
  if (!parseLabPDFWithAI || !parseLabPDFWithAIImages || !showAINeededDialog) {
    throw new Error('PDF import file handler dependencies are not configured');
  }
  const _startProfileId = state.currentProfile;
  const benchmarkStarted = performance.now();
  const benchmarkId = startImportBenchmark({ fileName: file.name, fileSize: file.size, importMode: forceImageMode ? 'image' : 'text' });
  let benchmarkFinished = false;
  let benchmarkStage = 'extract';
  const setBenchmarkStage = (stage: string, patch: BenchmarkPatch = {}) => {
    benchmarkStage = stage;
    updateImportBenchmark(benchmarkId, { stage, ...patch }, { persist: false });
  };
  const finishBenchmark = (status: Parameters<typeof finishImportBenchmark>[1], patch: BenchmarkPatch = {}) => {
    if (benchmarkFinished) return;
    benchmarkFinished = true;
    finishImportBenchmark(benchmarkId, status, { stage: benchmarkStage, ...patch });
  };
  const hasPreExtractedText = preExtractedText !== null;
  const isCsvImport = isCsvTextFile(file);
  const isXlsxImport = isXlsxFile(file);
  const isTextFileImport = isTextImportFile(file);
  const textImportKind = isXlsxImport ? 'Excel workbook' : isCsvImport ? 'CSV' : isTextFileImport ? 'text file' : 'PDF';
  const textAction = isXlsxImport ? 'xlsx' : isCsvImport ? 'csv' : isTextFileImport ? 'text' : 'import';
  const isProfileChanged = () => state.currentProfile !== _startProfileId;
  const abortOnProfileSwitch = () => {
    finishBenchmark('cancelled', { reason: 'profile-switched', totalMs: Math.round(performance.now() - benchmarkStarted) });
    hideImportProgress('cancel');
    showNotification('Profile changed during import — import cancelled for safety.', 'info');
  };
  try {
    await showImportProgress(0, file.name);
    if (isProfileChanged()) { abortOnProfileSwitch(); return; }
    const pdfText = hasPreExtractedText ? preExtractedText : await extractPDFText(file);
    if (isProfileChanged()) { abortOnProfileSwitch(); return; }
    const textQuality = hasPreExtractedText ? 'good' : assessTextQuality(pdfText);
    setBenchmarkStage('mode-selection', {
      inputChars: pdfText.length,
      pageCount: (pdfText.match(/^=== Page \d+ ===$/gm) || []).length,
      textQuality,
    });

    let useImageMode = forceImageMode;
    if (!forceImageMode && (textQuality === 'empty' || textQuality === 'poor')) {
      const choice = await _showImageModeDialog();
      if (isProfileChanged()) { abortOnProfileSwitch(); return; }
      if (choice === 'cancel') { hideImportProgress(); return; }
      useImageMode = choice === 'image';
      updateImportBenchmark(benchmarkId, { importMode: useImageMode ? 'image' : 'text' }, { persist: false });
      logPrivacyDiagnostic('import-mode-selected', { mode: choice, quality: textQuality });
    }

    if (useImageMode) {
      if (!hasAssistantFeatureProvider()) {
        hideImportProgress('error');
        showAINeededDialog('image');
        return;
      }
      if (forceImageMode) {
        const confirmed = await showConfirmDialog(
          'Image mode sends rendered PDF pages directly to the configured AI server or provider. Personal details visible on the page cannot be scrubbed before upload. Continue?'
        );
        if (isProfileChanged()) { abortOnProfileSwitch(); return; }
        if (!confirmed) { hideImportProgress('cancel'); return; }
      }
      await showImportProgress(3, file.name);
      if (isProfileChanged()) { abortOnProfileSwitch(); return; }
      const images = await extractPDFImages(file, 8, {
        onPagesTruncated: (rendered, total) => {
          showNotification(`PDF has ${total} pages — only the first ${rendered} pages were rendered in image mode.`, 'info', 8000);
        },
      });
      if (isProfileChanged()) { abortOnProfileSwitch(); return; }
      if (images.length === 0) { hideImportProgress('error'); showNotification("Could not render PDF pages", "error"); return; }
      const imageHashPayload = images.map(image => image.base64).join('|');
      const duplicateCheck = await runPreflightChecks(imageHashPayload, file.name, { phase: 'duplicate-only' });
      if (isProfileChanged()) { abortOnProfileSwitch(); return; }
      if (!duplicateCheck) { hideImportProgress('cancel'); return; }
      await showImportProgress(3, file.name);
      const analysisStart = performance.now();
      setBenchmarkStage('analysis', { importMode: 'image', pageCount: images.length });
      const result = await parseLabPDFWithAIImages(images, file.name, updateImportProgressPct);
      if (isProfileChanged()) { abortOnProfileSwitch(); return; }
      const analysisMs = Math.round(performance.now() - analysisStart);
      const analysisTime = Math.round(analysisMs / 1000);
      logPrivacyDiagnostic('image-analysis-complete', { analysisMs });
      result.privacyMethod = 'none (image mode)';
      result.timings = { pii: 0, analysis: analysisTime, piiMs: 0, analysisMs };
      const prov = result.provider || getAIProvider();
      const mid = result.modelId || getActiveModelId();
      const tokens = getUsageTokens(result.usage);
      result.costInfo = {
        provider: prov, modelId: mid,
        inputTokens: tokens.inputTokens,
        outputTokens: tokens.outputTokens,
        cost: calculateCost(prov, mid, tokens.inputTokens, tokens.outputTokens)
      };
      if (prov !== 'codex-agent') trackUsage(prov, mid, tokens.inputTokens, tokens.outputTokens);
      result.importHash = hashString(imageHashPayload);
      result.benchmarkId = benchmarkId;
      captureImportBenchmarkReviewBaseline(result);
      result._importProfileId = _startProfileId;
      if (!result.date) showNotification("Could not find collection date in PDF", "error");
      if (result.markers.length === 0) { finishBenchmark('no-markers', benchmarkResultPatch(result, performance.now() - benchmarkStarted)); hideImportProgress('error'); showNotification("No biomarkers found in PDF images", "error"); return; }
      finishBenchmark('preview', benchmarkResultPatch(result, performance.now() - benchmarkStarted));
      await showImportProgress(4, file.name);
      if (isProfileChanged()) { abortOnProfileSwitch(); return; }
      (showImportPreview as unknown as (result: FileImportResult) => ReturnType<typeof showImportPreview>)(result);
      hideImportProgress();
      return;
    }

    if (!pdfText.trim()) { hideImportProgress('error'); showNotification(`${textImportKind} appears empty — no text extracted`, "error"); return; }

    if (!hasAssistantFeatureProvider()) {
      hideImportProgress('error');
      showAINeededDialog(textAction);
      return;
    }

    await showImportProgress(1, file.name);
    if (isProfileChanged()) { abortOnProfileSwitch(); return; }
    setBenchmarkStage('preflight');
    // Local-only preflight checks before PII redaction (never sends raw text to cloud AI).
    const preflight = await runPreflightChecks(pdfText, file.name, { phase: 'local' });
    if (isProfileChanged()) { abortOnProfileSwitch(); return; }
    if (!preflight) { hideImportProgress('cancel'); return; }

    await showImportProgress(2, file.name);
    if (isProfileChanged()) { abortOnProfileSwitch(); return; }
    setBenchmarkStage('privacy');
    let textForAI = pdfText;
    let privacyMethod: string | null = null;
    let privacyReplacements = 0;
    let privacyOriginal: string | null = null;
    let piiTime = 0;
    let piiMs = 0;
    const ollama = await checkOllamaPII();
    if (isProfileChanged()) { abortOnProfileSwitch(); return; }

    if (ollama.available && isPIIReviewEnabled()) {
      const piiStart = performance.now();
      const reviewResult = await reviewPIIBeforeSend(pdfText, {
        streamFn: (onChunk, signal, onThinking) => sanitizeWithOllamaStreaming(pdfText, onChunk, signal, onThinking)
      });
      if (isProfileChanged()) { abortOnProfileSwitch(); return; }
      piiMs = Math.round(performance.now() - piiStart);
      piiTime = Math.round(piiMs / 1000);
      if (reviewResult === 'cancel') { hideImportProgress('cancel'); showNotification('Import cancelled.', 'info'); return; }
      textForAI = reviewResult;
      privacyMethod = 'ollama+review';
      privacyOriginal = pdfText;
    } else if (ollama.available) {
      try {
        const piiStart = performance.now();
        textForAI = await sanitizeWithOllama(pdfText);
        if (isProfileChanged()) { abortOnProfileSwitch(); return; }
        piiMs = Math.round(performance.now() - piiStart);
        piiTime = Math.round(piiMs / 1000);
        privacyMethod = 'ollama';
        privacyOriginal = pdfText;
        logPrivacyDiagnostic('local-sanitizer-complete', { durationMs: piiMs });
      } catch (e) {
        if (isProfileChanged()) { abortOnProfileSwitch(); return; }
        logPrivacyDiagnostic('local-sanitizer-fallback', {
          errorName: getErrorName(e) || 'Error',
        });
        try {
          const result = obfuscatePDFText(pdfText);
          textForAI = result.obfuscated;
          privacyReplacements = result.replacements;
          privacyOriginal = result.original;
          privacyMethod = 'regex';
        } catch (e2) {
          hideImportProgress('error');
          showNotification('Privacy protection failed \u2014 PDF not sent to AI. Try again or check Settings.', 'error');
          return;
        }
      }
    } else {
      try {
        const result = obfuscatePDFText(pdfText);
        textForAI = result.obfuscated;
        privacyReplacements = result.replacements;
        privacyOriginal = result.original;
        privacyMethod = 'regex';
      } catch (e) {
        hideImportProgress('error');
        showNotification('Privacy protection failed \u2014 PDF not sent to AI. Try again or check Settings.', 'error');
        return;
      }
      if (isPIIReviewEnabled()) {
        const reviewResult = await reviewPIIBeforeSend(pdfText, { obfuscatedText: textForAI });
        if (isProfileChanged()) { abortOnProfileSwitch(); return; }
        if (reviewResult === 'cancel') { hideImportProgress('cancel'); showNotification('Import cancelled.', 'info'); return; }
        textForAI = reviewResult;
      }
    }
    logPrivacyDiagnostic('transform-complete', {
      method: privacyMethod || 'unknown',
      durationMs: piiMs,
      replacements: privacyReplacements,
      inputChars: pdfText.length,
      outputChars: textForAI.length,
    });

    // Cloud test-type classification runs only on user-approved redacted text.
    const classificationCheck = await runPreflightChecks(textForAI, file.name, {
      phase: 'classify',
      localDetectText: pdfText,
    });
    if (isProfileChanged()) { abortOnProfileSwitch(); return; }
    if (!classificationCheck) { hideImportProgress('cancel'); return; }

    await showImportProgress(3, file.name);
    if (isProfileChanged()) { abortOnProfileSwitch(); return; }
    setBenchmarkStage('analysis');
    const analysisStart = performance.now();
    const result = await parseLabPDFWithAI(textForAI, file.name, updateImportProgressPct);
    if (isProfileChanged()) { abortOnProfileSwitch(); return; }
    const analysisMs = Math.round(performance.now() - analysisStart);
    const analysisTime = Math.round(analysisMs / 1000);
    logPrivacyDiagnostic('analysis-complete', { analysisMs });
    result.privacyMethod = privacyMethod;
    result.privacyReplacements = privacyReplacements;
    result.timings = { pii: piiTime, analysis: analysisTime, piiMs, analysisMs };
    const prov = result.provider || getAIProvider();
    const mid = result.modelId || getActiveModelId();
    const tokens = getUsageTokens(result.usage);
    result.costInfo = {
      provider: prov, modelId: mid,
      inputTokens: tokens.inputTokens,
      outputTokens: tokens.outputTokens,
      cost: calculateCost(prov, mid, tokens.inputTokens, tokens.outputTokens)
    };
    if (prov !== 'codex-agent') trackUsage(prov, mid, tokens.inputTokens, tokens.outputTokens);
    result.importHash = hashString(pdfText);
    result.benchmarkId = benchmarkId;
    captureImportBenchmarkReviewBaseline(result);
    result._importProfileId = _startProfileId;
    if (isDebugMode()) { result.privacyOriginal = privacyOriginal; result.privacyObfuscated = textForAI; }
    if (!result.date) { showNotification(`Could not find collection date in ${textImportKind}`, "error"); }
    if (result.markers.length === 0) { finishBenchmark('no-markers', benchmarkResultPatch(result, performance.now() - benchmarkStarted)); hideImportProgress('error'); showNotification(`No biomarkers found in ${textImportKind}`, "error"); return; }
    finishBenchmark('preview', benchmarkResultPatch(result, performance.now() - benchmarkStarted));
    await showImportProgress(4, file.name);
    if (isProfileChanged()) { abortOnProfileSwitch(); return; }
    (showImportPreview as unknown as (result: FileImportResult) => ReturnType<typeof showImportPreview>)(result);
    hideImportProgress();
  } catch (err) {
    finishBenchmark('failed', { error: formatImportError(err), totalMs: Math.round(performance.now() - benchmarkStarted) });
    hideImportProgress('error');
    logPrivacyDiagnostic('parse-failed', {
      stage: benchmarkStage,
      errorName: getErrorName(err) || 'Error',
    });
    showNotification("Error parsing PDF: " + formatImportError(err), "error", 10000);
  } finally {
    if (!benchmarkFinished) finishBenchmark('stopped', { reason: benchmarkStage, totalMs: Math.round(performance.now() - benchmarkStarted) });
  }
}

export async function handleImageFileWorkflow(file: File) {
  const { parseLabPDFWithAIImages, showAINeededDialog } = fileHandlerDeps;
  if (!parseLabPDFWithAIImages || !showAINeededDialog) {
    throw new Error('PDF import image handler dependencies are not configured');
  }
  if (!hasAssistantFeatureProvider()) {
    showAINeededDialog('image');
    return;
  }
  const _startProfileId = state.currentProfile;
  if (!await showConfirmDialog(
    'This image will be sent directly to the configured AI server or provider. Personal details visible in the image cannot be scrubbed before upload. Continue?'
  )) return;
  if (state.currentProfile !== _startProfileId) {
    showNotification('Profile changed during import — import cancelled for safety.', 'info');
    return;
  }
  const benchmarkStarted = performance.now();
  const benchmarkId = startImportBenchmark({ fileName: file.name, fileSize: file.size, importMode: 'image', pageCount: 1 });
  const isProfileChanged = () => state.currentProfile !== _startProfileId;
  const abortImageOnProfileSwitch = () => {
    finishImportBenchmark(benchmarkId, 'cancelled', {
      stage: 'analysis',
      reason: 'profile-switched',
      totalMs: Math.round(performance.now() - benchmarkStarted),
    });
    hideImportProgress('cancel');
    showNotification('Profile changed during import — import cancelled for safety.', 'info');
  };
  try {
    await showImportProgress(3, file.name);
    if (isProfileChanged()) { abortImageOnProfileSwitch(); return; }
    const { base64, mediaType } = await reencodeImageFileWithoutMetadata(file);
    if (isProfileChanged()) { abortImageOnProfileSwitch(); return; }
    const duplicateCheck = await runPreflightChecks(base64, file.name, { phase: 'duplicate-only' });
    if (isProfileChanged()) { abortImageOnProfileSwitch(); return; }
    if (!duplicateCheck) {
      finishImportBenchmark(benchmarkId, 'cancelled', {
        stage: 'preflight',
        totalMs: Math.round(performance.now() - benchmarkStarted),
      });
      hideImportProgress('cancel');
      return;
    }
    const images = [{ base64, mediaType, page: 1 }];
    const analysisStart = performance.now();
    updateImportBenchmark(benchmarkId, { stage: 'analysis', pageCount: 1 }, { persist: false });
    const result = await parseLabPDFWithAIImages(images, file.name, updateImportProgressPct);
    if (isProfileChanged()) { abortImageOnProfileSwitch(); return; }
    const analysisMs = Math.round(performance.now() - analysisStart);
    const analysisTime = Math.round(analysisMs / 1000);
    logPrivacyDiagnostic('image-analysis-complete', { analysisMs });
    result.privacyMethod = 'none (image mode)';
    result.timings = { pii: 0, analysis: analysisTime, piiMs: 0, analysisMs };
    const prov = result.provider || getAIProvider();
    const mid = result.modelId || getActiveModelId();
    const tokens = getUsageTokens(result.usage);
    result.costInfo = {
      provider: prov, modelId: mid,
      inputTokens: tokens.inputTokens,
      outputTokens: tokens.outputTokens,
      cost: calculateCost(prov, mid, tokens.inputTokens, tokens.outputTokens)
    };
    if (prov !== 'codex-agent') trackUsage(prov, mid, tokens.inputTokens, tokens.outputTokens);
    result.importHash = hashString(base64);
    result.benchmarkId = benchmarkId;
    captureImportBenchmarkReviewBaseline(result);
    result._importProfileId = _startProfileId;
    if (!result.date) showNotification("Could not find collection date in image", "error");
    if (result.markers.length === 0) {
      finishImportBenchmark(benchmarkId, 'no-markers', benchmarkResultPatch(result, performance.now() - benchmarkStarted));
      hideImportProgress('error');
      showNotification("No biomarkers found in image", "error");
      return;
    }
    finishImportBenchmark(benchmarkId, 'preview', benchmarkResultPatch(result, performance.now() - benchmarkStarted));
    await showImportProgress(4, file.name);
    if (isProfileChanged()) { abortImageOnProfileSwitch(); return; }
    (showImportPreview as unknown as (result: FileImportResult) => ReturnType<typeof showImportPreview>)(result);
    hideImportProgress();
  } catch (err) {
    finishImportBenchmark(benchmarkId, 'failed', {
      stage: 'analysis',
      error: formatImportError(err),
      totalMs: Math.round(performance.now() - benchmarkStarted),
    });
    logPrivacyDiagnostic('image-import-failed', {
      errorName: getErrorName(err) || 'Error',
    });
    hideImportProgress('error');
    showNotification(`Import failed: ${formatImportError(err)}`, 'error');
  }
}
