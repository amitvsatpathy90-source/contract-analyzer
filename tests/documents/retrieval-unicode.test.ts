import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { db, postgresClient } from "@/server/db/client";
import { documentChunks, documents } from "@/server/db/schema";
import { dominantScript, retrieveChunks } from "@/server/documents/retrieval";

describe("retrieval with Hindi text and stopwords", () => {
  const ids: string[] = [];

  const createDocument = async (text: string) => {
    const documentId = randomUUID();
    ids.push(documentId);

    await db.insert(documents).values({
      id: documentId,
      filename: "doc.pdf",
      mimeType: "application/pdf",
      status: "READY",
      storageKey: `documents/${documentId}/original.pdf`,
      extractedText: text,
    });
    await db.insert(documentChunks).values({
      id: randomUUID(),
      documentId,
      chunkIndex: 0,
      text,
      startOffset: 0,
      endOffset: text.length,
      tokenEstimate: 10,
    });

    return documentId;
  };

  afterAll(async () => {
    for (const id of ids) {
      await db.delete(documents).where(eq(documents.id, id));
    }

    await postgresClient.end();
  });

  it("retrieves Devanagari passages for a Hindi question", async () => {
    const documentId = await createDocument(
      "गवाह ने कहा कि उसने आरोपी को घटनास्थल पर देखा।",
    );

    const result = await retrieveChunks({
      documentIds: [documentId],
      query: "आरोपी को किसने देखा?",
    });

    expect(result.chunks).toHaveLength(1);
  });

  it("does not match on stopwords alone", async () => {
    const documentId = await createDocument(
      "The witness stated that he did not see the accused.",
    );

    const result = await retrieveChunks({
      documentIds: [documentId],
      query: "what is the penalty clause",
    });

    expect(result.chunks).toEqual([]);
  });

  it("reports the dominant script", () => {
    expect(dominantScript("आरोपी को देखा")).toBe("devanagari");
    expect(dominantScript("the accused")).toBe("latin");
    expect(dominantScript("12345 ...")).toBe("other");
  });
});
