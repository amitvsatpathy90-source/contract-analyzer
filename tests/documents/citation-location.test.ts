import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, describe, expect, test } from "vitest";

import { postgresClient } from "@/server/db/client";
import { runAs } from "@/server/db/scope";
import { documents } from "@/server/db/schema";
import {
  mapEvidenceMatchToPdfPages,
  resolveCitationTarget,
} from "@/server/documents/citation-location";
import { createTenant, ownerClient, ownerDb } from "../support/tenant";

const tenant = await createTenant();
// Every test body runs as a tenant admin.
const it = (name: string, body: () => void | Promise<void>) => test(name, () => runAs(tenant.actor, body));

describe("citation location", () => {
  it("maps a citation match to one PDF page", () => {
    expect(
      mapEvidenceMatchToPdfPages(
        {
          startOffset: 12,
          endOffset: 25,
          text: "governing law",
        },
        {
          kind: "pdf",
          pages: [
            { pageNumber: 1, startOffset: 0, endOffset: 40 },
            { pageNumber: 2, startOffset: 42, endOffset: 80 },
          ],
        },
      ),
    ).toEqual([
      {
        pageNumber: 1,
        startOffset: 12,
        endOffset: 25,
        text: "governing law",
      },
    ]);
  });

  it("maps a citation match across a PDF page break", () => {
    expect(
      mapEvidenceMatchToPdfPages(
        {
          startOffset: 34,
          endOffset: 50,
          text: "efgh\n\nijklmnopqr",
        },
        {
          kind: "pdf",
          pages: [
            { pageNumber: 1, startOffset: 0, endOffset: 38 },
            { pageNumber: 2, startOffset: 40, endOffset: 80 },
          ],
        },
      ),
    ).toEqual([
      {
        pageNumber: 1,
        startOffset: 34,
        endOffset: 38,
        text: "efgh",
      },
      {
        pageNumber: 2,
        startOffset: 40,
        endOffset: 50,
        text: "ijklmnopqr",
      },
    ]);
  });

  it("resolves the requested duplicate occurrence after server verification", async () => {
    const documentId = randomUUID();

    await ownerDb.insert(documents).values({
      id: documentId,
      firmId: tenant.firmId,
      matterId: tenant.matterId,
      filename: "duplicate.pdf",
      mimeType: "application/pdf",
      status: "READY",
      storageKey: `documents/${documentId}/original.pdf`,
      extractedText: "Payment is due. Payment is due.",
      sourceMap: {
        kind: "pdf",
        pages: [{ pageNumber: 1, startOffset: 0, endOffset: 31 }],
      },
    });

    try {
      await expect(
        resolveCitationTarget(documentId, "Payment is due.", 1),
      ).resolves.toMatchObject({
        documentId,
        occurrence: 1,
        match: {
          startOffset: 16,
          endOffset: 31,
          text: "Payment is due.",
        },
        locations: [
          {
            pageNumber: 1,
            startOffset: 16,
            endOffset: 31,
            text: "Payment is due.",
          },
        ],
      });

      await expect(
        resolveCitationTarget(documentId, "Not in contract", 0),
      ).resolves.toBeNull();
      await expect(
        resolveCitationTarget(documentId, "Payment is due.", 2),
      ).resolves.toBeNull();
    } finally {
      await ownerDb.delete(documents).where(eq(documents.id, documentId));
    }
  });

  afterAll(async () => {
    await postgresClient.end();
    await ownerClient.end();
  });
});
