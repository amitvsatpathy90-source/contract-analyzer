import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, describe, expect, test } from "vitest";

import { postgresClient } from "@/server/db/client";
import { runAs } from "@/server/db/scope";
import { documentChunks, documents } from "@/server/db/schema";
import { dominantScript, retrieveChunks } from "@/server/documents/retrieval";
import { createTenant, ownerClient, ownerDb } from "../support/tenant";

const tenant = await createTenant();
// Every test body runs as a tenant admin.
const it = (name: string, body: () => void | Promise<void>) => test(name, () => runAs(tenant.actor, body));

describe("retrieval with Hindi text and stopwords", () => {
  const ids: string[] = [];

  const createDocument = async (text: string) => {
    const documentId = randomUUID();
    ids.push(documentId);

    await ownerDb.insert(documents).values({
      id: documentId,
      firmId: tenant.firmId,
      matterId: tenant.matterId,
      filename: "doc.pdf",
      mimeType: "application/pdf",
      status: "READY",
      storageKey: `documents/${documentId}/original.pdf`,
      extractedText: text,
    });
    await ownerDb.insert(documentChunks).values({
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
      await ownerDb.delete(documents).where(eq(documents.id, id));
    }

    await postgresClient.end();
    await ownerClient.end();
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
