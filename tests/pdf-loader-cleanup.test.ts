// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

const pdfState = vi.hoisted(() => ({
  getDocument: vi.fn(),
}));

const pdfJsMock = vi.hoisted(() => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: (...args: unknown[]) => pdfState.getDocument(...args),
}));

vi.mock('/vendor/pdf.min.mjs', () => ({
  default: pdfJsMock,
  ...pdfJsMock,
}));

import { extractPDFText } from '../js/pdfjs-loader.js';
import { extractPDFImages } from '../js/pdf-import-file-utils.js';

afterEach(() => {
  pdfState.getDocument.mockReset();
  vi.restoreAllMocks();
});

describe('P1 #4, P1 #5c & P2 #11: PDF.js strict sorting, page truncation notice, tall canvas cap, and cleanup', () => {
  it('uses strict weak ordering in extractPDFText and calls pdf.destroy() in finally', async () => {
    const destroy = vi.fn(async () => {});
    pdfState.getDocument.mockReturnValue({
      promise: Promise.resolve({
        numPages: 1,
        getPage: async () => ({
          getTextContent: async () => ({
            items: [
              // Overlapping y-values (104, 102, 100) that previously violated transitivity
              { str: 'Col2', transform: [1, 0, 0, 1, 200, 102] },
              { str: 'Col1', transform: [1, 0, 0, 1, 50, 104] },
              { str: 'NextRow', transform: [1, 0, 0, 1, 50, 80] },
              { str: 'Col3', transform: [1, 0, 0, 1, 350, 102] },
            ],
          }),
        }),
        destroy,
      }),
    });

    const file = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'lab.pdf', { type: 'application/pdf' });
    const text = await extractPDFText(file);
    expect(text).toContain('=== Page 1 ===');
    expect(text).toContain('Col1  Col2  Col3');
    expect(text).toContain('NextRow');
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('caps tall-page canvas height, notifies when pages > maxPages, clears canvas, and destroys pdf', async () => {
    const destroy = vi.fn(async () => {});
    const createdCanvases: Array<{ width: number; height: number; maxWidth: number; maxHeight: number }> = [];
    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
      if (tag !== 'canvas') return origCreateElement(tag);
      const record = { width: 0, height: 0, maxWidth: 0, maxHeight: 0 };
      createdCanvases.push(record);
      return {
        get width() { return record.width; },
        set width(v: number) { record.width = v; if (v > record.maxWidth) record.maxWidth = v; },
        get height() { return record.height; },
        set height(v: number) { record.height = v; if (v > record.maxHeight) record.maxHeight = v; },
        getContext: () => ({}),
        toDataURL: () => 'data:image/jpeg;base64,QUJD',
      } as unknown as HTMLCanvasElement;
    }) as typeof document.createElement);

    pdfState.getDocument.mockReturnValue({
      promise: Promise.resolve({
        numPages: 12,
        getPage: async () => ({
          getViewport: ({ scale }: { scale: number }) => ({ width: 500 * (scale / 2), height: 4000 * (scale / 2) }),
          render: () => ({ promise: Promise.resolve() }),
        }),
        destroy,
      }),
    });

    const onPagesTruncated = vi.fn();
    const file = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'long-scan.pdf', { type: 'application/pdf' });
    const images = await extractPDFImages(file, 8, { onPagesTruncated });
    expect(images).toHaveLength(8);
    expect(onPagesTruncated).toHaveBeenCalledWith(8, 12);
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(createdCanvases).toHaveLength(8);
    for (const c of createdCanvases) {
      expect(c.maxHeight).toBeLessThanOrEqual(2048);
      expect(c.maxWidth).toBeLessThanOrEqual(2048);
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
  });
});
