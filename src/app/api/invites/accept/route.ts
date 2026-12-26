import { NextResponse } from "next/server";
import { z } from "zod";

import { isSameOrigin } from "@/server/auth/guard";
import { acceptInvite, InviteError } from "@/server/auth/invites";

export const runtime = "nodejs";

const bodySchema = z.object({
  token: z.string().min(1).max(200),
  name: z.string().trim().min(1).max(100),
  password: z.string().min(12).max(128),
});

/** Public endpoint; the invitation token is the credential. */
export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: "Cross-origin request refused." }, { status: 403 });
  }

  const body = bodySchema.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json(
      { error: "A name and a password of 12 to 128 characters are required." },
      { status: 400 },
    );
  }

  try {
    return NextResponse.json(await acceptInvite(body.data), { status: 201 });
  } catch (error) {
    if (error instanceof InviteError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    console.error("Invite acceptance failed", { error });
    return NextResponse.json({ error: "The invitation could not be accepted." }, { status: 500 });
  }
}
