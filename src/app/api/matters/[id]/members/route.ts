import { NextResponse } from "next/server";
import { z } from "zod";

import { requireActor } from "@/server/auth/guard";
import { runAs } from "@/server/db/scope";
import { setMatterAccess } from "@/server/matters";

export const runtime = "nodejs";

const schema = z.object({ id: z.uuid(), email: z.email() });

type Context = { params: Promise<{ id: string }> };

async function change(request: Request, context: Context, allowed: boolean) {
  const { actor, response } = await requireActor(request, ["firm_admin"]);
  if (!actor) return response;

  const body = await request.json().catch(() => null);
  const input = schema.safeParse({ id: (await context.params).id, email: body?.email });
  if (!input.success) {
    return NextResponse.json({ error: "A valid matter id and email are required." }, { status: 400 });
  }

  const found = await runAs(actor, () => setMatterAccess(input.data.id, input.data.email, allowed));
  return found
    ? NextResponse.json({ ok: true })
    : NextResponse.json({ error: "Matter or user not found." }, { status: 404 });
}

export const POST = (request: Request, context: Context) => change(request, context, true);
export const DELETE = (request: Request, context: Context) => change(request, context, false);
