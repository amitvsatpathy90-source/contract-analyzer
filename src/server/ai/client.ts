import OpenAI from "openai";

import type { RetrievedChunk } from "@/server/documents/retrieval";

export interface ModelAnswerInput {
  question: string;
  chunks: RetrievedChunk[];
  signal?: AbortSignal;
}

/**
 * Raised when the model stream ends without a normal stop, for example
 * because the output hit the token limit or was filtered.
 */
export class ModelStreamIncompleteError extends Error {
  constructor(readonly finishReason: string) {
    super(`The model stream ended without a normal stop: ${finishReason}.`);
    this.name = "ModelStreamIncompleteError";
  }
}

let client: OpenAI | undefined;

function getClient(): OpenAI {
  if (client) {
    return client;
  }

  const apiKey = process.env.AI_API_KEY;
  const baseURL = process.env.AI_BASE_URL || undefined;

  if (!apiKey) {
    throw new Error("AI_API_KEY is required.");
  }

  client = new OpenAI({
    apiKey,
    baseURL,
  });

  return client;
}

function getModel(): string {
  const model = process.env.AI_MODEL;

  if (!model) {
    throw new Error("AI_MODEL is required.");
  }

  return model;
}

/**
 * Streams newline-delimited JSON claims, each citing a numbered passage.
 *
 * @throws ModelStreamIncompleteError if the stream does not end with a normal stop.
 */
export async function* streamModelAnswer({
  question,
  chunks,
  signal,
}: ModelAnswerInput): AsyncGenerator<string> {
  const context = chunks
    .map((chunk, index) => `[Passage ${index + 1}]\n${chunk.text}`)
    .join("\n\n");

  const stream = await getClient().chat.completions.create(
    {
      model: getModel(),
      messages: [
        {
          role: "system",
          content:
            "Answer the user's question using only the supplied document passages. " +
            "Stream newline-delimited JSON objects only. Each object must contain " +
            "three fields: passage (the integer number of the supplied passage), " +
            "answer (one supported answer sentence or clause), and quote (exact " +
            "verbatim text from that passage that supports the answer). The quote " +
            "must be a complete sentence or clause copied exactly, including any " +
            "negation, condition or exception that qualifies the statement. " +
            "Do not emit markdown, code fences, commentary, page numbers, offsets, " +
            "or invented source locations. Emit each object on its own line. " +
            "If the passages do not support an answer, emit one object with the " +
            "support message as answer, an empty quote and passage 0.",
        },
        {
          role: "user",
          content: `Question:\n${question}\n\nDocument passages:\n${context}`,
        },
      ],
      stream: true,
    },
    { signal },
  );

  let finishReason: string | null | undefined;

  for await (const chunk of stream) {
    const choice = chunk.choices[0];

    if (choice?.finish_reason) {
      finishReason = choice.finish_reason;
    }

    const delta = choice?.delta?.content;

    if (delta) {
      yield delta;
    }
  }

  if (finishReason !== "stop") {
    throw new ModelStreamIncompleteError(finishReason ?? "none");
  }
}
