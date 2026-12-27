import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";

import type { Actor } from "@/server/auth/guard";
import { db } from "./client";
import { auditLog } from "./schema";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const actorStore = new AsyncLocalStorage<Actor>();

/** Runs work on behalf of an authorized actor. */
export function runAs<T>(actor: Actor, work: () => T): T {
  return actorStore.run(actor, work);
}

/** @throws If called outside {@link runAs}. */
export function currentActor(): Actor {
  const actor = actorStore.getStore();
  if (!actor) throw new Error("No actor in scope; tenant data access refused.");
  return actor;
}

let restricted: Promise<void> | undefined;

// A superuser or BYPASSRLS login would silently disable isolation.
function assertRestrictedRole(): Promise<void> {
  restricted ??= db
    .execute(sql`select 1 from pg_roles where rolname = current_user and (rolsuper or rolbypassrls)`)
    .then((rows) => {
      if (rows.length > 0) throw new Error("DATABASE_URL must not bypass row-level security.");
    })
    .catch((error) => {
      restricted = undefined;
      throw error;
    });
  return restricted;
}

/**
 * Runs a transaction limited to the current actor's firm and matters.
 *
 * @param work Queries to run; keep it short, never across model or storage calls.
 */
export async function scoped<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  const actor = currentActor();
  await assertRestrictedRole();

  return db.transaction(async (tx) => {
    // Transaction-local, so pooled connections carry nothing over.
    await tx.execute(sql`select set_config('app.firm_id', ${actor.firmId}, true),
      set_config('app.user_id', ${actor.userId}, true), set_config('app.role', ${actor.role}, true)`);
    return work(tx);
  });
}

/**
 * Runs a housekeeping transaction as the narrow cross-firm role.
 *
 * @param work Stale-upload or deletion-queue queries only.
 */
export async function asSystem<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  await assertRestrictedRole();

  return db.transaction(async (tx) => {
    await tx.execute(sql`set local role ca_system`);
    return work(tx);
  });
}

/** Records a sensitive action in the caller's transaction. */
export async function audit(tx: Tx, action: string, targetId: string): Promise<void> {
  await tx.insert(auditLog).values({ id: randomUUID(), userId: currentActor().userId, action, targetId });
}
