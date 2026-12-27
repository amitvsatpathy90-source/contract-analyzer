import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";

import { db } from "@/server/db/client";
import { firmMemberships } from "@/server/db/schema";
import { getAppUrl, getAuth } from "./auth";

export type FirmRole = (typeof firmMemberships.$inferSelect)["role"];

export interface Actor {
  userId: string;
  firmId: string;
  role: FirmRole;
}

type GuardResult = { actor: Actor; response?: never } | { actor?: never; response: NextResponse };

// Customers are read-only and never see unreviewed answers.
export const ALL_ROLES: readonly FirmRole[] = ["firm_admin", "lawyer", "staff", "customer"];
const INTERNAL_ROLES: readonly FirmRole[] = ["firm_admin", "lawyer", "staff"];

function deny(status: number, error: string, code?: string): GuardResult {
  return { response: NextResponse.json({ error, code }, { status }) };
}

/** True when a write request comes from this application's own origin. */
export function isSameOrigin(request: Request): boolean {
  return request.headers.get("origin") === new URL(getAppUrl()).origin;
}

/**
 * Authorizes an API request: origin, session, membership, MFA and role.
 *
 * @param request Incoming request.
 * @param roles Roles allowed to call the route.
 * @returns The actor, or the error response to send.
 */
export async function requireActor(
  request: Request,
  roles: readonly FirmRole[] = INTERNAL_ROLES,
): Promise<GuardResult> {
  if (request.method !== "GET" && request.method !== "HEAD" && !isSameOrigin(request)) {
    return deny(403, "Cross-origin request refused.");
  }

  const session = await getAuth().api.getSession({ headers: request.headers });
  if (!session) return deny(401, "Sign in is required.");

  const [membership] = await db
    .select({ firmId: firmMemberships.firmId, role: firmMemberships.role })
    .from(firmMemberships)
    .where(eq(firmMemberships.userId, session.user.id))
    .limit(1);

  if (!membership) return deny(403, "You do not have access.");
  if (!session.user.twoFactorEnabled) {
    return deny(403, "Set up two-factor authentication first.", "MFA_REQUIRED");
  }
  if (!roles.includes(membership.role)) return deny(403, "You do not have access.");

  return { actor: { userId: session.user.id, ...membership } };
}
