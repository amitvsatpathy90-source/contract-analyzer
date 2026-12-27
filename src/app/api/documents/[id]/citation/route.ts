import { NextResponse } from "next/server";
import { z } from "zod";

import { ALL_ROLES, requireActor } from "@/server/auth/guard";
import { runAs } from "@/server/db/scope";

import { resolveCitationTarget } from "@/server/documents/citation-location";

export const runtime = "nodejs";

const paramsSchema = z.object({ id: z.uuid() });

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { actor, response: denied } = await requireActor(request, ALL_ROLES);
  if (!actor) return denied;

  const parsedParams = paramsSchema.safeParse(await context.params);

  if (!parsedParams.success) {
    return NextResponse.json(
      { error: "A valid document id is required." },
      { status: 400 },
    );
  }

  const searchParams = new URL(request.url).searchParams;
  const parsedQuote = z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .safeParse(searchParams.get("quote"));
  const parsedOccurrence = z.coerce
    .number()
    .int()
    .nonnegative()
    .safeParse(searchParams.get("occurrence") ?? "0");

  if (!parsedQuote.success) {
    return NextResponse.json(
      { error: "A valid citation quote is required." },
      { status: 400 },
    );
  }

  if (!parsedOccurrence.success) {
    return NextResponse.json(
      { error: "A valid citation occurrence is required." },
      { status: 400 },
    );
  }

  try {
    const target = await runAs(actor, () => resolveCitationTarget(
      parsedParams.data.id,
      parsedQuote.data,
      parsedOccurrence.data,
    ));

    if (!target) {
      return NextResponse.json(
        { error: "The requested citation could not be verified." },
        { status: 404 },
      );
    }

    return NextResponse.json({ target });
  } catch (error) {
    console.error("Citation target request failed", {
      documentId: parsedParams.data.id,
      error,
    });

    return NextResponse.json(
      { error: "The citation target could not be resolved." },
      { status: 500 },
    );
  }
}
