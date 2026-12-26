import { createHash, randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

import { db } from "@/server/db/client";
import { authAccounts, authUsers, firmInvites, firmMemberships } from "@/server/db/schema";
import { getAuth } from "./auth";
import type { FirmRole } from "./guard";

const INVITE_TTL_MS = 48 * 60 * 60 * 1000;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Raised for unknown, expired, used or conflicting invitations. */
export class InviteError extends Error {}

/**
 * Creates a single-use invitation.
 *
 * @returns The raw token; it cannot be recovered later.
 */
export async function createInvite(input: {
  firmId: string;
  email: string;
  role: FirmRole;
}): Promise<string> {
  const token = randomBytes(32).toString("base64url");

  await db.insert(firmInvites).values({
    id: randomUUID(),
    firmId: input.firmId,
    email: input.email.toLowerCase(),
    role: input.role,
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + INVITE_TTL_MS),
  });

  return token;
}

/**
 * Consumes an invitation and creates the user, credential and membership atomically.
 *
 * @throws InviteError If the invitation cannot be used.
 */
export async function acceptInvite(input: {
  token: string;
  name: string;
  password: string;
}): Promise<{ email: string }> {
  const context = await getAuth().$context;
  const passwordHash = await context.password.hash(input.password); // outside the row lock

  return db.transaction(async (tx) => {
    const [invite] = await tx
      .select()
      .from(firmInvites)
      .where(eq(firmInvites.tokenHash, hashToken(input.token)))
      .for("update");

    if (!invite || invite.acceptedAt || invite.expiresAt < new Date()) {
      throw new InviteError("This invitation is invalid or has expired.");
    }

    const userId = randomUUID();
    const [user] = await tx
      .insert(authUsers)
      .values({ id: userId, name: input.name, email: invite.email, emailVerified: true })
      .onConflictDoNothing({ target: authUsers.email })
      .returning({ id: authUsers.id });

    if (!user) throw new InviteError("An account already exists for this email.");

    await tx.insert(authAccounts).values({
      id: randomUUID(),
      userId,
      accountId: userId,
      providerId: "credential",
      password: passwordHash,
    });
    await tx.insert(firmMemberships).values({ userId, firmId: invite.firmId, role: invite.role });
    await tx.update(firmInvites).set({ acceptedAt: new Date() }).where(eq(firmInvites.id, invite.id));

    return { email: invite.email };
  });
}
