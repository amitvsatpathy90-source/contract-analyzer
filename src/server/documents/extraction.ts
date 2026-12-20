import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import * as mammoth from "mammoth";
import path from "node:path";

import {
  DOCX_MIME_TYPE,
  PDF_MIME_TYPE,
  type SupportedMimeType,
} from "./validation";

/**
 * What a PDF page contains. IMAGE_ONLY pages have no text layer and need OCR;
 * BLANK pages have neither text nor images.
 */
export type PdfPageContent = "TEXT" | "IMAGE_ONLY" | "BLANK";

export interface PdfPageSourceMapEntry {
  pageNumber: number;
  startOffset: number;
  endOffset: number;
  content?: PdfPageContent;
}

export interface PdfSourceMap {
  kind: "pdf";
  pages: PdfPageSourceMapEntry[];
}

export interface ExtractionResult {
  text: string;
  sourceMap: PdfSourceMap | null;
}

export class UnreadableDocumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnreadableDocumentError";
  }
}

const DEFAULT_MAX_PDF_PAGES = 300;
const MIN_PAGE_TEXT_CHARS = 5;

const IMAGE_OPERATORS = new Set<number>([
  OPS.paintImageXObject,
  OPS.paintInlineImageXObject,
  OPS.paintImageMaskXObject,
]);

/**
 * Maximum PDF page count (MAX_PDF_PAGES, default 300).
 */
function getMaxPdfPages(): number {
  const configured = Number(process.env.MAX_PDF_PAGES ?? DEFAULT_MAX_PDF_PAGES);

  return Number.isInteger(configured) && configured > 0
    ? configured
    : DEFAULT_MAX_PDF_PAGES;
}

function textFromPdfItem(item: unknown): string {
  if (
    item &&
    typeof item === "object" &&
    "str" in item &&
    typeof item.str === "string"
  ) {
    return item.str;
  }

  return "";
}

async function extractPdf(bytes: Uint8Array): Promise<ExtractionResult> {
  const standardFontDataUrl =
  path.join(
    process.cwd(),
    "node_modules",
    "pdfjs-dist",
    "standard_fonts",
  ) + path.sep;

const loadingTask = getDocument({
  data: bytes,
  standardFontDataUrl,
});
  const pageTexts: string[] = [];
  const pageContents: PdfPageContent[] = [];

  try {
    const pdf = await loadingTask.promise;
    const maxPages = getMaxPdfPages();

    if (pdf.numPages > maxPages) {
      throw new UnreadableDocumentError(
        `The PDF has ${pdf.numPages} pages; the limit is ${maxPages}.`,
      );
    }

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const textContent = await page.getTextContent();
      const pageText = textContent.items.map(textFromPdfItem).join(" ");
      const hasText =
        (pageText.match(/[\p{L}\p{N}]/gu) ?? []).length >= MIN_PAGE_TEXT_CHARS;

      let content: PdfPageContent = "TEXT";

      if (!hasText) {
        const operators = await page.getOperatorList();
        content = operators.fnArray.some((operator) =>
          IMAGE_OPERATORS.has(operator),
        )
          ? "IMAGE_ONLY"
          : "BLANK";
      }

      pageTexts.push(pageText);
      pageContents.push(content);
      page.cleanup();
    }

    const pages: PdfPageSourceMapEntry[] = [];
    let offset = 0;

    for (let index = 0; index < pageTexts.length; index += 1) {
      const pageText = pageTexts[index];
      const startOffset = offset;
      const endOffset = startOffset + pageText.length;

      pages.push({
        pageNumber: index + 1,
        startOffset,
        endOffset,
        content: pageContents[index],
      });

      offset = endOffset + (index < pageTexts.length - 1 ? 2 : 0);
    }

    const text = pageTexts.join("\n\n");

    if (!text.trim()) {
      throw new UnreadableDocumentError(
        "The PDF contains no readable text. Scanned PDFs without a text layer are not supported yet.",
      );
    }

    return {
      text,
      sourceMap: {
        kind: "pdf",
        pages,
      },
    };
  } finally {
    await loadingTask.destroy();
  }
}

async function extractDocx(bytes: Uint8Array): Promise<ExtractionResult> {
  const result = await mammoth.extractRawText({
    buffer: Buffer.from(bytes),
  });
  const text = result.value;

  if (!text.trim()) {
    throw new UnreadableDocumentError(
      "The DOCX contains no readable text.",
    );
  }

  return {
    text,
    sourceMap: null,
  };
}

export async function extractDocument(
  bytes: Uint8Array,
  mimeType: SupportedMimeType,
): Promise<ExtractionResult> {
  if (mimeType === PDF_MIME_TYPE) {
    return extractPdf(bytes);
  }

  if (mimeType === DOCX_MIME_TYPE) {
    return extractDocx(bytes);
  }

  throw new Error(`Unsupported document MIME type: ${mimeType}`);
}
