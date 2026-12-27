import { NextResponse } from "next/server";
import { z } from "zod";

import { ALL_ROLES, requireActor } from "@/server/auth/guard";
import { runAs } from "@/server/db/scope";
import { createMatter, listMatters } from "@/server/matters";

export const runtime = "nodejs";

const bodySchema = z.object({ name: z.string().trim().min(1).max(200) });

export async function GET(request: Request) {
  const { actor, response } = await requireActor(request, ALL_ROLES);
  if (!actor) return response;

  return NextResponse.json({ matters: await runAs(actor, listMatters) });
}

export async function POST(request: Request) {
  const { actor, response } = await requireActor(request, ["firm_admin"]);
  if (!actor) return response;

  const body = bodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "A matter name is required." }, { status: 400 });

  const matter = await runAs(actor, () => createMatter(body.data.name));
  return NextResponse.json({ matter }, { status: 201 });
}
