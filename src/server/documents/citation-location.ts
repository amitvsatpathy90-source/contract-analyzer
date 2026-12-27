import { eq } from "drizzle-orm";

import { scoped } from "@/server/db/scope";
import { documents } from "@/server/db/schema";

import {
  verifyEvidenceInText,
  type EvidenceMatch,
} from "./evidence";
import type { PdfSourceMap } from "./extraction";

export interface PdfCitationLocation {
  pageNumber: number;
  startOffset: number;
  endOffset: number;
  text: string;
}

export interface CitationTarget {
  documentId: string;
  mimeType: string;
  quote: string;
  occurrence: number;
  match: EvidenceMatch;
  locations: PdfCitationLocation[];
}

function isPdfSourceMap(sourceMap: unknown): sourceMap is PdfSourceMap {
  if (!sourceMap || typeof sourceMap !== "object") {
    return false;
  }

  const value = sourceMap as { kind?: unknown; pages?: unknown };

  return (
    value.kind === "pdf" &&
    Array.isArray(value.pages) &&
    value.pages.every(
      (page) =>
        page &&
        typeof page === "object" &&
        typeof (page as { pageNumber?: unknown }).pageNumber === "number" &&
        typeof (page as { startOffset?: unknown }).startOffset === "number" &&
        typeof (page as { endOffset?: unknown }).endOffset === "number",
    )
  );
}

export function mapEvidenceMatchToPdfPages(
  match: EvidenceMatch,
  sourceMap: PdfSourceMap,
): PdfCitationLocation[] {
  return sourceMap.pages.flatMap((page) => {
    const startOffset = Math.max(match.startOffset, page.startOffset);
    const endOffset = Math.min(match.endOffset, page.endOffset);

    if (startOffset >= endOffset) {
      return [];
    }

    return [
      {
        pageNumber: page.pageNumber,
        startOffset,
        endOffset,
        text: match.text.slice(
          startOffset - match.startOffset,
          endOffset - match.startOffset,
        ),
      },
    ];
  });
}

export async function resolveCitationTarget(
  documentId: string,
  quote: string,
  occurrence: number,
): Promise<CitationTarget | null> {
  const [document] = await scoped((tx) => tx
    .select({
      id: documents.id,
      mimeType: documents.mimeType,
      status: documents.status,
      extractedText: documents.extractedText,
      sourceMap: documents.sourceMap,
    })
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1));

  if (
    !document ||
    document.status !== "READY" ||
    !document.extractedText
  ) {
    return null;
  }

  if (!Number.isInteger(occurrence) || occurrence < 0) {
    return null;
  }

  const verification = verifyEvidenceInText(
    document.id,
    document.extractedText,
    quote,
  );

  if (occurrence >= verification.matches.length) {
    return null;
  }

  const match = verification.matches[occurrence];
  const locations = isPdfSourceMap(document.sourceMap)
    ? mapEvidenceMatchToPdfPages(match, document.sourceMap)
    : [];

  return {
    documentId: document.id,
    mimeType: document.mimeType,
    quote: quote.trim(),
    occurrence,
    match,
    locations,
  };
}
