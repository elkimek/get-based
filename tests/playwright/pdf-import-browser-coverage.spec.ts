type PdfRequestReader={stream?:unknown;messages?:{content:unknown}[]};
type PdfEntryReader={date?:unknown;markers?:Record<string,unknown>;importedWith?:{provider?:unknown;modelId?:unknown};importHash?:unknown;sourceFiles?:string[];context?:{sampleTime?:unknown;fasting?:unknown};collectionContextSources?:Record<string,unknown>;markerSources?:Record<string,{snapshotId?:unknown;file?:unknown}>};
type PdfSnapshotReader={id?:unknown;fileName?:unknown;date?:unknown;markers?:{value?:unknown;suggestedKey?:unknown}[];costInfo?:{inputTokens?:unknown;outputTokens?:unknown;cost?:unknown};timings?:{piiMs?:unknown;analysisMs?:unknown};importMode?:unknown;diagnostics?:{structuredOutputFallback?:unknown;streamFallback?:unknown};sampleTime?:unknown;fasting?:unknown;benchmarkAt?:unknown;adoptReferenceRanges?:unknown;collectionContextApplied?:string[];importedAt?:unknown};
type PdfFixtureDataReader={entries:PdfEntryReader[];importSnapshots:PdfSnapshotReader[];refOverrides:Record<string,Record<string,unknown>>;customMarkers:Record<string,{name?:unknown;categoryLabel?:unknown;group?:unknown;markerId?:unknown}>;manualValues:Record<string,{value?:unknown}>;_deleted?:{entries?:string[];importSnapshots?:string[]}};
import { createModuleUrl } from '../helpers/browser-module-url.js';
import { expect, test } from './coverage-fixture.js';

const moduleUrl = createModuleUrl('pdfImportCoverage');

test('PDF import progress and AI-needed dialog cover browser UI states', async ({ page }) => {
  await page.goto('/app', { waitUntil: 'load' });
  await page.waitForSelector('.header-import-btn', { state: 'attached' });

  const results = await page.evaluate(async ({ progressUrl, pdfImportUrl }) => {
    const [progress, pdfImport, settingsBridge, reviewRuntime] = await Promise.all([
      (import(progressUrl) as Promise<unknown>) as Promise<Pick<typeof import('../../js/pdf-import-progress.js'),"showImportProgress"|"updateImportProgressPct"|"handleImportStatusClick"|"showBatchImportProgress"|"syncImportStatusFab"|"hideImportProgress">>,
      (import(pdfImportUrl) as Promise<unknown>) as Promise<Pick<typeof import('../../js/pdf-import.js'),"configurePdfImportDeps"|"showAINeededDialog"|"tryParseJSON"|"assessTextQuality"|"classifyImportFiles"|"isPdfByMagic"|"parseLabPDFWithAI"|"parseLabPDFWithAIImages"|"handlePDFFile"|"handleTextFile"|"extractXLSXText"|"handleImageFile"|"hideImportProgress"|"confirmImport"|"deleteImportSnapshot"|"openImportReviewFromSnapshot"|"extractPDFText"|"extractPDFImages"|"setupDropZone"|"handleBatchPDFs">>,
      import('/js/settings-runtime-bridge.js'),
      import('/js/pdf-import-review-runtime.js'),
    ]);
    const { state } = await import('/js/state.js');
    const outcomes:Record<string,unknown> = {};
    const saved = {
      profileSex: state.profileSex,
    };
    const calls:unknown[][] = [];
    const previousPdfImportDeps = pdfImport.configurePdfImportDeps({
      loadDemoData: (sex:unknown) => calls.push(['demo', sex]),
      startOpenRouterOAuth: () => calls.push(['oauth']),
    });
    const previousSettingsBridge = settingsBridge.configureSettingsModuleBridge({
      openSettingsModal: (tab:unknown) => calls.push(['settings', tab]),
    });
    const previousReviewRuntime = reviewRuntime.configurePdfImportReviewRuntimeDeps({
      navigate: view => calls.push(['navigate', view]),
    });

    try {
      state.profileSex = 'female';

      await progress.showImportProgress(2, '<cbc>.pdf');
      const dropZone = document.getElementById('drop-zone');
      const importBtn = document.querySelector<HTMLElement>('.header-import-btn');
      outcomes.showProgressCreatesHiddenDropZone = dropZone?.classList.contains('drop-zone-hidden') === true;
      outcomes.progressStartsAtStepPercent = dropZone?.querySelector<HTMLElement>('.import-progress-bar')?.getAttribute('aria-valuenow') === '12'
        && dropZone?.querySelector<HTMLElement>('.import-progress-pct')?.textContent === '12%'
        && importBtn?.classList.contains('is-import-running') === true
        && importBtn?.querySelector<HTMLElement>('.import-button-status-label')?.textContent === '12%';
      outcomes.progressEscapesFileName = dropZone?.textContent.includes('<cbc>.pdf') === true
        && !dropZone?.querySelector<HTMLElement>('cbc');

      progress.updateImportProgressPct(42);
      outcomes.progressUpdateSyncsBarAndImportButton = dropZone?.querySelector<HTMLElement>('.import-progress-bar')?.getAttribute('aria-valuenow') === '42'
        && dropZone?.querySelector<HTMLElement>('.import-progress-bar-fill')?.style.width === '42%'
        && importBtn?.classList.contains('is-import-running') === true
        && importBtn?.querySelector<HTMLElement>('.import-button-status-label')?.textContent === '42%'
        && importBtn?.getAttribute('aria-label') === 'Import in progress: 42%'
        && getComputedStyle(importBtn).animationName === 'importButtonPulse'
        && document.getElementById('import-status-fab') === null;

      const progressBar = dropZone?.querySelector<HTMLElement>('.import-progress-bar');
      let progressScrolled = false;
      if (progressBar) {
        const originalScrollIntoView = progressBar.scrollIntoView;
        try {
          progressBar.scrollIntoView = options => {
            progressScrolled = (options as {behavior?:unknown;block?:unknown}|undefined)?.behavior === 'smooth' && (options as {behavior?:unknown;block?:unknown}|undefined)?.block === 'center';
          };
          progress.handleImportStatusClick();
        } finally {
          progressBar.scrollIntoView = originalScrollIntoView;
        }
      }
      outcomes.importStatusClickScrollsRunningProgress = progressScrolled;

      await progress.showBatchImportProgress(1, 'batch-two.pdf', 2, 5);
      outcomes.batchProgressShowsCounterAndImportButtonLabel = dropZone?.querySelector<HTMLElement>('.batch-progress-counter')?.textContent === 'Processing file 2 of 5'
        && importBtn?.querySelector<HTMLElement>('.import-button-status-label')?.textContent.includes('2/5') === true
        && importBtn?.querySelector<HTMLElement>('.import-button-status-label')?.textContent.includes('8%') === true;

      const importOverlay = document.getElementById('import-modal-overlay');
      let previewScrolled = false;
      if (importOverlay) {
        const originalScrollIntoView = importOverlay.scrollIntoView;
        try {
          importOverlay.scrollIntoView = options => {
            previewScrolled = (options as {behavior?:unknown;block?:unknown}|undefined)?.behavior === 'smooth';
          };
          importOverlay.classList.add('show');
          progress.handleImportStatusClick();
        } finally {
          importOverlay.classList.remove('show');
          importOverlay.scrollIntoView = originalScrollIntoView;
        }
      }
      outcomes.importStatusClickScrollsOpenPreview = previewScrolled;

      importOverlay?.classList.add('show');
      progress.syncImportStatusFab();
      outcomes.previewOverlayKeepsHeaderStatusAndHidesFloatingProgress = importBtn?.classList.contains('is-import-running') === true
        && dropZone?.style.display === 'none';
      importOverlay?.classList.remove('show');

      dropZone?.querySelector<HTMLElement>('.import-progress-bar')?.remove();
      progress.handleImportStatusClick();
      outcomes.importStatusClickNavigatesWhenProgressBarIsMissing = calls.some(call => call[0] === 'navigate' && call[1] === 'dashboard');

      progress.hideImportProgress('cancel');
      outcomes.cancelResetsImportButtonStatus = importBtn?.classList.contains('is-import-active') === false
        && importBtn?.querySelector<HTMLElement>('.import-button-status-label')?.textContent === ''
        && importBtn?.getAttribute('aria-label') === 'Import lab results';

      pdfImport.showAINeededDialog('image');
      const aiOverlay = document.getElementById('ai-needed-overlay');
      outcomes.aiNeededDialogRendersImageCopy = aiOverlay?.classList.contains('show') === true
        && aiOverlay?.textContent.includes('Reading lab values from an image') === true
        && document.getElementById('ai-needed-or') !== null;
      document.getElementById('ai-needed-key')?.click();
      outcomes.aiNeededKeyOpensSettingsAI = calls.some(call => call[0] === 'settings' && call[1] === 'ai')
        && aiOverlay?.classList.contains('show') === false;

      pdfImport.showAINeededDialog('import');
      document.getElementById('ai-needed-demo')?.click();
      outcomes.aiNeededDemoLoadsSexSpecificDemo = calls.some(call => call[0] === 'demo' && call[1] === 'female')
        && aiOverlay?.classList.contains('show') === false;

      pdfImport.showAINeededDialog('import');
      document.getElementById('ai-needed-or')?.click();
      outcomes.aiNeededOpenRouterStartsOAuth = calls.some(call => call[0] === 'oauth')
        && aiOverlay?.classList.contains('show') === false;

      pdfImport.showAINeededDialog('import');
      document.getElementById('ai-needed-cancel')?.click();
      outcomes.aiNeededCancelClosesDialog = aiOverlay?.classList.contains('show') === false;
    } finally {
      state.profileSex = saved.profileSex;
      pdfImport.configurePdfImportDeps(previousPdfImportDeps);
      settingsBridge.configureSettingsModuleBridge(previousSettingsBridge);
      reviewRuntime.configurePdfImportReviewRuntimeDeps(previousReviewRuntime);
      progress.hideImportProgress('cancel');
      document.getElementById('import-modal-overlay')?.classList.remove('show');
      document.getElementById('ai-needed-overlay')?.classList.remove('show');
    }

    return outcomes;
  }, {
    progressUrl: moduleUrl('/js/pdf-import-progress.js'),
    pdfImportUrl: moduleUrl('/js/pdf-import.js'),
  });

  for (const [name, passed] of Object.entries(results)) {
    expect(passed, name).toBe(true);
  }
});

