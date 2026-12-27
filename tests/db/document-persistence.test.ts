import { randomUUID } from "node:crypto";

import { afterAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";

import { postgresClient } from "@/server/db/client";
import { runAs } from "@/server/db/scope";
import { documents } from "@/server/db/schema";
import { createTenant, ownerClient, ownerDb } from "../support/tenant";

const tenant = await createTenant();
// Every test body runs as a tenant admin.
const it = (name: string, body: () => void | Promise<void>) => test(name, () => runAs(tenant.actor, body));

describe("document persistence", () => {
  it("creates, updates, reads and deletes a document", async () => {
    const documentId = randomUUID();

    await ownerDb.insert(documents).values({
      id: documentId,
      firmId: tenant.firmId,
      matterId: tenant.matterId,
      filename: "sample-contract.pdf",
      mimeType: "application/pdf",
      status: "PROCESSING",
      storageKey: `documents/${documentId}/sample-contract.pdf`,
    });

    const processingDocument = await ownerDb
      .select()
      .from(documents)
      .where(eq(documents.id, documentId));

    expect(processingDocument).toHaveLength(1);
    expect(processingDocument[0].status).toBe("PROCESSING");

    await ownerDb
      .update(documents)
      .set({
        status: "READY",
        extractedText: "This contract contains readable text.",
        updatedAt: new Date(),
      })
      .where(eq(documents.id, documentId));

    const readyDocument = await ownerDb
      .select()
      .from(documents)
      .where(eq(documents.id, documentId));

    expect(readyDocument[0].status).toBe("READY");
    expect(readyDocument[0].extractedText).toContain(
      "readable text",
    );

    await ownerDb
      .delete(documents)
      .where(eq(documents.id, documentId));

    const deletedDocument = await ownerDb
      .select()
      .from(documents)
      .where(eq(documents.id, documentId));

    expect(deletedDocument).toHaveLength(0);
  });

  afterAll(async () => {
    await postgresClient.end();
    await ownerClient.end();
  });
});
