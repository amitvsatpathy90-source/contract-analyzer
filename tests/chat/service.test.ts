import { randomUUID } from "node:crypto";

import { arrayContains, eq } from "drizzle-orm";
import { afterAll, describe, expect, test, vi } from "vitest";

vi.mock("@/server/chat/history", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/chat/history")>();

  return {
    ...actual,
    saveAssistantMessage: vi.fn(actual.saveAssistantMessage),
  };
});

import { postgresClient } from "@/server/db/client";
import { runAs } from "@/server/db/scope";
import { documentChunks, documents, messages } from "@/server/db/schema";
import {
  getChatHistory,
  saveAssistantMessage,
} from "@/server/chat/history";
import {
  streamAnswerQuestion,
  type ChatStreamEvent,
} from "@/server/chat/service";
import { createTenant, ownerClient, ownerDb } from "../support/tenant";

const tenant = await createTenant();
// Every test body runs as a tenant admin.
const it = (name: string, body: () => void | Promise<void>) => test(name, () => runAs(tenant.actor, body));

type ModelStream = () => AsyncGenerator<string>;

const line = (value: object) => JSON.stringify(value) + "\n";

describe("chat service", () => {
  const createdIds: string[] = [];

  const createDocument = async (
    text: string,
    status: "READY" | "PROCESSING" | "FAILED" = "READY",
    sourceMap: object | null = null,
  ) => {
    const documentId = randomUUID();
    createdIds.push(documentId);

    await ownerDb.insert(documents).values({
      id: documentId,
      firmId: tenant.firmId,
      matterId: tenant.matterId,
      filename: "case.pdf",
      mimeType: "application/pdf",
      status,
      storageKey: `documents/${documentId}/original.pdf`,
      extractedText: text,
      sourceMap,
    });

    await ownerDb.insert(documentChunks).values({
      id: randomUUID(),
      documentId,
      chunkIndex: 0,
      text,
      startOffset: 0,
      endOffset: text.length,
      tokenEstimate: Math.ceil(text.length / 4),
    });

    return documentId;
  };

  const run = async (
    documentId: string,
    question: string,
    model: ModelStream,
    signal?: AbortSignal,
  ) => {
    const events: ChatStreamEvent[] = [];

    for await (const event of streamAnswerQuestion(
      documentId,
      question,
      model,
      signal,
    )) {
      events.push(event);
    }

    return events;
  };

  const stateOf = (events: ChatStreamEvent[]) =>
    events.find((event) => event.type === "answer_state");

  afterAll(async () => {
    for (const id of createdIds) {
      await ownerDb.delete(messages).where(arrayContains(messages.documentIds, [id]));
      await ownerDb.delete(documents).where(eq(documents.id, id));
    }

    await postgresClient.end();
    await ownerClient.end();
  });

  it("streams located claims, persists them and ends ANSWERED", async () => {
    const text =
      "The liability cap is AED 100,000 per claim. Payment is due within thirty days of invoice.";
    const documentId = await createDocument(text);

    const events = await run(
      documentId,
      "What are the liability and payment terms?",
      async function* () {
        yield line({
          passage: 1,
          answer: "The liability cap is AED 100,000.",
          quote: "The liability cap is AED 100,000 per claim.",
        });
        yield line({
          passage: 1,
          answer: "Payment is due within thirty days.",
          quote: "Payment is due within thirty days of invoice.",
        });
      },
    );

    expect(
      events.flatMap((event) =>
        event.type === "answer_delta" ? [event.delta] : [],
      ),
    ).toEqual([
      "The liability cap is AED 100,000.",
      "\nPayment is due within thirty days.",
    ]);
    expect(stateOf(events)).toMatchObject({ state: "ANSWERED" });
    expect(events.at(-1)).toEqual({ type: "done" });

    const history = await getChatHistory(documentId);
    expect(history[1]).toMatchObject({
      role: "ASSISTANT",
      status: "ANSWERED",
      content:
        "The liability cap is AED 100,000.\nPayment is due within thirty days.",
    });
    expect(history[1].citations[0]).toMatchObject({
      quoteLocated: true,
      passage: 1,
      occurrence: 0,
    });
    expect(history[1].diagnostics).toMatchObject({ acceptedClaims: 2 });
  });

  it("marks an answer PARTIAL when some PDF pages were not searched", async () => {
    const text = "The liability cap is AED 100,000 per claim.";
    const documentId = await createDocument(text, "READY", {
      kind: "pdf",
      pages: [
        { pageNumber: 1, startOffset: 0, endOffset: text.length, content: "TEXT" },
        { pageNumber: 2, startOffset: text.length, endOffset: text.length, content: "IMAGE_ONLY" },
        { pageNumber: 3, startOffset: text.length, endOffset: text.length, content: "IMAGE_ONLY" },
      ],
    });

    const events = await run(documentId, "What is the liability cap?", async function* () {
      yield line({
        passage: 1,
        answer: "The cap is AED 100,000.",
        quote: "The liability cap is AED 100,000 per claim.",
      });
    });

    expect(stateOf(events)).toMatchObject({
      state: "PARTIAL",
      message: expect.stringContaining("2 page(s) have no readable text"),
      diagnostics: { unreadablePages: [2, 3], acceptedClaims: 1 },
    });
    expect((await getChatHistory(documentId))[1].status).toBe("PARTIAL");
  });

  it("rejects a fabricated claim backed by a trivial quote", async () => {
    const documentId = await createDocument(
      "The witness stated that he did not see the accused at the scene.",
    );

    const events = await run(
      documentId,
      "Did the witness see the accused?",
      async function* () {
        yield line({
          passage: 1,
          answer: "The accused confessed to murder.",
          quote: "the",
        });
      },
    );

    expect(stateOf(events)).toMatchObject({
      state: "NO_EVIDENCE",
      diagnostics: { rejected: { QUOTE_TOO_SHORT: 1 } },
    });
    expect(
      events.filter((event) => event.type === "answer_delta"),
    ).toEqual([
      {
        type: "answer_delta",
        delta:
          "I couldn't find support for an answer in the relevant document passages.",
      },
    ]);
  });

  it("flags a quote that leaves out a negation in its sentence", async () => {
    const documentId = await createDocument(
      "The witness stated that he did not see the accused at the scene.",
    );

    const events = await run(
      documentId,
      "Did the witness see the accused?",
      async function* () {
        yield line({
          passage: 1,
          answer: "The witness saw the accused.",
          quote: "he did see the accused at the scene",
        });
        yield line({
          passage: 1,
          answer: "The witness saw the accused at the scene.",
          quote: "see the accused at the scene",
        });
      },
    );

    const citations = events.find((event) => event.type === "citations");
    expect(citations).toMatchObject({
      citations: [
        {
          warnings: ["NEGATION_OUTSIDE_QUOTE"],
          context: {
            text: "The witness stated that he did not see the accused at the scene.",
          },
        },
      ],
    });
    expect(stateOf(events)).toMatchObject({
      state: "PARTIAL",
      diagnostics: { flaggedClaims: 1, rejected: { QUOTE_NOT_FOUND: 1 } },
    });
  });

  it("rejects quotes that are real but not in the cited passage", async () => {
    const documentId = await createDocument(
      "The liability cap is AED 100,000 per claim.",
    );

    const events = await run(
      documentId,
      "What is the liability cap?",
      async function* () {
        yield line({
          passage: 2,
          answer: "The cap is AED 100,000.",
          quote: "The liability cap is AED 100,000 per claim.",
        });
        yield line({
          answer: "The cap is AED 100,000.",
          quote: "The liability cap is AED 100,000 per claim.",
        });
      },
    );

    expect(stateOf(events)).toMatchObject({
      state: "NO_EVIDENCE",
      diagnostics: {
        rejected: {
          INVALID_PASSAGE_REFERENCE: 1,
          MISSING_PASSAGE_REFERENCE: 1,
        },
      },
    });
  });

  it("reports unusable model output as MODEL_ERROR, not as no evidence", async () => {
    const documentId = await createDocument(
      "The liability cap is AED 100,000 per claim.",
    );

    const events = await run(
      documentId,
      "What is the liability cap?",
      async function* () {
        yield "```json\n{broken";
        yield "\n";
      },
    );

    expect(stateOf(events)).toMatchObject({
      state: "MODEL_ERROR",
      diagnostics: { malformedLines: 1 },
    });
  });

  it("marks an answer PARTIAL when the model stream fails after a claim", async () => {
    const documentId = await createDocument(
      "The liability cap is AED 100,000 per claim.",
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const events = await run(
      documentId,
      "What is the liability cap?",
      async function* () {
        yield line({
          passage: 1,
          answer: "The cap is AED 100,000.",
          quote: "The liability cap is AED 100,000 per claim.",
        });
        throw new Error("provider failed");
      },
    );

    errorSpy.mockRestore();
    expect(stateOf(events)).toMatchObject({
      state: "PARTIAL",
      diagnostics: { incompleteReason: "provider_error" },
    });
    expect((await getChatHistory(documentId))[1].status).toBe("PARTIAL");
  });

  it("counts repeated quotes without treating them as errors", async () => {
    const documentId = await createDocument(
      "The liability cap is AED 100,000 per claim.",
    );
    const claim = line({
      passage: 1,
      answer: "The cap is AED 100,000.",
      quote: "The liability cap is AED 100,000 per claim.",
    });

    const events = await run(documentId, "liability cap?", async function* () {
      yield claim;
      yield claim;
    });

    expect(stateOf(events)).toMatchObject({
      state: "ANSWERED",
      diagnostics: { acceptedClaims: 1, duplicateClaims: 1 },
    });
  });

  it("saves a cancelled answer as ABORTED with its accepted claims", async () => {
    const documentId = await createDocument(
      "The liability cap is AED 100,000 per claim. Payment is due within thirty days.",
    );

    const stream = streamAnswerQuestion(
      documentId,
      "What is the liability cap?",
      async function* () {
        yield line({
          passage: 1,
          answer: "The liability cap is AED 100,000.",
          quote: "The liability cap is AED 100,000 per claim.",
        });
        await new Promise(() => {});
      },
    );

    await stream.next();
    const firstDelta = await stream.next();

    expect(firstDelta.value).toEqual({
      type: "answer_delta",
      delta: "The liability cap is AED 100,000.",
    });

    await stream.return(undefined);

    const history = await getChatHistory(documentId);
    expect(history[1]).toMatchObject({
      status: "ABORTED",
      content: "The liability cap is AED 100,000.",
    });
  });

  it("rejects a missing or unready document without saving anything", async () => {
    const missingId = randomUUID();
    const processingId = await createDocument("Pending text.", "PROCESSING");

    const missing = await run(missingId, "Anything?", async function* () {});
    const processing = await run(processingId, "Anything?", async function* () {});

    expect(missing).toEqual([
      expect.objectContaining({ type: "error", code: "DOCUMENT_NOT_FOUND" }),
    ]);
    expect(processing).toEqual([
      expect.objectContaining({ type: "error", code: "DOCUMENT_NOT_READY" }),
    ]);
    expect(await getChatHistory(missingId)).toEqual([]);
    expect(await getChatHistory(processingId)).toEqual([]);
  });

  it("does not call the model when no passage matches, and explains a script mismatch", async () => {
    const englishId = await createDocument(
      "The liability cap is AED 100,000 per claim.",
    );
    const hindiId = await createDocument(
      "गवाह ने कहा कि उसने आरोपी को घटनास्थल पर देखा।",
    );
    const model = vi.fn(async function* () {});

    const english = await run(
      englishId,
      "Which jurisdiction governs?",
      model as unknown as ModelStream,
    );
    const hindi = await run(
      hindiId,
      "Who saw the accused?",
      model as unknown as ModelStream,
    );

    expect(model).not.toHaveBeenCalled();
    expect(stateOf(english)).toMatchObject({
      state: "NO_PASSAGES",
      diagnostics: { retrievalReason: "no_match" },
    });
    expect(stateOf(hindi)).toMatchObject({
      state: "NO_PASSAGES",
      diagnostics: { retrievalReason: "script_mismatch" },
    });
  });

  it("answers a Hindi question from a Hindi document", async () => {
    const text = "गवाह ने कहा कि उसने आरोपी को घटनास्थल पर देखा।";
    const documentId = await createDocument(text);

    const events = await run(
      documentId,
      "आरोपी को किसने देखा?",
      async function* () {
        yield line({
          passage: 1,
          answer: "गवाह ने आरोपी को देखा।",
          quote: "उसने आरोपी को घटनास्थल पर देखा।",
        });
      },
    );

    expect(stateOf(events)).toMatchObject({ state: "ANSWERED" });
  });

  it("reports a failed save instead of finishing silently", async () => {
    const documentId = await createDocument(
      "The liability cap is AED 100,000 per claim.",
    );
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(saveAssistantMessage).mockRejectedValueOnce(new Error("db down"));

    const events = await run(documentId, "liability cap?", async function* () {
      yield line({
        passage: 1,
        answer: "The cap is AED 100,000.",
        quote: "The liability cap is AED 100,000 per claim.",
      });
    });

    errorSpy.mockRestore();
    expect(events.at(-1)).toMatchObject({
      type: "error",
      code: "PERSIST_FAILED",
    });
    expect(events.some((event) => event.type === "done")).toBe(false);
  });
});
