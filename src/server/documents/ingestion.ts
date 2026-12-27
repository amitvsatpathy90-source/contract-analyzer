import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

import { audit, currentActor, scoped } from "@/server/db/scope";
import { documentChunks, documents } from "@/server/db/schema";

import { chunkDocument } from "./chunking";
import { extractDocument, UnreadableDocumentError } from "./extraction";
import { getObjectStorage, type ObjectStorage } from "./storage";
import { validateUpload, type UploadFile } from "./validation";

export class DocumentIngestionError extends Error {
  constructor(
    message: string,
    public readonly documentId: string,
    public readonly statusCode: 422 | 500,
  ) {
    super(message);
    this.name = "DocumentIngestionError";
  }
}

function createStorageKey(matterId: string, documentId: string, filename: string): string {
  const extension = filename.slice(filename.lastIndexOf(".")).toLowerCase();
  return `firms/${currentActor().firmId}/matters/${matterId}/documents/${documentId}/original${extension}`;
}

export async function ingestDocument(
  matterId: string,
  file: UploadFile,
  storage: ObjectStorage = getObjectStorage(),
) {
  const upload = await validateUpload(file);

  const documentId = randomUUID();
  const storageKey = createStorageKey(matterId, documentId, upload.filename);

  await scoped(async (tx) => {
    await tx.insert(documents).values({
      id: documentId,
      matterId,
      filename: upload.filename,
      mimeType: upload.mimeType,
      status: "PROCESSING",
      storageKey,
    });
    await audit(tx, "document.upload", documentId);
  });

  try {
    await storage.put(storageKey, upload.bytes, upload.mimeType);

    const extraction = await extractDocument(upload.bytes, upload.mimeType);
    const chunks = chunkDocument(extraction.text);

    await scoped(async (tx) => {
      await tx
        .update(documents)
        .set({
          extractedText: extraction.text,
          sourceMap: extraction.sourceMap,
          updatedAt: new Date(),
        })
        .where(eq(documents.id, documentId));

      await tx.insert(documentChunks).values(
        chunks.map((chunk) => ({
          id: randomUUID(),
          documentId,
          chunkIndex: chunk.chunkIndex,
          text: chunk.text,
          startOffset: chunk.startOffset,
          endOffset: chunk.endOffset,
          tokenEstimate: chunk.tokenEstimate,
        })),
      );

      await tx
        .update(documents)
        .set({
          status: "READY",
          updatedAt: new Date(),
        })
        .where(eq(documents.id, documentId));
    });

    return {
      id: documentId,
      filename: upload.filename,
      mimeType: upload.mimeType,
      status: "READY" as const,
      storageKey,
    };
  } catch (error) {
    try {
      await scoped((tx) => tx
        .update(documents)
        .set({
          status: "FAILED",
          failureReason:
            error instanceof UnreadableDocumentError
              ? error.message
              : "The document could not be processed.",
          updatedAt: new Date(),
        })
        .where(eq(documents.id, documentId)));
    } catch (statusError) {
      console.error("Failed to mark document ingestion as FAILED", {
        documentId,
        statusError,
      });
    }

    if (error instanceof UnreadableDocumentError) {
      throw new DocumentIngestionError(error.message, documentId, 422);
    }

    console.error("Document ingestion failed", {
      documentId,
      error,
    });

    throw new DocumentIngestionError(
      "The document could not be processed.",
      documentId,
      500,
    );
  }
}
