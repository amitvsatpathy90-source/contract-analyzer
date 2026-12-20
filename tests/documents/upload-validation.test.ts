import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DOCX_MIME_TYPE,
  PDF_MIME_TYPE,
  DocumentValidationError,
  UploadTooLargeError,
  validateUpload,
} from "@/server/documents/validation";

import { createZip } from "./support/fixtures";

function file(name: string, type: string, bytes: number[]): { name: string; type: string; arrayBuffer: () => Promise<ArrayBuffer> } {
  return {
    name,
    type,
    arrayBuffer: async () => new Uint8Array(bytes).buffer,
  };
}

describe("document upload validation", () => {
  it("accepts PDF uploads", async () => {
    const result = await validateUpload(
      file("contract.pdf", PDF_MIME_TYPE, [0x25, 0x50, 0x44, 0x46, 0x2d]),
    );

    expect(result.mimeType).toBe(PDF_MIME_TYPE);
  });

  it("accepts DOCX uploads", async () => {
    const result = await validateUpload(
      file(
        "contract.docx",
        DOCX_MIME_TYPE,
        Array.from(createZip([{ name: "word/document.xml" }])),
      ),
    );

    expect(result.mimeType).toBe(DOCX_MIME_TYPE);
  });

  it("rejects unsupported file extensions", async () => {
    await expect(
      validateUpload(file("contract.txt", "text/plain", [0x74])),
    ).rejects.toThrowError(
      new DocumentValidationError(
        "Unsupported file type. Upload a PDF or DOCX file.",
      ),
    );
  });

  it("rejects a file whose content does not match its extension", async () => {
    await expect(
      validateUpload(file("contract.pdf", PDF_MIME_TYPE, [0x50, 0x4b, 0x03, 0x04])),
    ).rejects.toThrow("valid PDF file");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects a file larger than the limit before reading it", async () => {
    vi.stubEnv("MAX_UPLOAD_MB", "1");
    const arrayBuffer = vi.fn(async () => new ArrayBuffer(0));

    await expect(
      validateUpload({
        name: "big.pdf",
        type: PDF_MIME_TYPE,
        size: 2 * 1024 * 1024,
        arrayBuffer,
      }),
    ).rejects.toBeInstanceOf(UploadTooLargeError);
    expect(arrayBuffer).not.toHaveBeenCalled();
  });

  it("rejects an oversized file whose size was not declared", async () => {
    vi.stubEnv("MAX_UPLOAD_MB", "1");
    const bytes = new Uint8Array(1024 * 1024 + 1);
    bytes.set([0x25, 0x50, 0x44, 0x46, 0x2d]);

    await expect(
      validateUpload({
        name: "big.pdf",
        type: PDF_MIME_TYPE,
        arrayBuffer: async () => bytes.buffer as ArrayBuffer,
      }),
    ).rejects.toBeInstanceOf(UploadTooLargeError);
  });

  it("rejects a DOCX that only has a ZIP signature", async () => {
    await expect(
      validateUpload(
        file("contract.docx", DOCX_MIME_TYPE, [0x50, 0x4b, 0x03, 0x04]),
      ),
    ).rejects.toThrow("valid DOCX file");
  });

  it("rejects a DOCX that declares a huge decompressed size", async () => {
    const archive = createZip([
      { name: "word/document.xml", declaredSize: 300 * 1024 * 1024 },
    ]);

    await expect(
      validateUpload(file("bomb.docx", DOCX_MIME_TYPE, Array.from(archive))),
    ).rejects.toThrow("too large once decompressed");
  });

  it("rejects a DOCX with too many entries", async () => {
    const archive = createZip(
      Array.from({ length: 5001 }, (_, index) => ({ name: `f${index}.xml` })),
    );

    await expect(
      validateUpload(file("many.docx", DOCX_MIME_TYPE, Array.from(archive))),
    ).rejects.toThrow("too large once decompressed");
  });
});
