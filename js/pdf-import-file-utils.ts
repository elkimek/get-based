// pdf-import-file-utils.js - PDF extraction, image rendering, and file classification helpers.

import { getPdfDocument, readFileArrayBuffer } from './pdfjs-loader.js';
export { extractPDFText, extractPDFTextFacade } from './pdfjs-loader.js';
import { isXlsxFile } from './pdf-import-spreadsheet.js';

export interface ImportedPDFImage { base64: string; mediaType: 'image/jpeg'; page: number }

export interface ImportFileClassifierDeps {
  isDNAFile?: (file: File) => boolean; isDNAFileByContent?: (file: File) => Promise<boolean>;
  isCycleImportFile?: (file: File) => Promise<boolean>;
}

// Some browsers / OS file managers (e.g. OCRFeeder on Linux) export PDFs
// with no extension and no MIME hint. Sniff the %PDF magic bytes so
// extension-less files don't fall through to the unsupported branch.
export async function isPdfByMagic(file: File) {
  try {
    const buf = await file.slice(0, 4).arrayBuffer();
    const b = new Uint8Array(buf);
    return b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;
  } catch { return false; }
}

// Shared classifier for both drop-zone and file-input paths. Returns
// { jsonFiles, pdfFiles, imageFiles, dnaFiles, textFiles, cycleFiles, unsupportedCount }.
// The PDF bucket includes magic-byte hits, so extension-less PDFs are
// routed to the import pipeline instead of silently rejected.
export async function classifyImportFiles(files: File[] | FileList | null | undefined, deps: ImportFileClassifierDeps = {}) {
  const fileList = Array.from(files || []);
  const jsonCandidates = fileList.filter(f => /\.json$/i.test(f.name) || f.type === 'application/json');
  const jsonFiles: File[] = [];
  const cycleFiles: File[] = [];
  for (const file of jsonCandidates) {
    if (deps.isCycleImportFile && await deps.isCycleImportFile(file)) cycleFiles.push(file);
    else jsonFiles.push(file);
  }
  const pdfFiles = fileList.filter(f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  const imageFiles = fileList.filter(f => /\.(jpe?g|png|webp)$/i.test(f.name) || f.type?.startsWith('image/'));
  const dnaFiles = fileList.filter(f => !jsonCandidates.includes(f) && !pdfFiles.includes(f) && !imageFiles.includes(f)
    && deps.isDNAFile && deps.isDNAFile(f));
  const textFiles: File[] = [];
  const unmatched = fileList.filter(f => !jsonCandidates.includes(f) && !pdfFiles.includes(f) && !imageFiles.includes(f) && !dnaFiles.includes(f));
  for (const f of unmatched) {
    if (/\.(txt|csv)$/i.test(f.name)) {
      if (deps.isDNAFileByContent && await deps.isDNAFileByContent(f)) dnaFiles.push(f);
      else if (deps.isCycleImportFile && await deps.isCycleImportFile(f)) cycleFiles.push(f);
      else textFiles.push(f);
    } else if (isXlsxFile(f)) {
      textFiles.push(f);
    } else if (/\.(xml|zip)$/i.test(f.name) || ['application/xml', 'text/xml', 'application/zip', 'application/x-zip-compressed'].includes(f.type || '')) {
      cycleFiles.push(f);
    } else if (deps.isCycleImportFile && await deps.isCycleImportFile(f)) {
      cycleFiles.push(f);
    } else if (await isPdfByMagic(f)) {
      pdfFiles.push(f);
    }
  }
  const unsupportedCount = fileList.length - jsonFiles.length - pdfFiles.length - imageFiles.length - dnaFiles.length - textFiles.length - cycleFiles.length;
  return { jsonFiles, pdfFiles, imageFiles, dnaFiles, textFiles, cycleFiles, unsupportedCount };
}

export function assessTextQuality(text: string | null | undefined) {
  if (!text || !text.trim()) return 'empty';
  const words = text.trim().split(/\s+/);
  if (words.length < 30) return 'poor';
  // Check for high ratio of non-alpha characters (garbled OCR, encoding junk)
  const alphaChars = text.replace(/[^a-zA-Z\u00C0-\u024F\u0400-\u04FF]/g, '').length;
  const totalChars = text.replace(/\s/g, '').length;
  if (totalChars > 0 && alphaChars / totalChars < 0.15) return 'poor';
  return 'good';
}

export interface ExtractPDFImagesOptions {
  onPagesTruncated?: (renderedPages: number, totalPages: number) => void;
}

const MAX_RENDER_CANVAS_DIM = 2048;

export async function extractPDFImages(file: File, maxPages = 8, options: ExtractPDFImagesOptions = {}) {
  const arrayBuffer = await readFileArrayBuffer(file);
  const pdf = await getPdfDocument({ data: arrayBuffer });
  const images: ImportedPDFImage[] = [];
  try {
    const totalPages = pdf.numPages;
    const pages = Math.min(totalPages, maxPages);
    if (totalPages > maxPages) options.onPagesTruncated?.(pages, totalPages);
    for (let i = 1; i <= pages; i++) {
      const page = await pdf.getPage(i);
      const viewport = page.getViewport({ scale: 2.0 }); // 2x for fine print
      const maxSide = Math.max(viewport.width || 1, viewport.height || 1);
      const scaleFactor = Math.min(1, MAX_RENDER_CANVAS_DIM / maxSide);
      const canvas = document.createElement('canvas');
      try {
        canvas.width = Math.max(1, Math.round(viewport.width * scaleFactor));
        canvas.height = Math.max(1, Math.round(viewport.height * scaleFactor));
        const ctx = canvas.getContext('2d');
        if (!ctx) continue;
        await page.render({ canvasContext: ctx, viewport: page.getViewport({ scale: 2.0 * scaleFactor }) }).promise;
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        const base64 = dataUrl.split(',')[1]!;
        images.push({ base64, mediaType: 'image/jpeg', page: i });
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    }
  } finally {
    await pdf.destroy?.();
  }
  return images;
}

function outputMediaTypeForImageFile(file: Pick<File, 'name' | 'type'>) {
  if (file.type === 'image/png' || /\.png$/i.test(file.name)) return 'image/png';
  if (file.type === 'image/webp' || /\.webp$/i.test(file.name)) return 'image/webp';
  return 'image/jpeg';
}

/**
 * Re-encodes an uploaded image through a canvas so EXIF, GPS, XMP, IPTC, and
 * embedded thumbnails are stripped before the image is sent to a vision model.
 */
export async function reencodeImageFileWithoutMetadata(file: File): Promise<{ base64: string; mediaType: string }> {
  const targetMediaType = outputMediaTypeForImageFile(file);
  let bitmap: ImageBitmap | null = null;
  let objectUrl: string | null = null;
  let drawSource: CanvasImageSource;
  let sourceWidth = 0;
  let sourceHeight = 0;
  const canvas = document.createElement('canvas');
  try {
    if (typeof createImageBitmap === 'function') {
      bitmap = await createImageBitmap(file);
      drawSource = bitmap;
      sourceWidth = bitmap.width;
      sourceHeight = bitmap.height;
    } else {
      objectUrl = URL.createObjectURL(file);
      const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Could not decode image file'));
        img.src = objectUrl!;
      });
      drawSource = image;
      sourceWidth = image.naturalWidth || image.width;
      sourceHeight = image.naturalHeight || image.height;
    }
    if (!(sourceWidth > 0 && sourceHeight > 0)) {
      throw new Error('Image has invalid dimensions');
    }
    const maxSide = Math.max(sourceWidth, sourceHeight);
    const scaleFactor = Math.min(1, MAX_RENDER_CANVAS_DIM / maxSide);
    canvas.width = Math.max(1, Math.round(sourceWidth * scaleFactor));
    canvas.height = Math.max(1, Math.round(sourceHeight * scaleFactor));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable to strip image metadata');
    ctx.drawImage(drawSource, 0, 0, canvas.width, canvas.height);
    const dataUrl = targetMediaType === 'image/png'
      ? canvas.toDataURL('image/png')
      : canvas.toDataURL(targetMediaType, 0.9);
    const match = dataUrl.match(/^data:([^;]+);base64,(.*)$/);
    if (!match?.[2]) throw new Error('Could not re-encode image without metadata');
    return { base64: match[2], mediaType: match[1] || targetMediaType };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    bitmap?.close?.();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}