test('PDF import helpers cover JSON repair, text quality, and file classification', async ({ page }) => {
  await page.goto('/app', { waitUntil: 'load' });
  await page.waitForSelector('#drop-zone', { state: 'attached' });

  const results = await page.evaluate(async ({ pdfImportUrl }) => {
    const pdfImport = (await import(pdfImportUrl) as unknown) as Pick<typeof import('../../js/pdf-import.js'),"configurePdfImportDeps"|"showAINeededDialog"|"tryParseJSON"|"assessTextQuality"|"classifyImportFiles"|"isPdfByMagic"|"parseLabPDFWithAI"|"parseLabPDFWithAIImages"|"handlePDFFile"|"handleTextFile"|"extractXLSXText"|"handleImageFile"|"hideImportProgress"|"confirmImport"|"deleteImportSnapshot"|"openImportReviewFromSnapshot"|"extractPDFText"|"extractPDFImages"|"setupDropZone"|"handleBatchPDFs">;
    const dnaBridge = await import('/js/dna-runtime-bridge.js');
    const outcomes:Record<string,unknown> = {};
    const previousDnaBridge = dnaBridge.configureDnaModuleBridge();

    try {
      const trailingJson = pdfImport.tryParseJSON('{"date":"2026-06-01"} extra model prose');
      const repairedJson = pdfImport.tryParseJSON('{"date":"2026-06-02","markers":[{"rawName":"Glucose","value":5.2}');
      const repairedString = pdfImport.tryParseJSON('{"date":"2026-06-');
      let invalidJsonThrows = false;
      try {
        pdfImport.tryParseJSON('not json');
      } catch (err) {
        invalidJsonThrows = String((err as {message?:unknown}|null|undefined)?.message || err).includes('invalid JSON');
      }

      outcomes.jsonParserTrimsTrailingText = (trailingJson as {date?:unknown;markers?:{rawName?:unknown}[]}).date === '2026-06-01';
      outcomes.jsonParserRepairsTruncatedObjects = (repairedJson as {date?:unknown;markers?:{rawName?:unknown}[]}).date === '2026-06-02'
        && (repairedJson as {date?:unknown;markers?:{rawName?:unknown}[]}).markers?.[0]?.rawName === 'Glucose';
      outcomes.jsonParserRepairsOpenStrings = (repairedString as {date?:unknown;markers?:{rawName?:unknown}[]}).date === '2026-06-';
      outcomes.jsonParserRejectsUnrepairableInput = invalidJsonThrows;

      const goodText = Array.from({ length: 31 }, () => 'glucose').join(' ');
      const garbledText = Array.from({ length: 31 }, () => '1234567890').join(' ');
      outcomes.textQualityClassifiesEmptyPoorAndGood = pdfImport.assessTextQuality('') === 'empty'
        && pdfImport.assessTextQuality('glucose ferritin') === 'poor'
        && pdfImport.assessTextQuality(garbledText) === 'poor'
        && pdfImport.assessTextQuality(goodText) === 'good';

      dnaBridge.configureDnaModuleBridge({
        isDNAFile: (file:File) => file.name.endsWith('.dna'),
        isDNAFileByContent: async (file:File) => (await file.text()).includes('DNA RAW'),
      });

      const magicPdf = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])], 'extensionless', {
        type: 'application/octet-stream',
      });
      const classified = await pdfImport.classifyImportFiles([
        new File(['{"ok":true}'], 'profile.json', { type: 'application/json' }),
        new File([JSON.stringify({
          data: [{ day: '2026-07-01T00:00:00.000Z', period: 'medium' }],
        })], 'ClueBackup.json', { type: 'application/json' }),
        new File(['pdf by name'], 'report.pdf', { type: '' }),
        new File(['pdf by type'], 'report.bin', { type: 'application/pdf' }),
        magicPdf,
        new File(['image'], 'photo.webp', { type: '' }),
        new File(['dna hook'], 'genome.dna', { type: 'text/plain' }),
        new File(['DNA RAW content'], 'ancestry.csv', { type: 'text/csv' }),
        new File(['date,marker,value\n2026-06-01,Glucose,5.4'], 'lab-results.csv', { type: 'text/csv' }),
        new File(['xlsx bytes'], 'lab-results.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
        new File(['plain notes'], 'notes.txt', { type: 'text/plain' }),
        new File(['<HealthData />'], 'export.xml', { type: 'application/xml' }),
        new File(['zip bytes'], 'apple-health.zip', { type: 'application/zip' }),
        new File(['unsupported'], 'archive.bin', { type: 'application/octet-stream' }),
      ]);
      outcomes.classifierBucketsKnownFileTypes = classified.jsonFiles.length === 1
        && classified.pdfFiles.length === 3
        && classified.imageFiles.length === 1
        && classified.dnaFiles.length === 2
        && classified.textFiles.length === 3
        && classified.cycleFiles.length === 3
        && classified.unsupportedCount === 1;
      outcomes.pdfMagicSniffChecksHeader = await pdfImport.isPdfByMagic(magicPdf) === true
        && await pdfImport.isPdfByMagic(new File(['NOPE'], 'not-pdf.bin')) === false;
    } finally {
      dnaBridge.configureDnaModuleBridge({
        isDNAFile: null,
        isDNAFileByContent: null,
        ...previousDnaBridge,
      });
    }

    return outcomes;
  }, {
    pdfImportUrl: moduleUrl('/js/pdf-import.js'),
  });

  for (const [name, passed] of Object.entries(results)) {
    expect(passed, name).toBe(true);
  }
});

