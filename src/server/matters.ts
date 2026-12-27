import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";

import { audit, currentActor, scoped } from "@/server/db/scope";
import { authUsers, firmMemberships, matterMembers, matters } from "@/server/db/schema";

/** Matters visible to the current actor. */
export function listMatters() {
  return scoped((tx) =>
    tx.select({ id: matters.id, name: matters.name }).from(matters).orderBy(asc(matters.createdAt)));
}

/** False for unknown matters and matters the actor cannot see. */
export async function canSeeMatter(matterId: string): Promise<boolean> {
  const rows = await scoped((tx) =>
    tx.select({ id: matters.id }).from(matters).where(eq(matters.id, matterId)));
  return rows.length > 0;
}

export async function createMatter(name: string): Promise<{ id: string; name: string }> {
  const matter = { id: randomUUID(), name };
  await scoped(async (tx) => {
    await tx.insert(matters).values(matter);
    await audit(tx, "matter.create", matter.id);
  });
  return matter;
}

/**
 * Grants or removes a user's access to a matter.
 *
 * @returns False if the matter or a user in this firm is not found.
 */
export async function setMatterAccess(matterId: string, email: string, allowed: boolean): Promise<boolean> {
  if (!(await canSeeMatter(matterId))) return false;

  return scoped(async (tx) => {
    const [user] = await tx
      .select({ id: authUsers.id })
      .from(authUsers)
      .innerJoin(firmMemberships, eq(firmMemberships.userId, authUsers.id))
      .where(and(eq(authUsers.email, email.toLowerCase()), eq(firmMemberships.firmId, currentActor().firmId)));
    if (!user) return false;

    if (allowed) {
      await tx.insert(matterMembers).values({ matterId, userId: user.id }).onConflictDoNothing();
    } else {
      await tx.delete(matterMembers)
        .where(and(eq(matterMembers.matterId, matterId), eq(matterMembers.userId, user.id)));
    }
    await audit(tx, allowed ? "matter.member_add" : "matter.member_remove", `${matterId}:${user.id}`);
    return true;
  });
}
