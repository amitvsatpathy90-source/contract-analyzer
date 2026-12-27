import { randomUUID } from "node:crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import type { Actor, FirmRole } from "@/server/auth/guard";
import * as schema from "@/server/db/schema";

// Owner connection for seeding and assertions; bypasses row-level security.
export const ownerClient = postgres(process.env.TEST_OWNER_DATABASE_URL!, { max: 1 });
export const ownerDb = drizzle({ client: ownerClient, schema });

/** Creates a user with a membership in the given firm. */
export async function createMember(firmId: string, role: FirmRole): Promise<Actor & { email: string }> {
  const userId = randomUUID();
  const email = `${userId}@example.test`;
  await ownerDb.insert(schema.authUsers).values({ id: userId, name: "Test", email });
  await ownerDb.insert(schema.firmMemberships).values({ userId, firmId, role });
  return { userId, firmId, role, email };
}

/** Creates an isolated firm with an admin and one matter. */
export async function createTenant() {
  const firmId = randomUUID();
  const matterId = randomUUID();
  await ownerDb.insert(schema.firms).values({ id: firmId, name: firmId });
  await ownerDb.insert(schema.matters).values({ id: matterId, firmId, name: "Matter" });
  const actor = await createMember(firmId, "firm_admin");
  return { firmId, matterId, actor };
}
