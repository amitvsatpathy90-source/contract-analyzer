import { afterEach, describe, expect, it, vi } from "vitest";

import { getUnreadablePages } from "@/server/documents/coverage";
import {
  extractDocument,
  UnreadableDocumentError,
} from "@/server/documents/extraction";
import { PDF_MIME_TYPE } from "@/server/documents/validation";

import { createPdfPages } from "./support/fixtures";

describe("PDF page coverage", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("marks image-only pages instead of treating the PDF as fully readable", async () => {
    const result = await extractDocument(
      createPdfPages([
        { text: "Payment terms are due within thirty days." },
        "image",
        "blank",
      ]),
      PDF_MIME_TYPE,
    );

    expect(result.sourceMap?.pages.map((page) => page.content)).toEqual([
      "TEXT",
      "IMAGE_ONLY",
      "BLANK",
    ]);
    expect(getUnreadablePages(result.sourceMap)).toEqual([2]);
  });

  it("rejects a PDF whose pages all lack text", async () => {
    await expect(
      extractDocument(createPdfPages(["image", "image"]), PDF_MIME_TYPE),
    ).rejects.toBeInstanceOf(UnreadableDocumentError);
  });

  it("rejects a PDF over the page limit", async () => {
    vi.stubEnv("MAX_PDF_PAGES", "2");

    await expect(
      extractDocument(
        createPdfPages([
          { text: "Page one has readable text." },
          { text: "Page two has readable text." },
          { text: "Page three has readable text." },
        ]),
        PDF_MIME_TYPE,
      ),
    ).rejects.toThrow("the limit is 2");
  });

  it("returns no unreadable pages for DOCX, old rows or bad data", () => {
    expect(getUnreadablePages(null)).toEqual([]);
    expect(getUnreadablePages({ kind: "docx" })).toEqual([]);
    expect(
      getUnreadablePages({
        kind: "pdf",
        pages: [{ pageNumber: 1, startOffset: 0, endOffset: 5 }],
      }),
    ).toEqual([]);
  });
});
