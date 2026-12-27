import { NextResponse } from "next/server";
import { z } from "zod";

import { ALL_ROLES, requireActor } from "@/server/auth/guard";
import { runAs } from "@/server/db/scope";

import {
  DocumentIngestionError,
  ingestDocument,
} from "@/server/documents/ingestion";
import {
  listDocuments,
  runDocumentHousekeeping,
} from "@/server/documents/library";
import {
  DocumentValidationError,
  getMaxUploadBytes,
  UploadTooLargeError,
} from "@/server/documents/validation";
import { canSeeMatter } from "@/server/matters";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const { actor, response: denied } = await requireActor(request, ALL_ROLES);
  if (!actor) return denied;

  try {
    return NextResponse.json({ documents: await runAs(actor, listDocuments) });
  } catch (error) {
    console.error("Document library request failed", { error });

    return NextResponse.json(
      { error: "The document library could not be loaded." },
      { status: 500 },
    );
  }
}

// Multipart framing adds a little to the file size.
const MULTIPART_OVERHEAD_BYTES = 1024 * 1024;

export async function POST(request: Request) {
  const { actor, response: denied } = await requireActor(request);
  if (!actor) return denied;

  const declaredLength = Number(request.headers.get("content-length"));
  const maxBytes = getMaxUploadBytes();

  if (
    Number.isFinite(declaredLength) &&
    declaredLength > maxBytes + MULTIPART_OVERHEAD_BYTES
  ) {
    return NextResponse.json(
      { error: new UploadTooLargeError(maxBytes).message },
      { status: 413 },
    ); // rejected before the body is read
  }

  let formData: FormData;

  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      { error: "The upload request could not be read." },
      { status: 400 },
    );
  }

  const value = formData.get("file");

  if (!(value instanceof File)) {
    return NextResponse.json(
      { error: "A PDF or DOCX file is required." },
      { status: 400 },
    );
  }

  const matterId = z.uuid().safeParse(formData.get("matterId"));

  if (!matterId.success) {
    return NextResponse.json({ error: "A valid matterId is required." }, { status: 400 });
  }

  if (!(await runAs(actor, () => canSeeMatter(matterId.data)))) {
    return NextResponse.json({ error: "Matter not found." }, { status: 404 });
  }

  await runDocumentHousekeeping();

  try {
    const document = await runAs(actor, () => ingestDocument(matterId.data, value));

    return NextResponse.json({ document }, { status: 201 });
  } catch (error) {
    if (error instanceof UploadTooLargeError) {
      return NextResponse.json({ error: error.message }, { status: 413 });
    }

    if (error instanceof DocumentValidationError) {
      return NextResponse.json(
        { error: error.message },
        { status: 400 },
      );
    }

    if (error instanceof DocumentIngestionError) {
      return NextResponse.json(
        {
          error: error.message,
          documentId: error.documentId,
        },
        { status: error.statusCode },
      );
    }

    return NextResponse.json(
      { error: "The document could not be processed." },
      { status: 500 },
    );
  }
}
