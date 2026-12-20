import path from "node:path";

import { summarizeZip } from "./archive";

export const PDF_MIME_TYPE = "application/pdf";
export const DOCX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const GENERIC_BINARY_MIME_TYPE = "application/octet-stream";

const DEFAULT_MAX_UPLOAD_MB = 25;
const MAX_DOCX_ENTRIES = 5_000;
const MAX_DOCX_UNCOMPRESSED_BYTES = 200 * 1024 * 1024;

/**
 * Maximum accepted upload size in bytes (MAX_UPLOAD_MB, default 25).
 */
export function getMaxUploadBytes(): number {
  const configured = Number(process.env.MAX_UPLOAD_MB ?? DEFAULT_MAX_UPLOAD_MB);
  const megabytes =
    Number.isFinite(configured) && configured > 0
      ? configured
      : DEFAULT_MAX_UPLOAD_MB;

  return Math.floor(megabytes * 1024 * 1024);
}

const SUPPORTED_TYPES = {
  ".pdf": PDF_MIME_TYPE,
  ".docx": DOCX_MIME_TYPE,
} as const;

export interface UploadFile {
  name: string;
  type: string;
  size?: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface ValidatedUpload {
  filename: string;
  mimeType: SupportedMimeType;
  bytes: Uint8Array;
}

export type SupportedMimeType =
  (typeof SUPPORTED_TYPES)[keyof typeof SUPPORTED_TYPES];

export class DocumentValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocumentValidationError";
  }
}

export class UploadTooLargeError extends DocumentValidationError {
  constructor(maxBytes: number) {
    super(
      `The uploaded file is larger than the ${Math.floor(maxBytes / 1024 / 1024)} MB limit.`,
    );
    this.name = "UploadTooLargeError";
  }
}

function startsWithBytes(bytes: Uint8Array, signature: number[]): boolean {
  if (bytes.length < signature.length) {
    return false;
  }

  return signature.every((value, index) => bytes[index] === value);
}

function expectedMimeType(filename: string): SupportedMimeType {
  const extension = path.extname(filename).toLowerCase();
  const mimeType = SUPPORTED_TYPES[extension as keyof typeof SUPPORTED_TYPES];

  if (!mimeType) {
    throw new DocumentValidationError(
      "Unsupported file type. Upload a PDF or DOCX file.",
    );
  }

  return mimeType;
}

export async function validateUpload(file: UploadFile): Promise<ValidatedUpload> {
  if (!file.name.trim()) {
    throw new DocumentValidationError("The uploaded file has no filename.");
  }

  const mimeType = expectedMimeType(file.name);

  if (
    file.type &&
    file.type !== mimeType &&
    file.type !== GENERIC_BINARY_MIME_TYPE
  ) {
    throw new DocumentValidationError(
      "The uploaded file type does not match its .pdf or .docx filename.",
    );
  }

  const maxBytes = getMaxUploadBytes();

  if (file.size !== undefined && file.size > maxBytes) {
    throw new UploadTooLargeError(maxBytes); // reject before reading the body
  }

  const bytes = new Uint8Array(await file.arrayBuffer());

  if (bytes.length > maxBytes) {
    throw new UploadTooLargeError(maxBytes);
  }

  if (bytes.length === 0) {
    throw new DocumentValidationError("The uploaded file is empty.");
  }

  const hasValidSignature =
    mimeType === PDF_MIME_TYPE
      ? startsWithBytes(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])
      : startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04]);

  if (!hasValidSignature) {
    throw new DocumentValidationError(
      `The uploaded file is not a valid ${mimeType === PDF_MIME_TYPE ? "PDF" : "DOCX"} file.`,
    );
  }

  if (mimeType === DOCX_MIME_TYPE) {
    const archive = summarizeZip(bytes, MAX_DOCX_ENTRIES);

    if (!archive) {
      throw new DocumentValidationError(
        "The uploaded file is not a valid DOCX file.",
      );
    }

    if (
      archive.entryCount > MAX_DOCX_ENTRIES ||
      archive.declaredUncompressedBytes > MAX_DOCX_UNCOMPRESSED_BYTES
    ) {
      throw new DocumentValidationError(
        "The DOCX file is too large once decompressed.",
      );
    }
  }

  return {
    filename: path.basename(file.name),
    mimeType,
    bytes,
  };
}
