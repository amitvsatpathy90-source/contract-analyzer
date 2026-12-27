import { NextResponse } from "next/server";
import { z } from "zod";

import { requireActor } from "@/server/auth/guard";
import { audit, runAs, scoped } from "@/server/db/scope";

import { getChatHistory } from "@/server/chat/history";
import {
  streamAnswerQuestion,
  type ChatStreamEvent,
} from "@/server/chat/service";
import { getDocument } from "@/server/documents/library";

export const runtime = "nodejs";

const requestSchema = z.object({
  documentId: z.uuid(),
  question: z.string().trim().min(1).max(4000),
});

function encodeEvent(event: ChatStreamEvent): Uint8Array {
  return new TextEncoder().encode(
    `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
  );
}

export async function GET(request: Request) {
  const { actor, response: denied } = await requireActor(request);
  if (!actor) return denied;

  const documentId = new URL(request.url).searchParams.get("documentId");
  const parsed = z.uuid().safeParse(documentId);

  if (!parsed.success) {
    return NextResponse.json(
      { error: "A valid documentId is required." },
      { status: 400 },
    );
  }

  try {
    if (!(await runAs(actor, () => getDocument(parsed.data)))) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }

    return NextResponse.json({
      messages: await runAs(actor, () => getChatHistory(parsed.data)),
    });
  } catch (error) {
    console.error("Chat history request failed", { error });

    return NextResponse.json(
      { error: "The chat history could not be loaded." },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const { actor, response: denied } = await requireActor(request);
  if (!actor) return denied;

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "The chat request must contain valid JSON." },
      { status: 400 },
    );
  }

  const parsed = requestSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: "A valid documentId and question are required." },
      { status: 400 },
    );
  }

  if (!(await runAs(actor, () => getDocument(parsed.data.documentId)))) {
    return NextResponse.json({ error: "Document not found." }, { status: 404 });
  }

  await runAs(actor, () => scoped((tx) => audit(tx, "chat.question", parsed.data.documentId)));

  const streamController = new AbortController();
  const abortStream = () => streamController.abort();
  request.signal.addEventListener("abort", abortStream, { once: true });

  let closed = false;
  // The actor scope follows the stream's async work.
  const stream = runAs(actor, () => new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const event of streamAnswerQuestion(
          parsed.data.documentId,
          parsed.data.question,
          undefined,
          streamController.signal,
        )) {
          if (streamController.signal.aborted) {
            break;
          }

          controller.enqueue(encodeEvent(event));
        }
      } finally {
        request.signal.removeEventListener("abort", abortStream);

        if (!closed) {
          closed = true;
          controller.close();
        }
      }
    },
    cancel() {
      streamController.abort();
    },
  }));

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

