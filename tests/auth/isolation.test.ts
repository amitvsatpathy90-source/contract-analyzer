import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { requireActor, type Actor } from "@/server/auth/guard";
import { db, postgresClient } from "@/server/db/client";
import { asSystem, runAs, scoped } from "@/server/db/scope";
import { auditLog, documentChunks, documents, matterMembers, matters, messages } from "@/server/db/schema";
import { listMatters, setMatterAccess } from "@/server/matters";
import { DELETE, GET as getOne } from "@/app/api/documents/[id]/route";
import { GET as list, POST as upload } from "@/app/api/documents/route";
import { GET as file } from "@/app/api/documents/[id]/file/route";
import { GET as citation } from "@/app/api/documents/[id]/citation/route";
import { GET as history, POST as chat } from "@/app/api/chat/route";
import { createMember, createTenant, ownerClient, ownerDb } from "../support/tenant";

// Real routes and database; only the session lookup is replaced.
vi.mock("@/server/auth/guard", async (original) => ({
  ...(await original<typeof import("@/server/auth/guard")>()),
  requireActor: vi.fn(),
}));

const a = await createTenant();
const b = await createTenant();
const documentId = randomUUID();

function actAs(actor: Actor) {
  vi.mocked(requireActor).mockResolvedValue({ actor });
}

const context = { params: Promise.resolve({ id: documentId }) };
const url = `http://localhost/api/documents/${documentId}`;
const chatUrl = `http://localhost/api/chat?documentId=${documentId}`;

const probes: Record<string, () => Promise<Response>> = {
  get: () => getOne(new Request(url), context),
  file: () => file(new Request(`${url}/file`), context),
  citation: () => citation(new Request(`${url}/citation?quote=secret`), context),
  history: () => history(new Request(chatUrl)),
  chat: () => chat(new Request("http://localhost/api/chat", {
    method: "POST",
    body: JSON.stringify({ documentId, question: "secret?" }),
  })),
  delete: () => DELETE(new Request(url, { method: "DELETE" }), context),
};

beforeAll(async () => {
  await ownerDb.insert(documents).values({
    id: documentId, firmId: a.firmId, matterId: a.matterId, filename: "a.pdf",
    mimeType: "application/pdf", status: "READY", storageKey: `test/${documentId}`,
    extractedText: "secret clause",
  });
  await ownerDb.insert(documentChunks).values({
    id: randomUUID(), documentId, chunkIndex: 0, text: "secret clause",
    startOffset: 0, endOffset: 13, tokenEstimate: 3,
  });
  await ownerDb.insert(messages).values({
    id: randomUUID(), documentIds: [documentId], role: "USER", content: "secret question",
  });
});

afterAll(async () => {
  await postgresClient.end();
  await ownerClient.end();
});

describe("tenant isolation", () => {
  it("runs as a role that cannot bypass row-level security", async () => {
    const [role] = await db.execute(
      sql`select rolsuper, rolbypassrls from pg_roles where rolname = current_user`);
    expect(role).toMatchObject({ rolsuper: false, rolbypassrls: false });
  });

  it("returns no tenant rows without a context", async () => {
    expect(await db.select().from(documents)).toEqual([]);
    expect(await db.select().from(documentChunks)).toEqual([]);
    expect(await db.select().from(messages)).toEqual([]);
    expect(await db.select().from(matters)).toEqual([]);
  });

  it("hides another firm's document on every route", async () => {
    actAs(b.actor);
    for (const [name, probe] of Object.entries(probes)) {
      expect((await probe()).status, name).toBe(404);
    }
    expect((await (await list(new Request("http://localhost/api/documents"))).json()).documents).toEqual([]);
  });

  it("hides a matter from a same-firm lawyer until access is granted, and after removal", async () => {
    const lawyer = await createMember(a.firmId, "lawyer");
    actAs(lawyer);
    expect((await probes.get()).status).toBe(404);

    await runAs(a.actor, () => setMatterAccess(a.matterId, lawyer.email, true));
    expect((await probes.get()).status).toBe(200);
    expect(await runAs(lawyer, listMatters)).toHaveLength(1);

    await runAs(a.actor, () => setMatterAccess(a.matterId, lawyer.email, false));
    expect((await probes.get()).status).toBe(404);
  });

  it("refuses upload into another firm's matter", async () => {
    actAs(b.actor);
    const body = new FormData();
    body.set("matterId", a.matterId);
    body.set("file", new File(["x"], "x.pdf", { type: "application/pdf" }));
    const response = await upload(new Request("http://localhost/api/documents", { method: "POST", body }));
    expect(response.status).toBe(404);
  });

  it("blocks cross-firm writes in the database itself", async () => {
    await expect(runAs(b.actor, () => scoped((tx) => tx.insert(documents).values({
      id: randomUUID(), matterId: a.matterId, filename: "x", mimeType: "x", status: "READY", storageKey: randomUUID(),
    })))).rejects.toThrow();
    await expect(runAs(b.actor, () => scoped((tx) =>
      tx.insert(matterMembers).values({ matterId: a.matterId, userId: b.actor.userId })))).rejects.toThrow();
    expect(await runAs(b.actor, () => setMatterAccess(a.matterId, b.actor.email, true))).toBe(false);
  });

  it("keeps customers read-only and away from chat rows", async () => {
    const customer = await createMember(a.firmId, "customer");
    await runAs(a.actor, () => setMatterAccess(a.matterId, customer.email, true));

    await runAs(customer, async () => {
      expect(await scoped((tx) => tx.select().from(documents))).toHaveLength(1);
      expect(await scoped((tx) => tx.select().from(messages))).toEqual([]);
      const changed = await scoped((tx) =>
        tx.delete(documents).where(eq(documents.id, documentId)).returning());
      expect(changed).toEqual([]);
    });
  });

  it("limits the system role to housekeeping columns", async () => {
    await expect(asSystem((tx) => tx.select().from(documents))).rejects.toThrow();
    await expect(asSystem((tx) => tx.select().from(messages))).rejects.toThrow();
  });

  it("keeps the audit log append-only for the app", async () => {
    await runAs(a.actor, () => setMatterAccess(a.matterId, a.actor.email, true));
    const entries = await runAs(a.actor, () => scoped((tx) => tx.select().from(auditLog)));
    expect(entries.length).toBeGreaterThan(0);
    await expect(runAs(a.actor, () => scoped((tx) => tx.delete(auditLog)))).rejects.toThrow();
  });
});
