import { randomUUID } from "node:crypto";
import { and, arrayContains, asc, desc, eq, lt } from "drizzle-orm";

import { asSystem, audit, scoped } from "@/server/db/scope";
import {
  documents,
  messages,
  pendingObjectDeletions,
} from "@/server/db/schema";
import { getUnreadablePages } from "./coverage";
import { getObjectStorage, type ObjectStorage } from "./storage";

const STALE_PROCESSING_MS = 10 * 60 * 1000;
const STALE_PROCESSING_REASON =
  "Processing did not finish. Delete the document and upload it again.";

export interface DocumentListItem {
  id: string;
  filename: string;
  mimeType: string;
  status: "PROCESSING" | "READY" | "FAILED";
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DocumentDetail extends DocumentListItem {
  sourceMap: unknown;
  /** PDF pages with no text layer; they were not searched. */
  unreadablePages: number[];
}

/**
 * Marks documents stuck in PROCESSING as FAILED, so a crashed upload
 * never looks like it is still running.
 *
 * @returns Number of documents marked failed.
 */
export async function failStaleProcessingDocuments(
  now: Date = new Date(),
  maxAgeMs: number = STALE_PROCESSING_MS,
): Promise<number> {
  const stale = await asSystem((tx) => tx
    .update(documents)
    .set({
      status: "FAILED",
      failureReason: STALE_PROCESSING_REASON,
      updatedAt: now,
    })
    .where(
      and(
        eq(documents.status, "PROCESSING"),
        lt(documents.updatedAt, new Date(now.getTime() - maxAgeMs)),
      ),
    )
    .returning({ id: documents.id }));

  if (stale.length > 0) {
    console.error("Marked stale documents as FAILED", {
      documentIds: stale.map(({ id }) => id),
    });
  }

  return stale.length;
}

export async function listDocuments(): Promise<DocumentListItem[]> {
  await failStaleProcessingDocuments();

  return scoped((tx) => tx
    .select({
      id: documents.id,
      filename: documents.filename,
      mimeType: documents.mimeType,
      status: documents.status,
      failureReason: documents.failureReason,
      createdAt: documents.createdAt,
      updatedAt: documents.updatedAt,
    })
    .from(documents)
    .orderBy(desc(documents.createdAt)));
}

export async function getDocument(
  documentId: string,
): Promise<DocumentDetail | null> {
  await failStaleProcessingDocuments();

  const [document] = await scoped((tx) => tx
    .select({
      id: documents.id,
      filename: documents.filename,
      mimeType: documents.mimeType,
      status: documents.status,
      failureReason: documents.failureReason,
      createdAt: documents.createdAt,
      updatedAt: documents.updatedAt,
      sourceMap: documents.sourceMap,
    })
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1));

  return document
    ? { ...document, unreadablePages: getUnreadablePages(document.sourceMap) }
    : null;
}

export async function getDocumentWithStorageKey(documentId: string) {
  const [document] = await scoped((tx) => tx
    .select({
      id: documents.id,
      filename: documents.filename,
      mimeType: documents.mimeType,
      status: documents.status,
      storageKey: documents.storageKey,
    })
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1));

  return document ?? null;
}

export type DeleteDocumentResult =
  | { status: "deleted"; objectDeleted: boolean }
  | { status: "not_found" }
  | { status: "busy" };

/**
 * Retries storage deletions that failed after their document was deleted.
 *
 * @returns Counts of objects removed and still pending.
 */
export async function processPendingObjectDeletions(
  storage: ObjectStorage = getObjectStorage(),
  limit = 20,
): Promise<{ deleted: number; failed: number }> {
  const pending = await asSystem((tx) => tx
    .select()
    .from(pendingObjectDeletions)
    .orderBy(asc(pendingObjectDeletions.createdAt))
    .limit(limit));

  let deleted = 0;
  let failed = 0;

  for (const item of pending) {
    try {
      await storage.delete(item.storageKey);
      await asSystem((tx) => tx
        .delete(pendingObjectDeletions)
        .where(eq(pendingObjectDeletions.id, item.id)));
      deleted += 1;
    } catch (error) {
      failed += 1;
      console.error("Pending object deletion failed", {
        storageKey: item.storageKey,
        error,
      });
      await asSystem((tx) => tx
        .update(pendingObjectDeletions)
        .set({
          attempts: item.attempts + 1,
          lastError: String(error instanceof Error ? error.message : error).slice(0, 500),
        })
        .where(eq(pendingObjectDeletions.id, item.id)));
    }
  }

  return { deleted, failed };
}

/**
 * Deletes a document, its chunks and chat history, then its stored file.
 *
 * Database rows go first and the file removal is queued in the same
 * transaction, so a storage failure is retried instead of leaving a row
 * that points at a missing file. Documents still being processed are
 * refused, because their upload would otherwise recreate the object.
 */
export async function deleteDocument(
  documentId: string,
  storage: ObjectStorage = getObjectStorage(),
): Promise<DeleteDocumentResult> {
  await failStaleProcessingDocuments();

  const pendingId = randomUUID();

  const outcome = await scoped(async (tx) => {
    const [document] = await tx
      .select({
        status: documents.status,
        storageKey: documents.storageKey,
      })
      .from(documents)
      .where(eq(documents.id, documentId))
      .for("update")
      .limit(1);

    if (!document) {
      return { status: "not_found" as const };
    }

    if (document.status === "PROCESSING") {
      return { status: "busy" as const };
    }

    await tx
      .delete(messages)
      .where(arrayContains(messages.documentIds, [documentId]));
    await tx.delete(documents).where(eq(documents.id, documentId));
    await tx.insert(pendingObjectDeletions).values({
      id: pendingId,
      storageKey: document.storageKey,
    });
    await audit(tx, "document.delete", documentId);

    return { status: "deleted" as const };
  });

  if (outcome.status !== "deleted") {
    return outcome;
  }

  await processPendingObjectDeletions(storage);

  const [stillPending] = await asSystem((tx) => tx
    .select({ id: pendingObjectDeletions.id })
    .from(pendingObjectDeletions)
    .where(eq(pendingObjectDeletions.id, pendingId))
    .limit(1));

  return {
    status: "deleted",
    objectDeleted: !stillPending,
  };
}

/**
 * Best-effort cleanup run before uploads: fails stuck documents and retries
 * queued file deletions. Never throws, so it cannot block an upload.
 */
export async function runDocumentHousekeeping(
  storage: ObjectStorage = getObjectStorage(),
): Promise<void> {
  try {
    await failStaleProcessingDocuments();
    await processPendingObjectDeletions(storage);
  } catch (error) {
    console.error("Document housekeeping failed", { error });
  }
}
