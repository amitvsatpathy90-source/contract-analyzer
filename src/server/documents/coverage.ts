/**
 * Pages that hold only an image and no text layer. They cannot be searched
 * or quoted until OCR exists, so answers must say they were not covered.
 *
 * @param sourceMap Stored `documents.sourceMap` value.
 * @returns Sorted 1-based page numbers, empty for DOCX or fully readable PDFs.
 */
export function getUnreadablePages(sourceMap: unknown): number[] {
  if (!sourceMap || typeof sourceMap !== "object") {
    return [];
  }

  const { kind, pages } = sourceMap as { kind?: unknown; pages?: unknown };

  if (kind !== "pdf" || !Array.isArray(pages)) {
    return [];
  }

  return pages
    .filter(
      (page): page is { pageNumber: number; content: string } =>
        Boolean(page) &&
        typeof page === "object" &&
        (page as { content?: unknown }).content === "IMAGE_ONLY" &&
        typeof (page as { pageNumber?: unknown }).pageNumber === "number",
    )
    .map((page) => page.pageNumber)
    .sort((left, right) => left - right);
}
