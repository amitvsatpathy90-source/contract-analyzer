import { eq } from "drizzle-orm";
import { z } from "zod";

import {
  ModelStreamIncompleteError,
  streamModelAnswer,
} from "@/server/ai/client";
import { scoped } from "@/server/db/scope";
import { documents } from "@/server/db/schema";
import {
  locateClaimQuote,
  type CitationContext,
  type CitationWarning,
  type ClaimRejection,
} from "@/server/documents/claim-evidence";
import { getUnreadablePages } from "@/server/documents/coverage";
import type { EvidenceMatch } from "@/server/documents/evidence";
import {
  dominantScript,
  retrieveChunks,
  type RetrievedChunk,
} from "@/server/documents/retrieval";

import { saveAssistantMessage, saveUserMessage } from "./history";

/**
 * A quote that was located as exact text inside a retrieved passage.
 * This does not prove the claim is supported; see `warnings` and `context`.
 */
export interface ChatCitation {
  documentId: string;
  quote: string;
  quoteLocated: true;
  /** 1-based number of the retrieved passage that contains the quote. */
  passage: number;
  /** Index among all matches of the quote in the document. */
  occurrence: number;
  matches: EvidenceMatch[];
  /** Full sentence around the quote, so omitted qualifiers are visible. */
  context: CitationContext;
  warnings: CitationWarning[];
}

export type AnswerState =
  | "ANSWERED"
  | "PARTIAL"
  | "NO_EVIDENCE"
  | "NO_PASSAGES"
  | "MODEL_ERROR"
  | "ABORTED";

export interface AnswerDiagnostics {
  passageCount: number;
  acceptedClaims: number;
  flaggedClaims: number;
  abstentions: number;
  duplicateClaims: number;
  malformedLines: number;
  rejected: Partial<Record<ClaimRejection, number>>;
  /** PDF pages with no text layer; they were not searched. */
  unreadablePages: number[];
  incompleteReason?: string;
  retrievalReason?: "no_match" | "script_mismatch";
}

export type ChatErrorCode =
  | "DOCUMENT_NOT_FOUND"
  | "DOCUMENT_NOT_READY"
  | "PERSIST_FAILED"
  | "INTERNAL";

export type ChatStreamEvent =
  | { type: "status"; status: string }
  | { type: "answer_delta"; delta: string }
  | { type: "citations"; citations: ChatCitation[] }
  | {
      type: "answer_state";
      state: AnswerState;
      message: string;
      diagnostics: AnswerDiagnostics;
    }
  | { type: "done" }
  | { type: "error"; code?: ChatErrorCode; message: string };

type ModelAnswerStream = (input: {
  question: string;
  chunks: RetrievedChunk[];
  signal?: AbortSignal;
}) => AsyncIterable<string>;

const NO_SUPPORT_ANSWER =
  "I couldn't find support for an answer in the relevant document passages.";

const STATE_MESSAGES: Record<AnswerState, string> = {
  ANSWERED: "Every claim has a quote located in the document.",
  PARTIAL:
    "Some claims were rejected, the model output was incomplete, or some pages were not searched. This answer may be missing information.",
  NO_EVIDENCE:
    "The model returned no claim with a quote that could be located in the retrieved passages.",
  NO_PASSAGES:
    "No passage in this document matched the question. If the document is in Hindi, ask the question in Hindi.",
  MODEL_ERROR: "The model response could not be used.",
  ABORTED: "The request was cancelled before an answer was completed.",
};

const streamingClaimSchema = z.object({
  answer: z.string(),
  quote: z.string(),
  passage: z.number().int().nonnegative().optional(),
});

function createDiagnostics(): AnswerDiagnostics {
  return {
    passageCount: 0,
    acceptedClaims: 0,
    flaggedClaims: 0,
    abstentions: 0,
    duplicateClaims: 0,
    malformedLines: 0,
    rejected: {},
    unreadablePages: [],
  };
}

/**
 * Describes a final state, noting pages that were not searched.
 */
