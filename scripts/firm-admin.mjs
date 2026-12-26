// Operator tool: bootstrap the first firm admin, or revoke a user.
// Usage: pnpm firm:bootstrap "<firm>" <email>  |  pnpm firm:revoke <email>
import "dotenv/config";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import postgres from "postgres";

const [command, ...args] = process.argv.slice(2);
const { DATABASE_URL, BETTER_AUTH_URL } = process.env;
if (!DATABASE_URL || !BETTER_AUTH_URL) throw new Error("DATABASE_URL and BETTER_AUTH_URL are required.");

const sql = postgres(DATABASE_URL, { max: 1 });

try {
  if (command === "bootstrap" && args.length === 2) {
    const [name, email] = args;
    const token = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(token).digest("hex");

    await sql.begin(async (tx) => {
      await tx`lock table firms in exclusive mode`;
      let [firm] = await tx`select id, name from firms limit 1`;
      // One firm only until documents are isolated per firm.
      if (firm && firm.name !== name) throw new Error(`Only one firm is supported: ${firm.name}`);
      if (!firm) [firm] = await tx`insert into firms (id, name) values (${randomUUID()}, ${name}) returning id`;
      await tx`insert into firm_invites (id, firm_id, email, role, token_hash, expires_at)
        values (${randomUUID()}, ${firm.id}, ${email.toLowerCase()}, 'firm_admin', ${tokenHash}, now() + interval '48 hours')`;
    });
    console.log(`Invite link (48h, single use): ${BETTER_AUTH_URL}/accept-invite#${token}`);
  } else if (command === "revoke" && args.length === 1) {
    const email = args[0].toLowerCase();
    await sql.begin(async (tx) => {
      await tx`delete from firm_invites where email = ${email} and accepted_at is null`;
      const users = await tx`delete from auth_users where email = ${email} returning id`; // cascades
      console.log(users.length ? "User removed; sessions ended." : "No user; pending invites removed.");
    });
  } else {
    throw new Error('Usage: bootstrap "<firm>" <email> | revoke <email>');
  }
} finally {
  await sql.end();
}