test('PDF import runtime handlers cover AI parse fallback text and image routes', async ({ page }) => {
  let jszipVendorRequests = 0;
  await page.route('**/vendor/jszip.min.js', route => {
    jszipVendorRequests += 1;
    if (jszipVendorRequests === 1) {
      route.abort('failed');
      return;
    }
    route.fulfill({
      contentType: 'text/javascript',
      body: `
        window.JSZip = {
          loadAsync: async () => ({
            files: {},
            file() { return null; },
          }),
        };
      `,
    });
  });

  await page.goto('/app', { waitUntil: 'load' });
  await page.waitForSelector('#drop-zone', { state: 'attached' });
  await page.waitForSelector('#import-modal-overlay', { state: 'attached' });

  const results = await page.evaluate(async ({ pdfImportUrl, reviewUrl }) => {
    const [pdfImport, review] = await Promise.all([
      (import(pdfImportUrl) as Promise<unknown>) as Promise<Pick<typeof import('../../js/pdf-import.js'),"configurePdfImportDeps"|"showAINeededDialog"|"tryParseJSON"|"assessTextQuality"|"classifyImportFiles"|"isPdfByMagic"|"parseLabPDFWithAI"|"parseLabPDFWithAIImages"|"handlePDFFile"|"handleTextFile"|"extractXLSXText"|"handleImageFile"|"hideImportProgress"|"confirmImport"|"deleteImportSnapshot"|"openImportReviewFromSnapshot"|"extractPDFText"|"extractPDFImages"|"setupDropZone"|"handleBatchPDFs">>,
      (import(reviewUrl) as Promise<unknown>) as Promise<Pick<typeof import('../../js/pdf-import-review.js'),"getPendingImport"|"closeImportModal"|"showImportPreview"|"applyManualImportCollectionContext">>,
    ]);
    const { state } = await import('/js/state.js');
    const outcomes:Record<string,unknown> = {};
    const storageKeys = [
      'labcharts-ai-provider',
      'labcharts-ai-paused',
      'labcharts-ollama-model',
      'labcharts-pii-review',
      'labcharts-ollama-pii-enabled',
      'labcharts-debug',
    ];
    const savedStorage = Object.fromEntries(storageKeys.map(key => [key, localStorage.getItem(key)]));
    const original = {
      fetch: window.fetch,
      importedData: (JSON.parse as(text:unknown)=>unknown)(JSON.stringify((state.importedData as unknown as PdfFixtureDataReader) || {})),
      currentProfile: state.currentProfile,
      profileSex: state.profileSex,
      jszip: (window as unknown as {JSZip?:unknown}).JSZip,
      hadJSZip: Object.prototype.hasOwnProperty.call(window, 'JSZip'),
    };
    const encoder = new TextEncoder();
    const fetchCalls:{stream:boolean;text:string}[] = [];
    let fallbackStreamAborts = 0;

    const parsedPayload = JSON.stringify({
      testType: 'blood',
      date: '2026-06-01',
      markers: [
        {
          rawName: 'Glucose',
          value: 5.4,
          mappedKey: 'biochemistry.glucose',
          unit: 'mmol/L',
          refMin: 3.9,
          refMax: 5.5,
        },
        {
          rawName: 'Novel Peptide',
          value: 8.1,
          mappedKey: null,
          suggestedKey: 'runtimeImport.novelPeptide',
          suggestedName: 'Novel Peptide',
          suggestedCategoryLabel: 'Runtime Import',
          suggestedGroup: 'Coverage',
          unit: 'U/L',
          refMin: 0,
          refMax: 10,
        },
      ],
    });
    const wrappedPayload = `<think>scratchpad</think>\n\`\`\`json\n${parsedPayload}\n\`\`\``;
    const labText = Array.from({ length: 36 }, (_, index) => (
      index % 6 === 0
        ? 'Patient Jane Example collection 2026-06-01 glucose 5.4 mmol/L ferritin marker'
        : 'routine chemistry report value reference interval serum plasma validated'
    )).join(' ');

    const jsonResponse = (content:unknown) => new Response(JSON.stringify({
      choices: [{ message: { content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 21, completion_tokens: 9 },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
    const streamResponse = (content:unknown) => {
      const event = JSON.stringify({
        choices: [{ delta: { content }, finish_reason: null }],
        usage: { prompt_tokens: 31, completion_tokens: 11 },
      });
      const done = JSON.stringify({
        choices: [{ finish_reason: 'stop' }],
        usage: { prompt_tokens: 31, completion_tokens: 11 },
      });
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(`data: ${event}\n`));
          controller.enqueue(encoder.encode(`data: ${done}\n`));
          controller.enqueue(encoder.encode('data: [DONE]\n'));
          controller.close();
        },
      }), {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    };
    const requestText = (body:PdfRequestReader) => (body.messages || []).map(message => {
      if (Array.isArray(message.content)) {
        return (message.content as {text?:unknown;type?:unknown}[]).map(block => block.text || block.type || '').join(' ');
      }
      return String(message.content || '');
    }).join('\n');

    try {
      localStorage.setItem('labcharts-ai-provider', 'ollama');
      localStorage.setItem('labcharts-ai-paused', 'false');
      localStorage.setItem('labcharts-ollama-model', 'llama-import-coverage');
      localStorage.setItem('labcharts-pii-review', 'false');
      localStorage.setItem('labcharts-ollama-pii-enabled', 'false');
      localStorage.removeItem('labcharts-debug');
      state.currentProfile = 'pdf-import-runtime-coverage';
      state.profileSex = 'female';
      (state as unknown as {importedData:unknown}).importedData = {
        entries: [],
        notes: [],
        supplements: [],
        customMarkers: {},
      };

      window.fetch = async (_url, options = {}) => {
        const body = (JSON.parse as(text:unknown)=>unknown)(String(options.body || '{}'));
        const text = requestText(body as PdfRequestReader);
        fetchCalls.push({ stream: (body as PdfRequestReader).stream === true, text });
        if (text.includes('What type of lab test')) return jsonResponse('{"testType":"blood"}');
        if ((body as PdfRequestReader).stream && text.includes('fallback-stream-marker') && fallbackStreamAborts === 0) {
          fallbackStreamAborts += 1;
          throw new Error('bodyStreamBuffer was aborted by user');
        }
        return (body as PdfRequestReader).stream ? streamResponse(wrappedPayload) : jsonResponse(wrappedPayload);
      };

      const fallbackParsed = await pdfImport.parseLabPDFWithAI(
        `${labText} fallback-stream-marker`,
        'fallback-stream.pdf',
        () => {},
      );
      outcomes.streamAbortFallbackRetriesWithoutStreaming = fallbackStreamAborts === 1
        && fallbackParsed.date === '2026-06-01'
        && fallbackParsed.markers.length === 2
        && fallbackParsed.provider === 'ollama';

      const imageProgress:number[] = [];
      const imageParsed = await pdfImport.parseLabPDFWithAIImages(
        [{ base64: 'aW1hZ2UtYnl0ZXM=', mediaType: 'image/png', page: 1 }],
        'direct-image.png',
        pct => imageProgress.push(pct),
      );
      outcomes.imageParserBuildsVisionPayloadAndProgress = imageParsed.imageMode === true
        && imageParsed.markers[0]!.mappedKey === 'biochemistry.glucose'
        && imageProgress.length > 0
        && fetchCalls.some(call => call.stream && call.text.includes('image_url'));

      await pdfImport.handlePDFFile(
        new File(['unused'], 'runtime-report.pdf', { type: 'application/pdf' }),
        false,
        labText,
      );
      const textPending = review.getPendingImport();
      const textModal = document.getElementById('import-modal');
      outcomes.textHandlerRunsFullPipelineToPreview = textPending?.fileName === 'runtime-report.pdf'
        && textPending.privacyMethod === 'regex'
        && textPending.costInfo?.modelId === 'llama-import-coverage'
        && textPending.importHash
        && textPending._importProfileId === 'pdf-import-runtime-coverage'
        && textModal?.textContent.includes('runtime-report.pdf') === true;
      review.closeImportModal();

      await pdfImport.handleTextFile(new File(['   \n'], 'blank.txt', { type: 'text/plain' }));
      outcomes.emptyTextFileShowsError = Array.from(document.querySelectorAll<HTMLElement>('.notification-toast.error'))
        .some(toast => toast.textContent.includes('Text file is empty'));

      await pdfImport.handleTextFile(new File([labText], 'notes.txt', { type: 'text/plain' }));
      const textFilePending = review.getPendingImport();
      outcomes.nonEmptyTextFileRoutesThroughPdfHandler = textFilePending?.fileName === 'notes.txt'
        && textFilePending.markers.length === 2;
      review.closeImportModal();

      await pdfImport.handleTextFile(new File([labText], 'lab-results.csv', { type: 'text/csv' }));
      const csvFilePending = review.getPendingImport();
      outcomes.csvFileRoutesThroughTextImportPipeline = csvFilePending?.fileName === 'lab-results.csv'
        && csvFilePending.markers.length === 2
        && csvFilePending.privacyMethod === 'regex';
      review.closeImportModal();

      delete (window as unknown as {JSZip?:unknown}).JSZip;
      const retryXlsxFile = new File(
        [new Uint8Array([0x50, 0x4b, 0x03, 0x04])],
        'retry.xlsx',
        { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
      );
      let firstLoaderError:unknown = '';
      let secondLoaderError:unknown = '';
      try {
        await pdfImport.extractXLSXText(retryXlsxFile);
      } catch (err) {
        firstLoaderError = (err as {message?:unknown}|null|undefined)?.message || String(err);
      }
      try {
        await pdfImport.extractXLSXText(retryXlsxFile);
      } catch (err) {
        secondLoaderError = (err as {message?:unknown}|null|undefined)?.message || String(err);
      }
      outcomes.xlsxJsZipLoaderRetriesAfterScriptFailure = (firstLoaderError as {includes(value:string):unknown}).includes('Failed to load /vendor/jszip.min.js')
        && (secondLoaderError as {includes(value:string):unknown}).includes('Workbook metadata is missing');

      const xlsxEntries:Record<string,string> = {
        'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8"?>
          <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
            <sheets><sheet name="Results" sheetId="1" r:id="rId1"/></sheets>
          </workbook>`,
        'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
          <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
            <Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/>
          </Relationships>`,
        'xl/sharedStrings.xml': `<?xml version="1.0" encoding="UTF-8"?>
          <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
            <si><t>Date</t></si><si><t>Marker</t></si><si><t>Value</t></si>
            <si><t>2026-06-01</t></si><si><t>Glucose</t></si><si><t>5.4</t></si><si><t>Flag</t></si>
          </sst>`,
        'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8"?>
          <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
            <numFmts count="1"><numFmt numFmtId="164" formatCode="body"/></numFmts>
            <cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs>
          </styleSheet>`,
        'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8"?>
          <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
            <sheetData>
              <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>6</v></c></row>
              <row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" t="s"><v>4</v></c><c r="C2" t="s"><v>5</v></c><c r="D2" s="1"><v>7</v></c></row>
            </sheetData>
          </worksheet>`,
      };
      (window as unknown as {JSZip?:unknown}).JSZip = {
        loadAsync: async () => ({
          files: Object.fromEntries(Object.keys(xlsxEntries).map(path => [path, {}])),
          file(path:string) {
            return xlsxEntries[path] == null ? null : { async: async () => xlsxEntries[path] };
          },
        }),
      };
      const xlsxFile = new File(
        [new Uint8Array([0x50, 0x4b, 0x03, 0x04])],
        'lab-results.xlsx',
        { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
      );
      const extractedXlsxText = await pdfImport.extractXLSXText(xlsxFile);
      outcomes.xlsxExtractorReadsWorkbookCells = !extractedXlsxText.includes('Workbook:')
        && !extractedXlsxText.includes('lab-results.xlsx')
        && extractedXlsxText.includes('Sheet: Results')
        && extractedXlsxText.includes('Glucose')
        && extractedXlsxText.includes('\t7')
        && !extractedXlsxText.includes('1900-01');
      await pdfImport.handleTextFile(xlsxFile);
      const xlsxFilePending = review.getPendingImport();
      outcomes.xlsxFileRoutesThroughTextImportPipeline = xlsxFilePending?.fileName === 'lab-results.xlsx'
        && xlsxFilePending.markers.length === 2
        && xlsxFilePending.privacyMethod === 'regex';
      review.closeImportModal();

      // Genuine 1x1 PNG so canvas EXIF-stripping re-encoding runs in Chromium.
      const tinyPngBytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC'), ch => ch.charCodeAt(0));
      const imageHandlePromise = pdfImport.handleImageFile(new File([tinyPngBytes], 'scan.png', { type: 'image/png' }));
      for (let i = 0; i < 80 && !document.getElementById('confirm-ok'); i += 1) await new Promise(resolve => setTimeout(resolve, 25));
      document.getElementById('confirm-ok')?.click();
      await imageHandlePromise;
      const imagePending = review.getPendingImport();
      outcomes.imageFileHandlerOpensPreview = imagePending?.fileName === 'scan.png'
        && imagePending.markers.length === 2;
      outcomes.imageFileHandlerCarriesImageMetadata = imagePending?.fileName === 'scan.png'
        && imagePending.imageMode === true
        && imagePending.privacyMethod === 'none (image mode)';
      outcomes.imageFileHandlerRecordsCostHashAndProfile = imagePending?.fileName === 'scan.png'
        && (imagePending.costInfo?.inputTokens as number) > 0
        && (imagePending.costInfo?.outputTokens as number) > 0
        && !!imagePending.importHash
        && imagePending._importProfileId === 'pdf-import-runtime-coverage';
      review.closeImportModal();

      outcomes.fetchMockCoveredClassificationStreamAndRetry = fetchCalls.some(call => !call.stream && call.text.includes('What type of lab test'))
        && fetchCalls.filter(call => call.stream).length >= 3
        && fetchCalls.some(call => !call.stream && call.text.includes('fallback-stream-marker'))
        && !fetchCalls.some(call => call.text.includes('fallback-stream.pdf'));
    } finally {
      window.fetch = original.fetch;
      (state as unknown as {importedData:unknown}).importedData = original.importedData;
      state.currentProfile = original.currentProfile;
      state.profileSex = original.profileSex;
      if (original.hadJSZip) (window as unknown as {JSZip?:unknown}).JSZip = original.jszip;
      else delete (window as unknown as {JSZip?:unknown}).JSZip;
      for (const [key, value] of Object.entries(savedStorage)) {
        if (value == null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
      review.closeImportModal();
      document.getElementById('ai-needed-overlay')?.classList.remove('show');
      document.getElementById('confirm-dialog-overlay')?.classList.remove('show');
      pdfImport.hideImportProgress('cancel');
    }

    return outcomes;
  }, {
    pdfImportUrl: moduleUrl('/js/pdf-import.js'),
    reviewUrl: moduleUrl('/js/pdf-import-review.js'),
  });

  for (const [name, passed] of Object.entries(results)) {
    expect(passed, name).toBe(true);
  }
});

test('PDF import scanned PDF dialog covers image mode choices', async ({ page }) => {
  await page.route('**/vendor/pdf.min.mjs', route => route.fulfill({
    contentType: 'text/javascript',
    body: `
      export function loadPdfJs() { return Promise.resolve({}); }
      async function getPdfDocument() {
        return {
          numPages: 1,
          async getPage() {
            return {
              async getTextContent() { return { items: [] }; },
              getViewport() { return { width: 10, height: 10 }; },
              render() { return { promise: Promise.resolve() }; },
            };
          },
        };
      }
      export const GlobalWorkerOptions = {};
      export function getDocument() { return { promise: getPdfDocument() }; }
    `,
  }));
  await page.goto('/app', { waitUntil: 'load' });
  await page.waitForSelector('#drop-zone', { state: 'attached' });

  const results = await page.evaluate(async ({ pdfImportUrl }) => {
    const pdfImport = (await import(pdfImportUrl) as unknown) as Pick<typeof import('../../js/pdf-import.js'),"configurePdfImportDeps"|"showAINeededDialog"|"tryParseJSON"|"assessTextQuality"|"classifyImportFiles"|"isPdfByMagic"|"parseLabPDFWithAI"|"parseLabPDFWithAIImages"|"handlePDFFile"|"handleTextFile"|"extractXLSXText"|"handleImageFile"|"hideImportProgress"|"confirmImport"|"deleteImportSnapshot"|"openImportReviewFromSnapshot"|"extractPDFText"|"extractPDFImages"|"setupDropZone"|"handleBatchPDFs">;
    const outcomes:Record<string,unknown> = {};
    const original = {
      setTimeout: window.setTimeout,
      aiProvider: localStorage.getItem('labcharts-ai-provider'),
      aiPaused: localStorage.getItem('labcharts-ai-paused'),
    };
    let createdConfirmOverlay = false;
    let createdConfirmDialog = false;

    const waitFor = async <T,>(predicate:()=>T, label:string) => {
      for (let i = 0; i < 120; i += 1) {
        const value = predicate();
        if (value) return value;
        await new Promise(resolve => original.setTimeout.call(window, resolve, 25));
      }
      throw new Error(`Timed out waiting for ${label}`);
    };
    const ensureConfirmDialog = () => {
      let overlay = document.getElementById('confirm-dialog-overlay');
      if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'confirm-dialog-overlay';
        overlay.className = 'confirm-overlay';
        document.body.appendChild(overlay);
        createdConfirmOverlay = true;
      }
      let dialog = document.getElementById('confirm-dialog');
      if (!dialog) {
        dialog = document.createElement('div');
        dialog.id = 'confirm-dialog';
        dialog.className = 'confirm-dialog';
        overlay.appendChild(dialog);
        createdConfirmDialog = true;
      }
    };
    const notificationsText = () => Array.from(document.querySelectorAll<HTMLElement>('.notification-toast'))
      .map(toast => toast.textContent || '')
      .join('\n');
    const runChoice = async (choice:string) => {
      ensureConfirmDialog();
      document.querySelectorAll<HTMLElement>('.notification-toast').forEach(toast => toast.remove());
      document.getElementById('ai-needed-overlay')?.classList.remove('show');
      pdfImport.hideImportProgress('cancel');

      const file = new File(['%PDF-1.4 scanned'], `scanned-${choice}.pdf`, { type: 'application/pdf' });
      const pending = pdfImport.handlePDFFile(file);
      const dialogState = await waitFor(() => {
        const overlay = document.getElementById('confirm-dialog-overlay');
        const dialog = document.getElementById('confirm-dialog');
        const buttons = dialog ? Array.from(dialog.querySelectorAll<HTMLElement>('button')) : [];
        if (overlay?.classList.contains('show') && buttons.length === 3) return { overlay, buttons };
        return null;
      }, `${choice} scanned PDF dialog`);

      if (choice === 'escape') {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      } else {
        const label = choice === 'cancel' ? 'Cancel' : choice === 'text' ? 'Try text anyway' : 'Use image mode';
        dialogState.buttons.find(btn => btn.textContent.trim() === label)?.click();
      }
      await pending;

      return {
        hidden: dialogState.overlay.classList.contains('show') === false,
        notifications: notificationsText(),
        aiNeeded: document.getElementById('ai-needed-overlay')?.classList.contains('show') === true,
        aiNeededText: document.getElementById('ai-needed-overlay')?.textContent || '',
      };
    };

    try {
      localStorage.setItem('labcharts-ai-provider', 'ollama');
      localStorage.setItem('labcharts-ai-paused', 'true');

      const cancel = await runChoice('cancel');
      outcomes.cancelChoiceClosesScannedPdfDialog = cancel.hidden
        && !cancel.notifications.includes('PDF appears empty')
        && cancel.aiNeeded === false;

      const text = await runChoice('text');
      outcomes.textChoiceContinuesToEmptyPdfError = text.hidden
        && text.notifications.includes('PDF appears empty');

      const image = await runChoice('image');
      outcomes.imageChoiceShowsImageAiNeededDialog = image.hidden
        && image.aiNeeded
        && image.aiNeededText.includes('Reading lab values from an image');

      const escape = await runChoice('escape');
      outcomes.escapeKeyCancelsScannedPdfDialog = escape.hidden
        && escape.aiNeeded === false
        && !escape.notifications.includes('PDF appears empty');
    } finally {
      if (original.aiProvider == null) localStorage.removeItem('labcharts-ai-provider');
      else localStorage.setItem('labcharts-ai-provider', original.aiProvider);
      if (original.aiPaused == null) localStorage.removeItem('labcharts-ai-paused');
      else localStorage.setItem('labcharts-ai-paused', original.aiPaused);
      pdfImport.hideImportProgress('cancel');
      document.getElementById('ai-needed-overlay')?.classList.remove('show');
      document.getElementById('confirm-dialog-overlay')?.classList.remove('show');
      document.querySelectorAll<HTMLElement>('.notification-toast').forEach(toast => toast.remove());
      if (createdConfirmDialog && !createdConfirmOverlay) document.getElementById('confirm-dialog')?.remove();
      if (createdConfirmOverlay) document.getElementById('confirm-dialog-overlay')?.remove();
    }

    return outcomes;
  }, {
    pdfImportUrl: moduleUrl('/js/pdf-import.js'),
  });

  for (const [name, passed] of Object.entries(results)) {
    expect(passed, name).toBe(true);
  }
});

test('PDF import confirm flow covers preview persistence', async ({ page }) => {
  await page.goto('/app', { waitUntil: 'load' });
  await page.waitForSelector('#import-modal-overlay', { state: 'attached' });

  const results = await page.evaluate(async ({ pdfImportUrl, reviewUrl }) => {
    const [pdfImport, review, pdfImportCommit] = await Promise.all([
      (import(pdfImportUrl) as Promise<unknown>) as Promise<Pick<typeof import('../../js/pdf-import.js'),"configurePdfImportDeps"|"showAINeededDialog"|"tryParseJSON"|"assessTextQuality"|"classifyImportFiles"|"isPdfByMagic"|"parseLabPDFWithAI"|"parseLabPDFWithAIImages"|"handlePDFFile"|"handleTextFile"|"extractXLSXText"|"handleImageFile"|"hideImportProgress"|"confirmImport"|"deleteImportSnapshot"|"openImportReviewFromSnapshot"|"extractPDFText"|"extractPDFImages"|"setupDropZone"|"handleBatchPDFs">>,
      (import(reviewUrl) as Promise<unknown>) as Promise<Pick<typeof import('../../js/pdf-import-review.js'),"getPendingImport"|"closeImportModal"|"showImportPreview"|"applyManualImportCollectionContext">>,
      import('/js/pdf-import-commit.js'),
    ]);
    const { state } = await import('/js/state.js');
    const { saveImportedData } = await import('/js/data.js');
    const outcomes:Record<string,unknown> = {};
    const storage = new Map(Array.from({ length: localStorage.length }, (_, i) => {
      const key = localStorage.key(i);
      return [key, key === null || key === undefined ? null : localStorage.getItem(key)];
    }));
    const original = {
      importedData: (JSON.parse as(text:unknown)=>unknown)(JSON.stringify((state.importedData as unknown as PdfFixtureDataReader) || {})),
      currentProfile: state.currentProfile,
      profileSex: state.profileSex,
    };
    const previousCommitDeps = pdfImportCommit.configurePdfImportCommitDeps({
      maybeShowEncryptionNudge: () => {},
    });
    const resetNotifications = () => document.querySelectorAll<HTMLElement>('.notification-toast').forEach(el => el.remove());

    try {
      state.currentProfile = 'pdf-import-confirm-coverage';
      state.profileSex = 'male';
      (state as unknown as {importedData:unknown}).importedData = {
        entries: [],
        notes: [],
        supplements: [],
        customMarkers: {},
        markerNotes: {},
        markerValueNotes: {},
        manualValues: {},
        refOverrides: {},
      };
      if (!await saveImportedData()) throw new Error('Could not save synthetic import fixture');
      review.showImportPreview({
        date: '2026-06-07',
        sampleTime: '07:45',
        fasting: true,
        fileName: 'confirm-import.pdf',
        testType: 'blood',
        importHash: 'confirm-import-hash',
        costInfo: {
          provider: 'ollama',
          modelId: 'llama-confirm',
          inputTokens: 10,
          outputTokens: 5,
          cost: 0,
        },
        timings: { pii: 1, analysis: 2, piiMs: 1250, analysisMs: 2400 },
        imageMode: false,
        diagnostics: { structuredOutputFallback: true, streamFallback: true },
        markers: [{
          rawName: 'Glucose',
          value: 5.4,
          unit: 'mmol/L',
          refMin: 3.9,
          refMax: 5.5,
          matched: true,
          mappedKey: 'biochemistry.glucose',
        }],
      });
      outcomes.labRangeAdoptionDefaultsOn = (document.getElementById('import-adopt-ranges') as HTMLInputElement|null)?.checked === true;
      await pdfImport.confirmImport();
      const imported = (state.importedData as unknown as PdfFixtureDataReader).entries.find(entry => entry.date === '2026-06-07');
      const snapshot = (state.importedData as unknown as PdfFixtureDataReader).importSnapshots?.find(snap => snap.fileName === 'confirm-import.pdf');
      outcomes.confirmImportPersistsMatchedPreview =
        imported?.markers?.['biochemistry.glucose'] === 5.4
        && imported.importedWith?.provider === 'ollama'
        && imported.importedWith?.modelId === 'llama-confirm'
        && imported.importHash === 'confirm-import-hash'
        && imported.sourceFiles?.includes('confirm-import.pdf') === true
        && imported!.context?.sampleTime === '07:45'
        && imported!.context?.fasting === true
        && review.getPendingImport() === null;
      outcomes.defaultLabRangeBecomesActive =
        (state.importedData as unknown as PdfFixtureDataReader).refOverrides['biochemistry.glucose']?.refMin === 3.9
        && (state.importedData as unknown as PdfFixtureDataReader).refOverrides['biochemistry.glucose']?.refMax === 5.5
        && (state.importedData as unknown as PdfFixtureDataReader).refOverrides['biochemistry.glucose']?.refSource === 'import';
      outcomes.confirmImportPersistsBenchmarkMetrics = snapshot?.costInfo?.inputTokens === 10
        && snapshot.costInfo.outputTokens === 5
        && snapshot.costInfo.cost === 0
        && snapshot.timings?.piiMs === 1250
        && snapshot.timings.analysisMs === 2400
        && snapshot.importMode === 'text'
        && snapshot.diagnostics?.structuredOutputFallback === true
        && snapshot.diagnostics?.streamFallback === true
        && snapshot.sampleTime === '07:45'
        && snapshot.fasting === true
        && Number.isFinite(snapshot.benchmarkAt)
        && snapshot.adoptReferenceRanges === true;

      if (!await saveImportedData()) throw new Error('Could not save synthetic import fixture');
      review.showImportPreview({
        date: '2026-06-07',
        sampleTime: '09:10',
        fasting: false,
        fileName: 'same-date-context.pdf',
        testType: 'blood',
        markers: [{
          rawName: 'Sodium',
          value: 140,
          unit: 'mmol/L',
          matched: true,
          mappedKey: 'electrolytes.sodium',
        }],
      });
      const destination = document.querySelector<HTMLSelectElement>('#import-sample-destination')!;
      destination.value = (state.importedData.entries[0]!.panelId as string); destination.dispatchEvent(new Event('change', { bubbles: true }));
      await pdfImport.confirmImport();
      const laterContextSnapshot = (state.importedData as unknown as PdfFixtureDataReader).importSnapshots
        ?.find(snap => snap.fileName === 'same-date-context.pdf');
      await (pdfImport.deleteImportSnapshot as(id:unknown)=>ReturnType<typeof pdfImport.deleteImportSnapshot>)(laterContextSnapshot?.id);
      outcomes.deletingLatestSameDateImportRestoresEarlierCollectionContext =
        imported!.context?.sampleTime === '07:45'
        && imported!.context?.fasting === true
        && imported!.collectionContextSources?.sampleTime === snapshot?.id
        && imported!.collectionContextSources?.fasting === snapshot?.id;

      if (!await saveImportedData()) throw new Error('Could not save synthetic source fixture');
      (pdfImport.openImportReviewFromSnapshot as(id:unknown)=>ReturnType<typeof pdfImport.openImportReviewFromSnapshot>)(snapshot?.id);
      review.applyManualImportCollectionContext({ sampleTime: null, fasting: null });
      await pdfImport.confirmImport();
      const clearedSnapshot = (state.importedData as unknown as PdfFixtureDataReader).importSnapshots?.find(snap => snap.id === snapshot?.id);
      const clearedEntry = (state.importedData as unknown as PdfFixtureDataReader).entries.find(entry => entry.date === '2026-06-07');
      outcomes.reReviewCanExplicitlyClearCollectionContext =
        clearedEntry?.context?.sampleTime === undefined
        && clearedEntry?.context?.fasting === undefined
        && clearedEntry?.collectionContextSources?.sampleTime === snapshot?.id
        && clearedEntry?.collectionContextSources?.fasting === snapshot?.id
        && clearedSnapshot?.sampleTime === null
        && clearedSnapshot?.fasting === null
        && clearedSnapshot?.collectionContextApplied?.includes('sampleTime')
        && clearedSnapshot?.collectionContextApplied?.includes('fasting');

      (state.importedData as unknown as PdfFixtureDataReader).refOverrides['biochemistry.glucose'] = {
        ...(state.importedData as unknown as PdfFixtureDataReader).refOverrides['biochemistry.glucose'],
        refMin: 4.2,
        refMax: 5.2,
        refSource: 'manual',
      };
      if (!await saveImportedData()) throw new Error('Could not save synthetic import fixture');
      review.showImportPreview({
        date: '2026-06-08',
        fileName: 'manual-range-guard.pdf',
        testType: 'blood',
        markers: [{
          rawName: 'Glucose',
          value: 5.1,
          unit: 'mmol/L',
          refMin: 4.0,
          refMax: 6.0,
          matched: true,
          mappedKey: 'biochemistry.glucose',
        }],
      });
      await pdfImport.confirmImport();
      const guardedRange = (state.importedData as unknown as PdfFixtureDataReader).refOverrides['biochemistry.glucose'];
      outcomes.manualRangeWinsWhileLatestLabRangeIsStashed =
        guardedRange?.refMin === 4.2
        && guardedRange.refMax === 5.2
        && guardedRange.refSource === 'manual'
        && guardedRange.labRefMin === 4.0
        && guardedRange.labRefMax === 6.0
        && guardedRange.labRefDate === '2026-06-08';

      if (!await saveImportedData()) throw new Error('Could not save synthetic import fixture');
      review.showImportPreview({
        date: '2026-06-01',
        fileName: 'uploaded-later-but-collected-earlier.pdf',
        testType: 'blood',
        markers: [{
          rawName: 'Glucose',
          value: 5.0,
          unit: 'mmol/L',
          refMin: 3.5,
          refMax: 6.5,
          matched: true,
          mappedKey: 'biochemistry.glucose',
        }],
      });
      await pdfImport.confirmImport();
      outcomes.olderCollectionDoesNotReplaceNewestLabRange =
        (state.importedData as unknown as PdfFixtureDataReader).refOverrides['biochemistry.glucose']?.labRefMin === 4.0
        && (state.importedData as unknown as PdfFixtureDataReader).refOverrides['biochemistry.glucose']?.labRefMax === 6.0
        && (state.importedData as unknown as PdfFixtureDataReader).refOverrides['biochemistry.glucose']?.labRefDate === '2026-06-08';

      const newestRangeSnapshot = (state.importedData as unknown as PdfFixtureDataReader).importSnapshots
        ?.find(snap => snap.fileName === 'manual-range-guard.pdf');
      await (pdfImport.deleteImportSnapshot as(id:unknown)=>ReturnType<typeof pdfImport.deleteImportSnapshot>)(newestRangeSnapshot?.id);
      outcomes.deletingNewestRangeFallsBackByCollectionDate =
        (state.importedData as unknown as PdfFixtureDataReader).refOverrides['biochemistry.glucose']?.labRefMin === 3.9
        && (state.importedData as unknown as PdfFixtureDataReader).refOverrides['biochemistry.glucose']?.labRefMax === 5.5
        && (state.importedData as unknown as PdfFixtureDataReader).refOverrides['biochemistry.glucose']?.labRefDate === '2026-06-07'
        && (state.importedData as unknown as PdfFixtureDataReader).refOverrides['biochemistry.glucose']?.labRefSnapshotId === snapshot?.id;

      if (!await saveImportedData()) throw new Error('Could not save synthetic import fixture');
      review.showImportPreview({
        date: '2026-06-09',
        fileName: 'declined-range.pdf',
        testType: 'blood',
        markers: [{
          rawName: 'Glucose',
          value: 5.2,
          unit: 'mmol/L',
          refMin: 3.0,
          refMax: 7.0,
          matched: true,
          mappedKey: 'biochemistry.glucose',
        }],
      });
      const declinedRangeCheckbox = (document.getElementById('import-adopt-ranges') as HTMLInputElement|null);
      if (declinedRangeCheckbox) declinedRangeCheckbox.checked = false;
      await pdfImport.confirmImport();
      const declinedRangeSnapshot = (state.importedData as unknown as PdfFixtureDataReader).importSnapshots
        ?.find(snap => snap.fileName === 'declined-range.pdf');
      if (!await saveImportedData()) throw new Error('Could not save synthetic source fixture');
      (pdfImport.openImportReviewFromSnapshot as(id:unknown)=>ReturnType<typeof pdfImport.openImportReviewFromSnapshot>)(declinedRangeSnapshot?.id);
      outcomes.declinedRangeStaysInactiveAndUncheckedOnReview =
        declinedRangeSnapshot?.adoptReferenceRanges === false
        && (state.importedData as unknown as PdfFixtureDataReader).refOverrides['biochemistry.glucose']?.labRefDate === '2026-06-07'
        && (document.getElementById('import-adopt-ranges') as HTMLInputElement|null)?.checked === false;
      review.closeImportModal();

      (state as unknown as {importedData:unknown}).importedData = {
        entries: [],
        notes: [],
        supplements: [],
        customMarkers: {},
        markerNotes: {},
        markerValueNotes: {},
        manualValues: {},
        refOverrides: {},
        importSnapshots: [{
          id: 'snap-spadia-re-review',
          fileName: 'Spadia Fatty Acids.pdf',
          date: '2024-07-04',
          testType: 'blood',
          markers: [
            {
              rawName: 'Omega-3 Index',
              value: 7.1,
              unit: '%',
              refMin: 8,
              refMax: 12,
              matched: true,
              mappedKey: 'spadiaFA.omega3Index',
              suggestedName: 'Omega-3 Index',
              suggestedCategoryLabel: 'Spadia',
              suggestedGroup: 'Fatty Acids',
            },
            {
              rawName: 'Vitamin A',
              value: 2.39,
              unit: 'µmol/l',
              matched: true,
              mappedKey: 'vitamins.vitaminA',
            },
          ],
        }],
      };
      if (!await saveImportedData()) throw new Error('Could not save synthetic source fixture');
      (pdfImport.openImportReviewFromSnapshot as(id:unknown)=>ReturnType<typeof pdfImport.openImportReviewFromSnapshot>)('snap-spadia-re-review');
      await pdfImport.confirmImport();
      const restoredSpadia = (state.importedData as unknown as PdfFixtureDataReader).entries.find(entry => entry.date === '2024-07-04');
      const restoredSpadiaDef = (state.importedData as unknown as PdfFixtureDataReader).customMarkers['spadiaFA.omega3Index'];
      outcomes.spadiaSnapshotReReviewRestoresVisibleMarkers =
        restoredSpadia?.markers?.['spadiaFA.omega3Index'] === 7.1
        && restoredSpadia?.markers?.['vitamins.vitaminA'] === 2.39
        && restoredSpadia?.markerSources?.['spadiaFA.omega3Index']?.snapshotId === 'snap-spadia-re-review'
        && restoredSpadiaDef?.name === 'Omega-3 Index'
        && restoredSpadiaDef?.categoryLabel === 'Spadia'
        && restoredSpadiaDef?.group === 'Fatty Acids'
        && (/^custom:[A-Za-z0-9_-]+$/.test as(value:unknown)=>boolean)(restoredSpadiaDef?.markerId || '');
    } finally {
      (state as unknown as {importedData:unknown}).importedData = original.importedData;
      state.currentProfile = original.currentProfile;
      state.profileSex = original.profileSex;
      pdfImportCommit.configurePdfImportCommitDeps(previousCommitDeps);
      review.closeImportModal();
      document.getElementById('confirm-dialog-overlay')?.classList.remove('show');
      document.getElementById('ai-needed-overlay')?.classList.remove('show');
      pdfImport.hideImportProgress('cancel');
      resetNotifications();
      localStorage.clear();
      for (const [key, value] of storage) {
        if (key && value != null) localStorage.setItem(key, value);
      }
    }

    return outcomes;
  }, {
    pdfImportUrl: moduleUrl('/js/pdf-import.js'),
    reviewUrl: moduleUrl('/js/pdf-import-review.js'),
  });

  for (const [name, passed] of Object.entries(results)) {
    expect(passed, name).toBe(true);
  }
});

test('PDF import commit rolls back failed storage and retries safely', async ({ page }) => {
  await page.goto('/app', { waitUntil: 'load' });
  await page.waitForSelector('#import-modal-overlay', { state: 'attached' });

  const results = await page.evaluate(async () => {
    const [commit, review, reviewRuntime] = await Promise.all([
      import('/js/pdf-import-commit.js'),
      import('/js/pdf-import-review.js'),
      import('/js/pdf-import-review-runtime.js'),
    ]);
    const { state } = await import('/js/state.js');
    const { saveImportedData } = await import('/js/data.js');
    const outcomes:Record<string,unknown> = {};
    const original = {
      importedData: (JSON.parse as(text:unknown)=>unknown)(JSON.stringify((state.importedData as unknown as PdfFixtureDataReader) || {})),
      currentProfile: state.currentProfile,
      currentView: state.currentView,
      profileSex: state.profileSex,
    };
    const refreshCalls:string[] = [];
    let nudgeCalls = 0;
    const previousCommitDeps = commit.configurePdfImportCommitDeps({
      maybeShowEncryptionNudge: () => { nudgeCalls += 1; },
    });
    const previousReviewRuntime = reviewRuntime.configurePdfImportReviewRuntimeDeps({
      buildSidebar: () => { refreshCalls.push('sidebar'); },
      navigate: route => { refreshCalls.push(`navigate:${route}`); },
      updateHeaderDates: () => { refreshCalls.push('dates'); },
    });
    const clearNotifications = () => document.querySelectorAll<HTMLElement>('.notification-toast').forEach(toast => toast.remove());
    const emptyImportedData = () => ({
      entries: [],
      notes: [],
      supplements: [],
      customMarkers: {},
      markerNotes: {},
      markerValueNotes: {},
      manualValues: {},
      refOverrides: {},
      importSnapshots: [],
    });

    try {
      state.currentProfile = 'pdf-import-commit-retry-coverage';
      state.currentView = 'labs';
      state.profileSex = 'male';
      const failingData = emptyImportedData();
      (state as unknown as {importedData:unknown}).importedData = failingData;
      if (!await saveImportedData()) throw new Error('Could not save synthetic failure fixture');
      const { encryptedGetItem } = await import('/js/crypto.js');
      const storageKey = `labcharts-${state.currentProfile}-imported`;
      const durableBeforeFailure = await encryptedGetItem(storageKey);
      let abortedWrites = 0;
      // Abort the actual durable write; snapshot cloning need not invoke toJSON.
      const originalPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function(value, key) {
        const request = originalPut.call(this, value, key);
        if (key === `labcharts-${state.currentProfile}-imported`) {
          IDBObjectStore.prototype.put = originalPut;
          abortedWrites += 1;
          this.transaction.abort();
        }
        return request;
      };
      (state as unknown as {importedData:unknown}).importedData = failingData;
      review.showImportPreview({
        _importProfileId: state.currentProfile,
        date: '2026-07-20',
        fileName: 'retry-import.pdf',
        testType: 'blood',
        markers: [{
          rawName: 'Glucose',
          value: 5.2,
          unit: 'mmol/L',
          refMin: 4.11,
          refMax: 5.6,
          matched: true,
          mappedKey: 'biochemistry.glucose',
        }],
      });
      const adoptRanges = (document.getElementById('import-adopt-ranges') as HTMLInputElement|null);
      if (adoptRanges) adoptRanges.checked = true;

      try { await commit.confirmImport(); }
      finally { IDBObjectStore.prototype.put = originalPut; }
      outcomes.failedSaveRollsBackAndKeepsPreviewRetryable =
        abortedWrites === 1
        && await encryptedGetItem(storageKey) === durableBeforeFailure
        && (state.importedData as unknown as PdfFixtureDataReader).entries.length === 0
        && (state.importedData as unknown as PdfFixtureDataReader).importSnapshots.length === 0
        && review.getPendingImport()?.fileName === 'retry-import.pdf'
        && (document.getElementById('import-confirm-btn') as HTMLButtonElement|null)?.disabled === false
        && refreshCalls.length === 0
        && nudgeCalls === 0
        && Array.from(document.querySelectorAll<HTMLElement>('.notification-toast.error'))
          .some(toast => toast.textContent.trim() === '✗ Could not save profile data. Check available storage and try again.');

      clearNotifications();
      await commit.confirmImport();
      const retriedEntry = (state.importedData as unknown as PdfFixtureDataReader).entries.find(entry => entry.date === '2026-07-20');
      outcomes.retryCommitsOnceAndClosesPreview =
        retriedEntry?.markers?.['biochemistry.glucose'] === 5.2
        && (state.importedData as unknown as PdfFixtureDataReader).importSnapshots.length === 1
        && !Object.hasOwn((state.importedData as unknown as PdfFixtureDataReader).refOverrides, 'biochemistry.glucose')
        && review.getPendingImport() === null
        && refreshCalls.filter(call => call === 'sidebar').length === 1
        && refreshCalls.includes('dates')
        && refreshCalls.includes('navigate:labs')
        && nudgeCalls === 1
        && Array.from(document.querySelectorAll<HTMLElement>('.notification-toast.success'))
          .some(toast => toast.textContent.includes('Imported 1 markers'));

      clearNotifications();
      (state as unknown as {importedData:unknown}).importedData = {
        ...emptyImportedData(),
        entries: [{
          date: '2026-07-19',
          markers: { 'biochemistry.glucose': 5.1 },
          markerSources: {
            'biochemistry.glucose': { file: 're-review.pdf', at: 100, snapshotId: 'snap-re-review-cleanup' },
          },
        }],
        manualValues: {
          'biochemistry.glucose:2026-07-19': { value: 5.1 },
        },
        importSnapshots: [{
          id: 'snap-re-review-cleanup',
          fileName: 're-review.pdf',
          date: '2026-07-19',
          importedAt: 100,
          markers: [{
            rawName: 'Glucose',
            value: 5.4,
            unit: 'mmol/L',
            matched: true,
            mappedKey: 'biochemistry.glucose',
          }],
        }],
      };
      if (!await saveImportedData()) throw new Error('Could not save synthetic source fixture');
      (commit.openImportReviewFromSnapshot as(id:unknown)=>ReturnType<typeof commit.openImportReviewFromSnapshot>)('snap-re-review-cleanup');
      await commit.confirmImport();
      const reReviewedEntry = (state.importedData as unknown as PdfFixtureDataReader).entries.find(entry => entry.date === '2026-07-19');
      outcomes.reReviewReplacesOldSnapshotEntryWithoutStaleManualData =
        (state.importedData as unknown as PdfFixtureDataReader).entries.length === 1
        && reReviewedEntry?.markers?.['biochemistry.glucose'] === 5.4
        && reReviewedEntry?.markerSources?.['biochemistry.glucose']?.snapshotId === 'snap-re-review-cleanup'
        && (state.importedData as unknown as PdfFixtureDataReader).manualValues['biochemistry.glucose:2026-07-19'] === null
        && (state.importedData as unknown as PdfFixtureDataReader).importSnapshots[0]?.markers?.[0]?.value === 5.4
        && Number.isFinite((state.importedData as unknown as PdfFixtureDataReader).importSnapshots[0]?.importedAt);

      clearNotifications();
      (state as unknown as {importedData:unknown}).importedData = emptyImportedData();
      state.currentProfile = 'pdf-import-current-profile';
      if (!await saveImportedData()) throw new Error('Could not save synthetic import fixture');
      review.showImportPreview({
        _importProfileId: 'pdf-import-previous-profile',
        date: '2026-07-21',
        fileName: 'wrong-profile.pdf',
        markers: [{
          rawName: 'Ferritin',
          value: 70,
          unit: 'µg/L',
          matched: true,
          mappedKey: 'iron.ferritin',
        }],
      });
      await commit.confirmImport();
      outcomes.profileSwapCancelsWithoutMutation = (state.importedData as unknown as PdfFixtureDataReader).entries.length === 0
        && review.getPendingImport() === null
        && Array.from(document.querySelectorAll<HTMLElement>('.notification-toast.error'))
          .some(toast => toast.textContent.includes('Profile changed during import'));

      clearNotifications();
      if (!await saveImportedData()) throw new Error('Could not save synthetic import fixture');
      review.showImportPreview({
        _importProfileId: state.currentProfile,
        date: '2026-07-21',
        fileName: 'fully-excluded.pdf',
        _excludedImportIndices: [0],
        markers: [{
          rawName: 'Unknown marker',
          value: 1,
          unit: null,
          matched: false,
          suggestedKey: 'custom.unknown',
        }],
      });
      await commit.confirmImport();
      outcomes.emptySelectionCancelsWithoutSnapshot = (state.importedData as unknown as PdfFixtureDataReader).entries.length === 0
        && (state.importedData as unknown as PdfFixtureDataReader).importSnapshots.length === 0
        && review.getPendingImport() === null
        && Array.from(document.querySelectorAll<HTMLElement>('.notification-toast.error'))
          .some(toast => toast.textContent.includes('No markers to import'));
    } finally {
      (state as unknown as {importedData:unknown}).importedData = original.importedData;
      state.currentProfile = original.currentProfile;
      state.currentView = original.currentView;
      state.profileSex = original.profileSex;
      commit.configurePdfImportCommitDeps(previousCommitDeps);
      reviewRuntime.configurePdfImportReviewRuntimeDeps(previousReviewRuntime);
      review.closeImportModal();
      clearNotifications();
    }

    return outcomes;
  });

  for (const [name, passed] of Object.entries(results)) {
    expect(passed, name).toBe(true);
  }
});

test('PDF import snapshot deletion restores provenance and rolls back failures', async ({ page }) => {
  await page.goto('/app', { waitUntil: 'load' });
  await page.waitForSelector('#import-modal-overlay', { state: 'attached' });

  const results = await page.evaluate(async () => {
    const [commit, review, reviewRuntime] = await Promise.all([
      import('/js/pdf-import-commit.js'),
      import('/js/pdf-import-review.js'),
      import('/js/pdf-import-review-runtime.js'),
    ]);
    const { state } = await import('/js/state.js');
    const { saveImportedData } = await import('/js/data.js');
    const outcomes:Record<string,unknown> = {};
    const original = {
      importedData: (JSON.parse as(text:unknown)=>unknown)(JSON.stringify((state.importedData as unknown as PdfFixtureDataReader) || {})),
      currentProfile: state.currentProfile,
      currentView: state.currentView,
    };
    const refreshCalls:string[] = [];
    const previousReviewRuntime = reviewRuntime.configurePdfImportReviewRuntimeDeps({
      buildSidebar: () => { refreshCalls.push('sidebar'); },
      navigate: route => { refreshCalls.push(`navigate:${route}`); },
      updateHeaderDates: () => { refreshCalls.push('dates'); },
    });
    const clearNotifications = () => document.querySelectorAll<HTMLElement>('.notification-toast').forEach(toast => toast.remove());

    try {
      state.currentProfile = 'pdf-import-delete-coverage';
      state.currentView = 'labs';
      (state as unknown as {importedData:unknown}).importedData = {
        entries: [{
          date: '2026-07-18',
          markers: {
            'biochemistry.glucose': 5.8,
            'iron.ferritin': 72,
          },
          markerSources: {
            'biochemistry.glucose': { file: 'new.pdf', at: 200, snapshotId: 'snap-new' },
            'iron.ferritin': { file: 'new.pdf', at: 200, snapshotId: 'snap-new' },
          },
        }],
        manualValues: {
          'biochemistry.glucose:2026-07-18': { value: 5.8 },
          'iron.ferritin:2026-07-18': { value: 72 },
          'vitamins.vitaminD:2026-07-18': { value: 110 },
        },
        customMarkers: {},
        importSnapshots: [
          {
            id: 'snap-older',
            fileName: 'older.xlsx',
            date: '2026-07-18',
            importedAt: 50,
            markers: [
              { mappedKey: 'biochemistry.glucose', value: 4.6, unit: 'mmol/L' },
            ],
          },
          {
            id: 'snap-old',
            fileName: 'old.csv',
            date: '2026-07-18',
            importedAt: 100,
            excludedIndices: [0],
            markers: [
              { mappedKey: 'iron.ferritin', value: 65, unit: 'µg/L' },
              { suggestedKey: 'biochemistry.glucose', value: 4.9, unit: 'mmol/L' },
            ],
          },
          {
            id: 'snap-new',
            fileName: 'new.pdf',
            date: '2026-07-18',
            importedAt: 200,
            markers: [
              { mappedKey: 'biochemistry.glucose', value: 5.8, unit: 'mmol/L' },
              { mappedKey: 'iron.ferritin', value: 72, unit: 'µg/L' },
            ],
          },
        ],
      };

      if (!await saveImportedData()) throw new Error('Could not save synthetic deletion fixture');
      outcomes.missingSnapshotIsRejected = await (commit.deleteImportSnapshot as(id:unknown)=>ReturnType<typeof commit.deleteImportSnapshot>)('missing-snapshot') === false
        && Array.from(document.querySelectorAll<HTMLElement>('.notification-toast.error'))
          .some(toast => toast.textContent.includes('Import snapshot not found'));
      clearNotifications();

      const deleted = await (commit.deleteImportSnapshot as(id:unknown)=>ReturnType<typeof commit.deleteImportSnapshot>)('snap-new');
      const restoredEntry = (state.importedData as unknown as PdfFixtureDataReader).entries.find(entry => entry.date === '2026-07-18');
      outcomes.deletionRestoresLatestPriorMarkerProvenance = deleted === true
        && restoredEntry?.markers?.['biochemistry.glucose'] === 4.9
        && restoredEntry?.markerSources?.['biochemistry.glucose']?.snapshotId === 'snap-old'
        && restoredEntry?.markerSources?.['biochemistry.glucose']?.file === 'old.csv'
        && !Object.hasOwn(restoredEntry?.markers || {}, 'iron.ferritin')
        && (state.importedData as unknown as PdfFixtureDataReader).manualValues['biochemistry.glucose:2026-07-18'] === null
        && (state.importedData as unknown as PdfFixtureDataReader).manualValues['iron.ferritin:2026-07-18'] === null
        && Object.hasOwn((state.importedData as unknown as PdfFixtureDataReader).manualValues, 'vitamins.vitaminD:2026-07-18')
        && (state.importedData as unknown as PdfFixtureDataReader).importSnapshots.map(snapshot => snapshot.id).join(',') === 'snap-older,snap-old'
        && (state.importedData as unknown as PdfFixtureDataReader)._deleted?.importSnapshots?.includes('snap-new') === true
        && refreshCalls.includes('navigate:labs');

      if (!await saveImportedData()) throw new Error('Could not save synthetic source fixture');
      (commit.openImportReviewFromSnapshot as(id:unknown)=>ReturnType<typeof commit.openImportReviewFromSnapshot>)('snap-old');
      const pendingReview = review.getPendingImport();
      outcomes.restoredSnapshotCanBeReviewedFromClonedData = pendingReview?._reReviewSnapshotId === 'snap-old'
        && pendingReview._excludedImportIndices?.[0] === 0
        && pendingReview.markers?.[1]?.suggestedKey === 'biochemistry.glucose'
        && pendingReview.markers[1] !== (state.importedData as unknown as PdfFixtureDataReader).importSnapshots.find(snapshot => snapshot.id === 'snap-old')?.markers![1];
      review.closeImportModal();

      (state as unknown as {importedData:unknown}).importedData = {
        entries: [{
          date: '2026-07-19',
          markers: { 'proteins.hsCRP': 0.8 },
          markerSources: { 'proteins.hsCRP': { file: 'only.pdf', at: 300, snapshotId: 'snap-only' } },
        }],
        manualValues: {},
        customMarkers: {},
        importSnapshots: [{
          id: 'snap-only',
          fileName: 'only.pdf',
          date: '2026-07-19',
          importedAt: 300,
          markers: [{ mappedKey: 'proteins.hsCRP', value: 0.8, unit: 'mg/L' }],
        }],
      };
      if (!await saveImportedData()) throw new Error('Could not save synthetic deletion fixture');
      outcomes.lastMarkerDeletionRemovesAndTombstonesEntry = await (commit.deleteImportSnapshot as(id:unknown)=>ReturnType<typeof commit.deleteImportSnapshot>)('snap-only') === true
        && (state.importedData as unknown as PdfFixtureDataReader).entries.length === 0
        && Object.values(state.importedData.labPanelTombstones || {}).some(clock => clock.deletedAt > clock.restoredAt)
        && !(state.importedData as unknown as PdfFixtureDataReader)._deleted?.entries?.includes('2026-07-19')
        && (state.importedData as unknown as PdfFixtureDataReader)._deleted?.importSnapshots?.includes('snap-only') === true;

      const failingData = {
        entries: [{
          date: '2026-07-17',
          markers: { 'iron.ferritin': 88 },
          markerSources: { 'iron.ferritin': { file: 'retry-delete.pdf', at: 400, snapshotId: 'snap-delete-retry' } },
        }],
        manualValues: { 'iron.ferritin:2026-07-17': { value: 88 } },
        customMarkers: {},
        importSnapshots: [{
          id: 'snap-delete-retry',
          fileName: 'retry-delete.pdf',
          date: '2026-07-17',
          importedAt: 400,
          markers: [{ mappedKey: 'iron.ferritin', value: 88, unit: 'µg/L' }],
        }],
      };
      (state as unknown as {importedData:unknown}).importedData = failingData;
      if (!await saveImportedData()) throw new Error('Could not save synthetic failure fixture');
      const { encryptedGetItem } = await import('/js/crypto.js');
      const storageKey = `labcharts-${state.currentProfile}-imported`;
      const durableBeforeFailure = await encryptedGetItem(storageKey);
      let abortedWrites = 0;
      // Abort the actual durable write; snapshot cloning need not invoke toJSON.
      const originalPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function(value, key) {
        const request = originalPut.call(this, value, key);
        if (key === `labcharts-${state.currentProfile}-imported`) {
          IDBObjectStore.prototype.put = originalPut;
          abortedWrites += 1;
          this.transaction.abort();
        }
        return request;
      };
      (state as unknown as {importedData:unknown}).importedData = failingData;
      let failedDelete;
      try { failedDelete = await (commit.deleteImportSnapshot as(id:unknown)=>ReturnType<typeof commit.deleteImportSnapshot>)('snap-delete-retry'); }
      finally { IDBObjectStore.prototype.put = originalPut; }
      outcomes.failedDeletionRestoresMarkersAndSnapshot = failedDelete === false
        && abortedWrites === 1
        && await encryptedGetItem(storageKey) === durableBeforeFailure
        && (state.importedData as unknown as PdfFixtureDataReader).entries[0]?.markers?.['iron.ferritin'] === 88
        && (state.importedData as unknown as PdfFixtureDataReader).entries[0]?.markerSources?.['iron.ferritin']?.snapshotId === 'snap-delete-retry'
        && (state.importedData as unknown as PdfFixtureDataReader).importSnapshots[0]?.id === 'snap-delete-retry'
        && (state.importedData as unknown as PdfFixtureDataReader).manualValues['iron.ferritin:2026-07-17']?.value === 88;
      outcomes.deletionRetrySucceedsAfterRollback = await (commit.deleteImportSnapshot as(id:unknown)=>ReturnType<typeof commit.deleteImportSnapshot>)('snap-delete-retry') === true
        && (state.importedData as unknown as PdfFixtureDataReader).entries.length === 0
        && (state.importedData as unknown as PdfFixtureDataReader).importSnapshots.length === 0;

      clearNotifications();
      if (!await saveImportedData()) throw new Error('Could not save synthetic source fixture');
      (commit.openImportReviewFromSnapshot as(id:unknown)=>ReturnType<typeof commit.openImportReviewFromSnapshot>)('missing-review');
      (state.importedData as unknown as PdfFixtureDataReader).importSnapshots.push({ id: 'empty-review', date: '2026-07-16', markers: [] });
      if (!await saveImportedData()) throw new Error('Could not save synthetic source fixture');
      (commit.openImportReviewFromSnapshot as(id:unknown)=>ReturnType<typeof commit.openImportReviewFromSnapshot>)('empty-review');
      const errors = Array.from(document.querySelectorAll<HTMLElement>('.notification-toast.error')).map(toast => toast.textContent);
      outcomes.reviewErrorsAreActionable = errors.some(text => text.includes('Import snapshot not found'))
        && errors.some(text => text.includes('no saved marker review data'));
    } finally {
      (state as unknown as {importedData:unknown}).importedData = original.importedData;
      state.currentProfile = original.currentProfile;
      state.currentView = original.currentView;
      reviewRuntime.configurePdfImportReviewRuntimeDeps(previousReviewRuntime);
      review.closeImportModal();
      clearNotifications();
    }

    return outcomes;
  });

  for (const [name, passed] of Object.entries(results)) {
    expect(passed, name).toBe(true);
  }
});

test('PDF import preflight covers model mismatch and unsupported lab dialogs', async ({ page }) => {
  await page.goto('/app', { waitUntil: 'load' });
  await page.waitForSelector('.header-import-btn', { state: 'attached' });

  const results = await page.evaluate(async ({ preflightUrl }) => {
    const preflight = (await import(preflightUrl) as unknown) as Pick<typeof import('../../js/pdf-import-preflight.js'),"runPreflightChecks"|"normalizeImportModelId">;
    const { state } = await import('/js/state.js');
    const outcomes:Record<string,unknown> = {};
    const originalEntries = Array.isArray((state.importedData as unknown as PdfFixtureDataReader)?.entries)
      ? (JSON.parse as(text:unknown)=>unknown)(JSON.stringify((state.importedData as unknown as PdfFixtureDataReader).entries))
      : undefined;
    const savedStorage:Record<string,string|null|undefined> = {};
    const storageKeys = [
      'labcharts-ai-provider',
      'labcharts-ai-paused',
      'labcharts-ollama-model',
    ];
    const originalFetch = window.fetch;
    const waitFor = async <T,>(predicate:()=>T) => {
      for (let i = 0; i < 80; i += 1) {
        const value = predicate();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      return null;
    };

    try {
      for (const key of storageKeys) savedStorage[key] = localStorage.getItem(key);
      (state as unknown as {importedData:unknown}).importedData ||= {};
      localStorage.setItem('labcharts-ai-provider', 'ollama');
      localStorage.setItem('labcharts-ai-paused', 'false');
      localStorage.setItem('labcharts-ollama-model', 'llama-current');

      (state.importedData as unknown as {entries?:unknown}).entries = [{
        date: '2026-05-20',
        importedWith: { provider: 'ollama', modelId: 'llama-previous' },
      }];
      const continuePromise = preflight.runPreflightChecks('OmegaQuant fatty acid report', 'omegaquant.pdf');
      const continueButton = await waitFor(() => document.getElementById('confirm-continue'));
      if (!continueButton) throw new Error('model-mismatch confirm-continue not found');
      outcomes.modelMismatchDialogShowsBothModels = document.getElementById('confirm-dialog-overlay')?.textContent.includes('llama-previous') === true
        && document.getElementById('confirm-dialog-overlay')?.textContent.includes('llama-current') === true;
      continueButton.click();
      outcomes.modelMismatchContinueKeepsCurrentModel = await continuePromise === true
        && localStorage.getItem('labcharts-ollama-model') === 'llama-current';

      const switchPromise = preflight.runPreflightChecks('OmegaQuant fatty acid report', 'omegaquant.pdf');
      const switchButton = await waitFor(() => document.getElementById('confirm-switch'));
      if (!switchButton) throw new Error('model-mismatch confirm-switch not found');
      switchButton.click();
      outcomes.modelMismatchSwitchRestoresPreviousModel = await switchPromise === true
        && localStorage.getItem('labcharts-ollama-model') === 'llama-previous';

      (state.importedData as unknown as {entries?:unknown}).entries = [];
      localStorage.setItem('labcharts-ollama-model', 'llama-current');
      let fetchCalls = 0;
      window.fetch = async (url, options = {}) => {
        const href = typeof url === 'string' ? url : (url as {url?:string}|undefined)?.url || '';
        if (options.method !== 'POST') {
          if (href.endsWith('/v1/models')) return new Response(JSON.stringify({ data: [{ id: 'llama-current' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
          return new Response(JSON.stringify({ error: 'unsupported' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
        }
        fetchCalls += 1;
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: '{"testType":"comprehensive","labName":"Diagnostic Solutions"}',
            },
            finish_reason: 'stop',
          }],
          usage: { prompt_tokens: 12, completion_tokens: 6 },
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      };

      const unsupportedCancelPromise = preflight.runPreflightChecks('unknown specialty report text', 'unknown.pdf');
      const unsupportedCancel = await waitFor(() => {
        const overlay = document.getElementById('confirm-dialog-overlay');
        return overlay?.classList.contains('show') === true
          && overlay.textContent.includes('Diagnostic Solutions (comprehensive)')
          && document.getElementById('confirm-cancel');
      });
      if (!unsupportedCancel) throw new Error('unsupported-lab confirm-cancel not found');
      outcomes.unsupportedLabDialogUsesClassifiedLabel = fetchCalls === 1
        && document.getElementById('confirm-dialog-overlay')?.textContent.includes('Diagnostic Solutions (comprehensive)') === true;
      unsupportedCancel.click();
      outcomes.unsupportedLabCancelStopsImport = await unsupportedCancelPromise === false;

      const unsupportedProceedPromise = preflight.runPreflightChecks('unknown specialty report text', 'unknown.pdf');
      const unsupportedProceed = await waitFor(() => {
        const overlay = document.getElementById('confirm-dialog-overlay');
        return overlay?.classList.contains('show') === true
          && overlay.textContent.includes('Diagnostic Solutions (comprehensive)')
          && document.getElementById('confirm-ok');
      });
      if (!unsupportedProceed) throw new Error('unsupported-lab confirm-ok not found');
      unsupportedProceed.click();
      outcomes.unsupportedLabCanProceed = await unsupportedProceedPromise === true
        && fetchCalls === 2;
    } finally {
      if (originalEntries === undefined) delete (state.importedData as unknown as {entries?:unknown}).entries;
      else (state.importedData as unknown as {entries?:unknown}).entries = originalEntries;
      for (const key of storageKeys) {
        if (savedStorage[key] == null) localStorage.removeItem(key);
        else localStorage.setItem(key, savedStorage[key]);
      }
      window.fetch = originalFetch;
      document.getElementById('confirm-dialog-overlay')?.classList.remove('show');
    }

    return outcomes;
  }, {
    preflightUrl: moduleUrl('/js/pdf-import-preflight.js'),
  });

  for (const [name, passed] of Object.entries(results)) {
    expect(passed, name).toBe(true);
  }
});

test('PDF import preflight covers duplicate prompts, cancellation, and supported classifications', async ({ page }) => {
  await page.goto('/app', { waitUntil: 'load' });
  await page.waitForSelector('.header-import-btn', { state: 'attached' });

  const results = await page.evaluate(async ({ preflightUrl, utilsUrl }) => {
    const [preflight, utils] = await Promise.all([
      (import(preflightUrl) as Promise<unknown>) as Promise<Pick<typeof import('../../js/pdf-import-preflight.js'),"runPreflightChecks"|"normalizeImportModelId">>,
      (import(utilsUrl) as Promise<unknown>) as Promise<Pick<typeof import('../../js/utils.js'),"hashString">>,
    ]);
    const { state } = await import('/js/state.js');
    const outcomes:Record<string,unknown> = {};
    const originals = {
      importedData: (JSON.parse as(text:unknown)=>unknown)(JSON.stringify((state.importedData as unknown as PdfFixtureDataReader) || {})),
      fetch: window.fetch,
    };
    const savedStorage:Record<string,string|null|undefined> = {};
    const storageKeys = [
      'labcharts-ai-provider',
      'labcharts-ai-paused',
      'labcharts-ollama-model',
      'labcharts-openrouter-model',
      'labcharts-venice-model',
      'labcharts-routstr-model',
      'labcharts-ppq-model',
      'labcharts-custom-model',
    ];
    const waitForButton = async (id:string) => {
      for (let i = 0; i < 80; i += 1) {
        const button = document.getElementById(id);
        const overlay = document.getElementById('confirm-dialog-overlay');
        if (button && overlay?.classList.contains('show')) return button;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw new Error(`${id} not found`);
    };

    try {
      for (const key of storageKeys) savedStorage[key] = localStorage.getItem(key);
      (state as unknown as {importedData:unknown}).importedData = { ...(state.importedData as unknown as PdfFixtureDataReader), entries: [] };
      localStorage.setItem('labcharts-ai-provider', 'ollama');
      localStorage.setItem('labcharts-ai-paused', 'false');
      localStorage.setItem('labcharts-ollama-model', 'llama-current');

      outcomes.modelNormalizationMatchesAcrossProviders = preflight.normalizeImportModelId('anthropic/claude-sonnet-4.6-20260201') === 'claude-sonnet-4-6'
        && preflight.normalizeImportModelId('claude.sonnet.4.6') === 'claude-sonnet-4-6';

      const duplicateText = 'OmegaQuant Complete fatty acid report with EPA DHA';
      (state.importedData as unknown as {entries?:unknown}).entries = [{
        date: '2026-06-01',
        importHash: utils.hashString(duplicateText),
      }];
      const duplicateCancelPromise = preflight.runPreflightChecks(duplicateText, 'omegaquant.pdf');
      const duplicateCancel = await waitForButton('confirm-cancel');
      outcomes.duplicateDialogShowsImportedDate = document.getElementById('confirm-dialog-overlay')?.textContent.includes('Jun 1, 2026') === true;
      duplicateCancel.click();
      outcomes.duplicateCancelStopsImport = await duplicateCancelPromise === false;

      const duplicateEscapePromise = preflight.runPreflightChecks(duplicateText, 'omegaquant.pdf');
      await waitForButton('confirm-cancel');
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      outcomes.duplicateEscapeCancelsImport = await duplicateEscapePromise === false
        && document.getElementById('confirm-dialog-overlay')?.classList.contains('show') === false;

      const duplicateProceedPromise = preflight.runPreflightChecks(duplicateText, 'omegaquant.pdf');
      const duplicateProceed = await waitForButton('confirm-ok');
      duplicateProceed.click();
      outcomes.duplicateProceedContinuesImport = await duplicateProceedPromise === true;

      (state.importedData as unknown as {entries?:unknown}).entries = [{
        date: '2026-05-20',
        importedWith: { provider: 'ollama', modelId: 'llama-previous' },
      }];
      localStorage.setItem('labcharts-ai-provider', 'ollama');
      localStorage.setItem('labcharts-ollama-model', 'llama-current');
      const mismatchCancelPromise = preflight.runPreflightChecks(duplicateText, 'omegaquant.pdf');
      const mismatchCancel = await waitForButton('confirm-cancel');
      mismatchCancel.click();
      outcomes.modelMismatchCancelStopsImport = await mismatchCancelPromise === false
        && localStorage.getItem('labcharts-ollama-model') === 'llama-current';

      (state.importedData as unknown as {entries?:unknown}).entries = [{
        date: '2026-05-21',
        importedWith: { provider: 'openrouter', modelId: 'anthropic/claude-sonnet-4.6' },
      }];
      localStorage.setItem('labcharts-ai-provider', 'ollama');
      localStorage.setItem('labcharts-ollama-model', 'llama-current');
      localStorage.setItem('labcharts-openrouter-model', 'anthropic/claude-opus-4.7');
      const switchProviderPromise = preflight.runPreflightChecks(duplicateText, 'omegaquant.pdf');
      const switchProvider = await waitForButton('confirm-switch');
      switchProvider.click();
      outcomes.modelMismatchSwitchCanRestorePreviousProvider = await switchProviderPromise === true
        && localStorage.getItem('labcharts-ai-provider') === 'openrouter'
        && localStorage.getItem('labcharts-openrouter-model') === 'anthropic/claude-sonnet-4.6';

      (state.importedData as unknown as {entries?:unknown}).entries = [];
      localStorage.setItem('labcharts-ai-provider', 'ollama');
      localStorage.setItem('labcharts-ollama-model', 'llama-current');
      const classificationResponses = [
        '{"testType":"blood"}',
        '{"testType":"OAT"}',
        'not JSON',
      ];
      let fetchCalls = 0;
      window.fetch = async (url, options = {}) => {
        const href = typeof url === 'string' ? url : (url as {url?:string}|undefined)?.url || '';
        if (options.method !== 'POST') {
          if (href.endsWith('/v1/models')) return new Response(JSON.stringify({ data: [{ id: 'llama-current' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
          return new Response(JSON.stringify({ error: 'unsupported' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
        }
        fetchCalls += 1;
        const content = classificationResponses.shift();
        return new Response(JSON.stringify({
          choices: [{
            message: { content },
            finish_reason: 'stop',
          }],
          usage: { prompt_tokens: 10, completion_tokens: 4 },
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      };

      outcomes.bloodClassificationSkipsUnsupportedDialog = await preflight.runPreflightChecks('plain mystery report text', 'mystery.pdf') === true
        && fetchCalls === 1
        && document.getElementById('confirm-dialog-overlay')?.classList.contains('show') === false;
      outcomes.adapterClassificationSkipsUnsupportedDialog = await preflight.runPreflightChecks('specialty urine metabolite report text', 'specialty.pdf') === true
        && fetchCalls === 2
        && document.getElementById('confirm-dialog-overlay')?.classList.contains('show') === false;
      outcomes.invalidClassificationResponseFailsOpen = await preflight.runPreflightChecks('unclassified report text', 'unclassified.pdf') === true
        && fetchCalls === 3
        && document.getElementById('confirm-dialog-overlay')?.classList.contains('show') === false;
    } finally {
      (state as unknown as {importedData:unknown}).importedData = originals.importedData;
      window.fetch = originals.fetch;
      for (const key of storageKeys) {
        if (savedStorage[key] == null) localStorage.removeItem(key);
        else localStorage.setItem(key, savedStorage[key]);
      }
      document.getElementById('confirm-dialog-overlay')?.classList.remove('show');
    }

    return outcomes;
  }, {
    preflightUrl: moduleUrl('/js/pdf-import-preflight.js'),
    utilsUrl: moduleUrl('/js/utils.js'),
  });

  for (const [name, passed] of Object.entries(results)) {
    expect(passed, name).toBe(true);
  }
});

test('PDF import covers extraction errors drop zone setup and batch retry', async ({ page }) => {
  await page.goto('/app', { waitUntil: 'load' });
  await page.waitForSelector('#drop-zone', { state: 'attached' });

  const results = await page.evaluate(async ({ pdfImportUrl }) => {
    const pdfImport = (await import(pdfImportUrl) as unknown) as Pick<typeof import('../../js/pdf-import.js'),"configurePdfImportDeps"|"showAINeededDialog"|"tryParseJSON"|"assessTextQuality"|"classifyImportFiles"|"isPdfByMagic"|"parseLabPDFWithAI"|"parseLabPDFWithAIImages"|"handlePDFFile"|"handleTextFile"|"extractXLSXText"|"handleImageFile"|"hideImportProgress"|"confirmImport"|"deleteImportSnapshot"|"openImportReviewFromSnapshot"|"extractPDFText"|"extractPDFImages"|"setupDropZone"|"handleBatchPDFs">;
    const outcomes:Record<string,unknown> = {};
    const dropZone = document.getElementById('drop-zone');
    const pdfInput = (document.getElementById('pdf-input') as HTMLInputElement|null);
    const original = {
      pdfInputClick: pdfInput?.click,
      setTimeout: window.setTimeout,
      aiProvider: localStorage.getItem('labcharts-ai-provider'),
      aiPaused: localStorage.getItem('labcharts-ai-paused'),
      ollamaModel: localStorage.getItem('labcharts-ollama-model'),
      ollamaPiiEnabled: localStorage.getItem('labcharts-ollama-pii-enabled'),
      piiReview: localStorage.getItem('labcharts-pii-review'),
    };
    const waitFor = async <T,>(predicate:()=>T, label:string) => {
      for (let i = 0; i < 80; i += 1) {
        const value = predicate();
        if (value) return value;
        await new Promise(resolve => original.setTimeout.call(window, resolve, 25));
      }
      throw new Error(`Timed out waiting for ${label}`);
    };
    const setOrRemove = (key:string, value:string|null|undefined) => {
      if (value == null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    };
    const notificationsText = () => Array.from(document.querySelectorAll<HTMLElement>('.notification-toast'))
      .map(toast => toast.textContent || '')
      .join('\n');

    try {
      const invalidPdf = new File(['this is not a PDF'], 'broken.pdf', { type: 'application/pdf' });
      let textError = '';
      try {
        await pdfImport.extractPDFText(invalidPdf);
      } catch (err) {
        textError = String((err as {message?:unknown}|null|undefined)?.message || err);
      }
      let imageError = '';
      try {
        await pdfImport.extractPDFImages(invalidPdf, 1);
      } catch (err) {
        imageError = String((err as {message?:unknown}|null|undefined)?.message || err);
      }

      const fallbackPdf = new File(['also not a PDF'], 'fallback.pdf', { type: 'application/pdf' });
      Object.defineProperty(fallbackPdf, 'arrayBuffer', {
        value: () => Promise.reject(new Error('forced arrayBuffer failure')),
      });
      let fallbackError = '';
      try {
        await pdfImport.extractPDFText(fallbackPdf);
      } catch (err) {
        fallbackError = String((err as {message?:unknown}|null|undefined)?.message || err);
      }
      outcomes.invalidPdfExtractionAndFileReaderFallbackRejectThroughPdfLoader = textError.length > 0
        && imageError.length > 0
        && fallbackError.length > 0
        && !fallbackError.includes('forced arrayBuffer failure');

      await pdfImport.handlePDFFile(invalidPdf);
      await waitFor(() => notificationsText().includes('Error parsing PDF:'), 'PDF parsing error notification');
      outcomes.handlePDFFileFormatsParsingErrorNotification = notificationsText().includes('Error parsing PDF:')
        && notificationsText().includes('Invalid PDF');

      let inputClicks = 0;
      if (!dropZone || !pdfInput) throw new Error('Expected drop zone and PDF input to exist.');
      pdfInput.click = () => { inputClicks += 1; };
      pdfImport.setupDropZone();
      dropZone.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      outcomes.setupDropZoneClickRoutesToPdfInput = inputClicks >= 1;

      const fileDrag = new DataTransfer();
      fileDrag.items.add(invalidPdf);
      dropZone.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: fileDrag }));
      const dragClassAdded = dropZone.classList.contains('drag-over');
      dropZone.dispatchEvent(new DragEvent('dragleave', { bubbles: true, cancelable: true }));
      outcomes.setupDropZoneDragEventsToggleClass = dragClassAdded
        && !dropZone.classList.contains('drag-over');

      const unsupportedTransfer = new DataTransfer();
      unsupportedTransfer.items.add(new File(['binary'], 'unsupported.bin', { type: 'application/octet-stream' }));
      dropZone.dispatchEvent(new DragEvent('drop', {
        bubbles: true,
        cancelable: true,
        dataTransfer: unsupportedTransfer,
      }));
      await waitFor(() => notificationsText().includes('Unsupported file type'), 'unsupported drop notification');
      outcomes.dropUnsupportedFileShowsNotification = notificationsText().includes('Unsupported file type');

      localStorage.setItem('labcharts-ai-provider', 'ollama');
      localStorage.setItem('labcharts-ai-paused', 'false');
      localStorage.setItem('labcharts-ollama-model', 'coverage-batch-model');
      localStorage.setItem('labcharts-ollama-pii-enabled', 'false');
      localStorage.setItem('labcharts-pii-review', 'false');
      const immediateDelays:number[] = [];
      (window as unknown as {setTimeout:unknown}).setTimeout = (callback:unknown, delay:number|undefined, ...args:unknown[]) => {
        if (delay === 5000) {
          immediateDelays.push(delay);
          return original.setTimeout.call(window, () => (callback as(...args:unknown[])=>unknown)(...args), 0);
        }
        return (original.setTimeout as(callback:unknown,delay:number|undefined,...args:unknown[])=>unknown).call(window, callback, delay, ...args);
      };
      await pdfImport.handleBatchPDFs([invalidPdf]);
      await waitFor(() => notificationsText().includes('Batch import complete'), 'batch completion notification');
      outcomes.batchInvalidPdfRetriesOnceAndCompletes = immediateDelays.includes(5000)
        && notificationsText().includes('Retrying 1 failed file')
        && notificationsText().includes('Batch import complete: 1 failed');
    } finally {
      window.setTimeout = original.setTimeout;
      if (pdfInput && original.pdfInputClick) pdfInput.click = original.pdfInputClick;
      setOrRemove('labcharts-ai-provider', original.aiProvider);
      setOrRemove('labcharts-ai-paused', original.aiPaused);
      setOrRemove('labcharts-ollama-model', original.ollamaModel);
      setOrRemove('labcharts-ollama-pii-enabled', original.ollamaPiiEnabled);
      setOrRemove('labcharts-pii-review', original.piiReview);
      document.getElementById('confirm-dialog-overlay')?.classList.remove('show');
      document.getElementById('ai-needed-overlay')?.classList.remove('show');
      pdfImport.hideImportProgress('cancel');
    }

    return outcomes;
  }, {
    pdfImportUrl: moduleUrl('/js/pdf-import.js'),
  });

  for (const [name, passed] of Object.entries(results)) {
    expect(passed, name).toBe(true);
  }
});
