import { createHmac, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import { POST as authPost } from "@/app/api/auth/[...all]/route";
import { GET as listDocuments, POST as upload } from "@/app/api/documents/route";
import { POST as invite } from "@/app/api/invites/route";
import { acceptInvite, createInvite } from "@/server/auth/invites";
import { postgresClient } from "@/server/db/client";
import { authUsers, firmMemberships, firms } from "@/server/db/schema";
import { ownerClient, ownerDb as db } from "../support/tenant";

const ORIGIN = "http://localhost";
const PASSWORD = "correct-horse-battery";
const firmId = randomUUID();
const emails: string[] = [];

function post(path: string, body: unknown, cookie = "", origin = ORIGIN) {
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin, cookie },
    body: JSON.stringify(body),
  });
}

const get = (cookie = "") => new Request(`${ORIGIN}/api/documents`, { headers: { cookie } });

const cookiesOf = (response: Response) =>
  response.headers.getSetCookie().filter((c) => !/Max-Age=0/i.test(c)).map((c) => c.split(";")[0]).join("; ");

// RFC 6238 code for the base32 secret in the otpauth URI.
function totp(uri: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...new URL(uri).searchParams.get("secret")!.replace(/=/g, "")]
    .map((c) => alphabet.indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const mac = createHmac("sha1", key).update(counter).digest();
  const offset = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

async function newUser(role: "firm_admin" | "lawyer" | "customer") {
  await db.insert(firms).values({ id: firmId, name: "Test Firm" }).onConflictDoNothing();
  const email = `${randomUUID()}@example.test`;
  emails.push(email);
  const token = await createInvite({ firmId, email, role });
  await acceptInvite({ token, name: "Test", password: PASSWORD });
  return { email, token };
}

const signIn = (email: string) =>
  authPost(post("/api/auth/sign-in/email", { email, password: PASSWORD }));

async function enrol(email: string) {
  const session = cookiesOf(await signIn(email));
  const enabled = await (await authPost(
    post("/api/auth/two-factor/enable", { password: PASSWORD }, session))).json();
  const verified = await authPost(
    post("/api/auth/two-factor/verify-totp", { code: totp(enabled.totpURI) }, session));
  expect(verified.status).toBe(200);
  return cookiesOf(verified);
}

afterAll(async () => {
  for (const email of emails) await db.delete(authUsers).where(eq(authUsers.email, email));
  await db.delete(firms).where(eq(firms.id, firmId));
  await postgresClient.end();
  await ownerClient.end();
});

describe("access control", () => {
  it("refuses anonymous requests", async () => {
    expect((await listDocuments(get())).status).toBe(401);
  });

  it("refuses public signup", async () => {
    const response = await authPost(post("/api/auth/sign-up/email",
      { email: "x@example.test", password: PASSWORD, name: "X" }));
    expect(response.status).toBe(400);
  });

  it("accepts an invitation only once", async () => {
    const { token } = await newUser("lawyer");
    await expect(acceptInvite({ token, name: "Again", password: PASSWORD })).rejects.toThrow(/invalid/);
  });

  it("requires MFA, then allows access and ends older sessions", async () => {
    const { email } = await newUser("lawyer");
    const passwordOnly = cookiesOf(await signIn(email));
    const blocked = await listDocuments(get(passwordOnly));
    expect(await blocked.json()).toMatchObject({ code: "MFA_REQUIRED" });

    const session = await enrol(email);
    expect((await listDocuments(get(session))).status).toBe(200);
    expect((await listDocuments(get(passwordOnly))).status).toBe(401);

    const challenge = await signIn(email);
    expect(await challenge.json()).toMatchObject({ twoFactorRedirect: true });
    expect((await listDocuments(get(cookiesOf(challenge)))).status).toBe(401);
  });

  it("refuses cross-origin and origin-less writes", async () => {
    const session = await enrol((await newUser("lawyer")).email);
    for (const origin of ["http://evil.test", ""]) {
      expect((await upload(post("/api/documents", {}, session, origin))).status).toBe(403);
    }
  });

  it("limits invites to firm admins and keeps customers out", async () => {
    const lawyer = await enrol((await newUser("lawyer")).email);
    const admin = await enrol((await newUser("firm_admin")).email);
    const customer = await enrol((await newUser("customer")).email);
    const body = { email: "new@example.test", role: "staff" };

    expect((await invite(post("/api/invites", body, lawyer))).status).toBe(403);
    expect((await invite(post("/api/invites", body, admin))).status).toBe(201);
    expect((await upload(post("/api/documents", {}, customer))).status).toBe(403);
  });

  it("revokes access as soon as membership is removed", async () => {
    const { email } = await newUser("lawyer");
    const session = await enrol(email);
    const [user] = await db.select().from(authUsers).where(eq(authUsers.email, email));
    await db.delete(firmMemberships).where(eq(firmMemberships.userId, user.id));
    expect((await listDocuments(get(session))).status).toBe(403);
  });
});
