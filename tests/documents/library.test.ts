import { randomUUID } from "node:crypto";

import { arrayContains, eq } from "drizzle-orm";
import { afterAll, describe, expect, test, vi } from "vitest";

import { postgresClient } from "@/server/db/client";
import { runAs } from "@/server/db/scope";
import {
  documentChunks,
  documents,
  messages,
  pendingObjectDeletions,
} from "@/server/db/schema";
import {
  deleteDocument,
  getDocument,
  listDocuments,
  processPendingObjectDeletions,
} from "@/server/documents/library";
import type { ObjectStorage } from "@/server/documents/storage";
import { createTenant, ownerClient, ownerDb } from "../support/tenant";

const tenant = await createTenant();
// Every test body runs as a tenant admin.
const it = (name: string, body: () => void | Promise<void>) => test(name, () => runAs(tenant.actor, body));

class TestObjectStorage implements ObjectStorage {
  readonly keys = new Set<string>();
  shouldFailDelete = false;

  async put(key: string): Promise<void> {
    this.keys.add(key);
  }

  async get(): Promise<Uint8Array> {
    return new Uint8Array();
  }

  async delete(key: string): Promise<void> {
    if (this.shouldFailDelete) {
      throw new Error("storage delete failed");
    }

    this.keys.delete(key);
  }
}

