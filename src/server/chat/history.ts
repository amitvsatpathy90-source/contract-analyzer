import { randomUUID } from "node:crypto";
import { arrayContains, asc } from "drizzle-orm";

import { scoped } from "@/server/db/scope";
import { messages } from "@/server/db/schema";
import type {
  AnswerDiagnostics,
  AnswerState,
  ChatCitation,
} from "./service";

export interface ChatHistoryMessage {
  id: string;
  role: "USER" | "ASSISTANT";
  content: string;
  citations: ChatCitation[];
  status: AnswerState | null;
  diagnostics: AnswerDiagnostics | null;
  createdAt: Date;
}

export async function saveUserMessage(
  documentId: string,
  content: string,
): Promise<void> {
  await scoped((tx) => tx.insert(messages).values({
    id: randomUUID(),
    documentIds: [documentId],
    role: "USER",
    content,
  }));
}

/**
 * Persists an assistant answer with its final state and claim diagnostics.
 */
export async function saveAssistantMessage(input: {
  documentId: string;
  content: string;
  citations: ChatCitation[];
  status: AnswerState;
  diagnostics: AnswerDiagnostics;
}): Promise<void> {
  await scoped((tx) => tx.insert(messages).values({
    id: randomUUID(),
    documentIds: [input.documentId],
    role: "ASSISTANT",
    content: input.content,
    citations: input.citations,
    status: input.status,
    diagnostics: input.diagnostics,
  }));
}

export async function getChatHistory(
  documentId: string,
): Promise<ChatHistoryMessage[]> {
  const rows = await scoped((tx) => tx
    .select({
      id: messages.id,
      role: messages.role,
      content: messages.content,
      citations: messages.citations,
      status: messages.status,
      diagnostics: messages.diagnostics,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .where(arrayContains(messages.documentIds, [documentId]))
    .orderBy(asc(messages.createdAt)));

  return rows.map((row) => ({
    id: row.id,
    role: row.role,
    content: row.content,
    citations: Array.isArray(row.citations)
      ? (row.citations as ChatCitation[])
      : [],
    status: row.status,
    diagnostics: (row.diagnostics as AnswerDiagnostics | null) ?? null,
    createdAt: row.createdAt,
  }));
}
