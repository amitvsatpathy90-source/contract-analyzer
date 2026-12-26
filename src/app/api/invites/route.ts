import { NextResponse } from "next/server";
import { z } from "zod";

import { getAppUrl } from "@/server/auth/auth";
import { requireActor } from "@/server/auth/guard";
import { createInvite } from "@/server/auth/invites";

export const runtime = "nodejs";

const bodySchema = z.object({
  email: z.email(),
  role: z.enum(["firm_admin", "lawyer", "staff", "customer"]),
});

/** Lets a firm admin invite a user into their own firm. */
export async function POST(request: Request) {
  const { actor, response } = await requireActor(request, ["firm_admin"]);
  if (!actor) return response;

  const body = bodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: "A valid email and role are required." }, { status: 400 });
  }

  const token = await createInvite({ firmId: actor.firmId, ...body.data });

  return NextResponse.json(
    { inviteUrl: `${getAppUrl()}/accept-invite#${token}` }, // fragment stays out of server logs
    { status: 201, headers: { "Cache-Control": "no-store" } },
  );
}
