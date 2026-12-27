import { NextResponse } from "next/server";
import { z } from "zod";

import { ALL_ROLES, requireActor } from "@/server/auth/guard";
import { audit, runAs, scoped } from "@/server/db/scope";

import { getDocumentWithStorageKey } from "@/server/documents/library";
import { getObjectStorage } from "@/server/documents/storage";

export const runtime = "nodejs";

const paramsSchema = z.object({ id: z.uuid() });

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { actor, response: denied } = await requireActor(request, ALL_ROLES);
  if (!actor) return denied;

  const parsed = paramsSchema.safeParse(await context.params);

  if (!parsed.success) {
    return NextResponse.json(
      { error: "A valid document id is required." },
      { status: 400 },
    );
  }

  try {
    const document = await runAs(actor, () => getDocumentWithStorageKey(parsed.data.id));

    if (!document) {
      return NextResponse.json(
        { error: "Document not found." },
        { status: 404 },
      );
    }

    await runAs(actor, () => scoped((tx) => audit(tx, "document.file_read", parsed.data.id)));

    const bytes = await getObjectStorage().get(document.storageKey);

    return new Response(Buffer.from(bytes), {
      status: 200,
      headers: {
        "Content-Type": document.mimeType,
        "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(document.filename)}`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("Document file request failed", { documentId: parsed.data.id, error });

    return NextResponse.json(
      { error: "The document file could not be loaded." },
      { status: 500 },
    );
  }
}