function describeState(
  status: AnswerState,
  diagnostics: AnswerDiagnostics,
): string {
  const unreadable = diagnostics.unreadablePages.length;

  if (unreadable === 0 || status === "MODEL_ERROR" || status === "ABORTED") {
    return STATE_MESSAGES[status];
  }

  return `${STATE_MESSAGES[status]} ${unreadable} page(s) have no readable text and were not searched.`;
}

function parseStreamingClaim(line: string) {
  try {
    return streamingClaimSchema.safeParse(JSON.parse(line) as unknown);
  } catch {
    return { success: false as const };
  }
}

async function loadDocument(documentId: string) {
  const [document] = await scoped((tx) => tx
    .select({
      status: documents.status,
      extractedText: documents.extractedText,
      sourceMap: documents.sourceMap,
    })
    .from(documents)
    .where(eq(documents.id, documentId))
    .limit(1));

  return document;
}

function isScriptMismatch(documentText: string, question: string): boolean {
  const documentScript = dominantScript(documentText.slice(0, 20_000));
  const questionScript = dominantScript(question);

  return (
    documentScript !== "other" &&
    questionScript !== "other" &&
    documentScript !== questionScript
  );
}

/**
 * Streams an answer made only of claims whose quotes were located in the
 * retrieved passages, and always ends with an explicit, persisted state.
 *
 * Event order: status, answer_delta*, citations, answer_state, done.
 * `done` is sent only after the answer is saved; a failed save sends an
 * error event instead. Nothing is dropped silently: rejected and malformed
 * model output is counted in the diagnostics.
 */
