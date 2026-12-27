import { NextResponse } from "next/server";
import { z } from "zod";

import { ALL_ROLES, requireActor } from "@/server/auth/guard";
import { runAs } from "@/server/db/scope";

import { deleteDocument, getDocument } from "@/server/documents/library";

export const runtime = "nodejs";

const paramsSchema = z.object({ id: z.uuid() });

function parseParams(params: { id: string }) {
  return paramsSchema.safeParse(params);
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { actor, response: denied } = await requireActor(request, ALL_ROLES);
  if (!actor) return denied;

  const parsed = parseParams(await context.params);

  if (!parsed.success) {
    return NextResponse.json(
      { error: "A valid document id is required." },
      { status: 400 },
    );
  }

  try {
    const document = await runAs(actor, () => getDocument(parsed.data.id));

    if (!document) {
      return NextResponse.json(
        { error: "Document not found." },
        { status: 404 },
      );
    }

    return NextResponse.json({ document });
  } catch (error) {
    console.error("Document request failed", { documentId: parsed.data.id, error });

    return NextResponse.json(
      { error: "The document could not be loaded." },
      { status: 500 },
    );
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { actor, response: denied } = await requireActor(request);
  if (!actor) return denied;

  const parsed = parseParams(await context.params);

  if (!parsed.success) {
    return NextResponse.json(
      { error: "A valid document id is required." },
      { status: 400 },
    );
  }

  try {
    const result = await runAs(actor, () => deleteDocument(parsed.data.id));

    if (result.status === "not_found") {
      return NextResponse.json(
        { error: "Document not found." },
        { status: 404 },
      );
    }

    if (result.status === "busy") {
      return NextResponse.json(
        { error: "The document is still being processed." },
        { status: 409 },
      );
    }

    return NextResponse.json({
      deleted: true,
      objectDeleted: result.objectDeleted,
    });
  } catch (error) {
    console.error("Document deletion failed", { documentId: parsed.data.id, error });

    return NextResponse.json(
      { error: "The document could not be deleted." },
      { status: 500 },
    );
  }
}