describe("document library", () => {
  it("lists documents newest first without returning extracted text", async () => {
    const olderId = randomUUID();
    const newerId = randomUUID();
    const now = new Date();

    await ownerDb.insert(documents).values([
      {
        id: olderId,
        firmId: tenant.firmId,
        matterId: tenant.matterId,
        filename: "older.pdf",
        mimeType: "application/pdf",
        status: "READY",
        storageKey: `documents/${olderId}/original.pdf`,
        extractedText: "Older contract text.",
        createdAt: new Date(now.getTime() - 1_000),
      },
      {
        id: newerId,
        firmId: tenant.firmId,
        matterId: tenant.matterId,
        filename: "newer.pdf",
        mimeType: "application/pdf",
        status: "PROCESSING",
        storageKey: `documents/${newerId}/original.pdf`,
        extractedText: "Newer contract text.",
        createdAt: now,
      },
    ]);

    try {
      const result = await listDocuments();

      const ownDocuments = result.filter(
        ({ id }) => id === newerId || id === olderId,
      );

      expect(ownDocuments).toEqual([
        expect.objectContaining({
          id: newerId,
          filename: "newer.pdf",
          status: "PROCESSING",
        }),
        expect.objectContaining({
          id: olderId,
          filename: "older.pdf",
          status: "READY",
        }),
      ]);
      expect(result[0]).not.toHaveProperty("extractedText");
    } finally {
      await ownerDb.delete(documents).where(eq(documents.id, newerId));
      await ownerDb.delete(documents).where(eq(documents.id, olderId));
    }
  });

  it("loads a document detail by id", async () => {
    const documentId = randomUUID();

    await ownerDb.insert(documents).values({
      id: documentId,
      firmId: tenant.firmId,
      matterId: tenant.matterId,
      filename: "contract.pdf",
      mimeType: "application/pdf",
      status: "READY",
      storageKey: `documents/${documentId}/original.pdf`,
      extractedText: "Contract text.",
      sourceMap: {
        kind: "pdf",
        pages: [{ pageNumber: 1, startOffset: 0, endOffset: 13 }],
      },
    });

    try {
      await expect(getDocument(documentId)).resolves.toMatchObject({
        id: documentId,
        filename: "contract.pdf",
        status: "READY",
        sourceMap: { kind: "pdf" },
      });
      await expect(getDocument(randomUUID())).resolves.toBeNull();
    } finally {
      await ownerDb.delete(documents).where(eq(documents.id, documentId));
    }
  });

  it("deletes the document, its chunks and its chat history", async () => {
    const documentId = randomUUID();
    const storageKey = `documents/${documentId}/original.pdf`;
    const storage = new TestObjectStorage();
    await storage.put(storageKey);

    await ownerDb.insert(documents).values({
      id: documentId,
      firmId: tenant.firmId,
      matterId: tenant.matterId,
      filename: "contract.pdf",
      mimeType: "application/pdf",
      status: "READY",
      storageKey,
      extractedText: "Contract text.",
    });
    await ownerDb.insert(documentChunks).values({
      id: randomUUID(),
      documentId,
      chunkIndex: 0,
      text: "Contract text.",
      startOffset: 0,
      endOffset: 13,
      tokenEstimate: 4,
    });
    await ownerDb.insert(messages).values({
      id: randomUUID(),
      documentIds: [documentId],
      role: "USER",
      content: "What is this?",
    });

    try {
      await expect(deleteDocument(documentId, storage)).resolves.toEqual({
        status: "deleted",
        objectDeleted: true,
      });
      await expect(getDocument(documentId)).resolves.toBeNull();
      await expect(
        ownerDb
          .select()
          .from(documentChunks)
          .where(eq(documentChunks.documentId, documentId)),
      ).resolves.toEqual([]);
      await expect(
        ownerDb
          .select()
          .from(messages)
          .where(arrayContains(messages.documentIds, [documentId])),
      ).resolves.toEqual([]);
      expect(storage.keys.has(storageKey)).toBe(false);
    } finally {
      await ownerDb.delete(messages).where(arrayContains(messages.documentIds, [documentId]));
      await ownerDb.delete(documents).where(eq(documents.id, documentId));
    }
  });

  it("deletes the rows and queues the file when object storage fails", async () => {
    const documentId = randomUUID();
    const storageKey = `documents/${documentId}/original.pdf`;
    const failing = new TestObjectStorage();
    failing.shouldFailDelete = true;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await ownerDb.insert(documents).values({
      id: documentId,
      firmId: tenant.firmId,
      matterId: tenant.matterId,
      filename: "contract.pdf",
      mimeType: "application/pdf",
      status: "READY",
      storageKey,
      extractedText: "Contract text.",
    });

    try {
      await expect(deleteDocument(documentId, failing)).resolves.toEqual({
        status: "deleted",
        objectDeleted: false,
      });
      await expect(getDocument(documentId)).resolves.toBeNull();

      const [pending] = await ownerDb
        .select()
        .from(pendingObjectDeletions)
        .where(eq(pendingObjectDeletions.storageKey, storageKey));
      expect(pending).toMatchObject({ attempts: 1 });

      const working = new TestObjectStorage();
      await processPendingObjectDeletions(working, 1000);
      await expect(
        ownerDb
          .select()
          .from(pendingObjectDeletions)
          .where(eq(pendingObjectDeletions.storageKey, storageKey)),
      ).resolves.toEqual([]);
    } finally {
      errorSpy.mockRestore();
      await ownerDb
        .delete(pendingObjectDeletions)
        .where(eq(pendingObjectDeletions.storageKey, storageKey));
      await ownerDb.delete(documents).where(eq(documents.id, documentId));
    }
  });

  it("reports unknown documents and refuses ones still processing", async () => {
    const processingId = randomUUID();

    await ownerDb.insert(documents).values({
      id: processingId,
      firmId: tenant.firmId,
      matterId: tenant.matterId,
      filename: "uploading.pdf",
      mimeType: "application/pdf",
      status: "PROCESSING",
      storageKey: `documents/${processingId}/original.pdf`,
    });

    try {
      await expect(
        deleteDocument(randomUUID(), new TestObjectStorage()),
      ).resolves.toEqual({ status: "not_found" });
      await expect(
        deleteDocument(processingId, new TestObjectStorage()),
      ).resolves.toEqual({ status: "busy" });
      await expect(getDocument(processingId)).resolves.toMatchObject({
        status: "PROCESSING",
      });
    } finally {
      await ownerDb.delete(documents).where(eq(documents.id, processingId));
    }
  });

  it("fails documents stuck in PROCESSING and makes them deletable", async () => {
    const staleId = randomUUID();
    const storage = new TestObjectStorage();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await ownerDb.insert(documents).values({
      id: staleId,
      firmId: tenant.firmId,
      matterId: tenant.matterId,
      filename: "crashed.pdf",
      mimeType: "application/pdf",
      status: "PROCESSING",
      storageKey: `documents/${staleId}/original.pdf`,
      updatedAt: new Date(Date.now() - 60 * 60 * 1000),
    });

    try {
      await expect(getDocument(staleId)).resolves.toMatchObject({
        status: "FAILED",
        failureReason: expect.stringContaining("did not finish"),
      });
      await expect(deleteDocument(staleId, storage)).resolves.toMatchObject({
        status: "deleted",
      });
    } finally {
      errorSpy.mockRestore();
      await ownerDb.delete(documents).where(eq(documents.id, staleId));
    }
  });

  afterAll(async () => {
    await postgresClient.end();
    await ownerClient.end();
  });
});