export async function* streamAnswerQuestion(
  documentId: string,
  question: string,
  generateAnswer: ModelAnswerStream = streamModelAnswer,
  signal?: AbortSignal,
): AsyncGenerator<ChatStreamEvent> {
  const diagnostics = createDiagnostics();
  const citations: ChatCitation[] = [];
  const seenQuotes = new Set<string>();
  let answerText = "";
  let userMessageSaved = false;
  let persistAttempted = false;
  let failed = false;

  const persist = async (status: AnswerState): Promise<void> => {
    persistAttempted = true;
    await saveAssistantMessage({
      documentId,
      content: answerText || describeState(status, diagnostics),
      citations,
      status,
      diagnostics,
    });
  };

  const finalize = async function* (
    status: AnswerState,
  ): AsyncGenerator<ChatStreamEvent> {
    yield { type: "citations", citations };
    yield {
      type: "answer_state",
      state: status,
      message: describeState(status, diagnostics),
      diagnostics,
    };

    try {
      await persist(status);
    } catch (error) {
      console.error("Failed to persist chat answer", { documentId, error });
      yield {
        type: "error",
        code: "PERSIST_FAILED",
        message: "The answer could not be saved to the conversation history.",
      };
      return;
    }

    yield { type: "done" };
  };

  try {
    const document = await loadDocument(documentId);

    if (!document) {
      yield {
        type: "error",
        code: "DOCUMENT_NOT_FOUND",
        message: "The document does not exist.",
      };
      return;
    }

    if (document.status !== "READY" || !document.extractedText) {
      yield {
        type: "error",
        code: "DOCUMENT_NOT_READY",
        message: "The document is not ready for questions.",
      };
      return;
    }

    const documentText = document.extractedText;
    diagnostics.unreadablePages = getUnreadablePages(document.sourceMap).slice(0, 100);

    await saveUserMessage(documentId, question);
    userMessageSaved = true;

    yield { type: "status", status: "Generating answer..." };

    const retrieval = await retrieveChunks({
      documentIds: [documentId],
      query: question,
    });
    diagnostics.passageCount = retrieval.chunks.length;

    if (retrieval.chunks.length === 0) {
      diagnostics.retrievalReason = isScriptMismatch(documentText, question)
        ? "script_mismatch"
        : "no_match";
      answerText = NO_SUPPORT_ANSWER;
      yield { type: "answer_delta", delta: answerText };
      yield* finalize("NO_PASSAGES");
      return;
    }

    /** Validates one model line; returns the answer text to emit, if accepted. */
    const processLine = (line: string): string | null => {
      const trimmed = line.trim();

      if (!trimmed || trimmed.startsWith("```")) {
        return null;
      }

      const parsed = parseStreamingClaim(trimmed);

      if (!parsed.success) {
        diagnostics.malformedLines += 1;
        return null;
      }

      const answer = parsed.data.answer.trim();
      const quote = parsed.data.quote.trim();

      const reject = (reason: ClaimRejection): null => {
        diagnostics.rejected[reason] = (diagnostics.rejected[reason] ?? 0) + 1;
        return null;
      };

      if (!quote) {
        diagnostics.abstentions += 1; // empty quote means the model abstained
        return null;
      }

      if (!answer) {
        return reject("EMPTY_ANSWER");
      }

      const quoteKey = quote.replace(/\s+/g, " ");

      if (seenQuotes.has(quoteKey)) {
        diagnostics.duplicateClaims += 1;
        return null;
      }

      const located = locateClaimQuote({
        documentId,
        documentText,
        quote,
        passageNumber: parsed.data.passage,
        passages: retrieval.chunks,
      });

      if (!located.ok) {
        return reject(located.reason);
      }

      seenQuotes.add(quoteKey);
      diagnostics.acceptedClaims += 1;

      if (located.warnings.length > 0) {
        diagnostics.flaggedClaims += 1;
      }

      citations.push({
        documentId,
        quote,
        quoteLocated: true,
        passage: parsed.data.passage as number,
        occurrence: located.occurrence,
        matches: [located.match],
        context: located.context,
        warnings: located.warnings,
      });

      const delta = answerText ? `\n${answer}` : answer;
      answerText += delta;
      return delta;
    };

    let buffer = "";
    let streamFailure: string | undefined;

    try {
      for await (const delta of generateAnswer({
        question,
        chunks: retrieval.chunks,
        signal,
      })) {
        if (signal?.aborted) {
          return;
        }

        buffer += delta;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          const answerDelta = processLine(line);

          if (answerDelta) {
            yield { type: "answer_delta", delta: answerDelta };
          }
        }
      }
    } catch (error) {
      if (signal?.aborted) {
        return;
      }

      streamFailure =
        error instanceof ModelStreamIncompleteError
          ? `finish_reason:${error.finishReason}`
          : "provider_error";
      console.error("Model stream failed", { documentId, streamFailure });
    }

    if (signal?.aborted) {
      return;
    }

    const finalDelta = processLine(buffer);

    if (finalDelta) {
      yield { type: "answer_delta", delta: finalDelta };
    }

    const rejectedTotal = Object.values(diagnostics.rejected).reduce(
      (sum, count) => sum + (count ?? 0),
      0,
    );

    if (streamFailure) {
      diagnostics.incompleteReason = streamFailure;
    }

    let status: AnswerState;

    if (diagnostics.acceptedClaims > 0) {
      status =
        rejectedTotal > 0 ||
        diagnostics.malformedLines > 0 ||
        diagnostics.unreadablePages.length > 0 ||
        streamFailure
          ? "PARTIAL"
          : "ANSWERED";
    } else if (
      streamFailure ||
      (diagnostics.malformedLines > 0 &&
        diagnostics.abstentions === 0 &&
        rejectedTotal === 0)
    ) {
      status = "MODEL_ERROR"; // unusable output is not the same as no evidence
    } else {
      status = "NO_EVIDENCE";
      answerText = NO_SUPPORT_ANSWER;
      yield { type: "answer_delta", delta: answerText };
    }

    yield* finalize(status);
  } catch (error) {
    if (signal?.aborted) {
      return;
    }

    failed = true;
    console.error("Chat stream failed", { documentId, error });
    yield {
      type: "error",
      code: "INTERNAL",
      message: "The question could not be answered.",
    };
  } finally {
    if (userMessageSaved && !persistAttempted) {
      // Cancelled or failed before a final state: save what exists, labelled.
      try {
        await persist(failed ? "MODEL_ERROR" : "ABORTED");
      } catch (error) {
        console.error("Failed to persist interrupted chat answer", {
          documentId,
          error,
        });
      }
    }
  }
}
