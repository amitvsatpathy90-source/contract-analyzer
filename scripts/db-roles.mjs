// Creates or updates the restricted app login from DATABASE_URL.
import "dotenv/config";
import { pathToFileURL } from "node:url";
import postgres from "postgres";

/**
 * @param {string} ownerUrl Owner connection with CREATEROLE.
 * @param {string} appUrl Connection the application will use.
 */
export async function ensureAppLogin(ownerUrl, appUrl) {
  const app = new URL(appUrl);
  const role = decodeURIComponent(app.username);
  const password = decodeURIComponent(app.password);
  if (!/^[a-z_][a-z0-9_]*$/.test(role) || !password) throw new Error("DATABASE_URL needs a simple role name and password.");
  if (role === decodeURIComponent(new URL(ownerUrl).username)) throw new Error("App and owner roles must differ.");

  const sql = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  try {
    const [existing] = await sql`select rolsuper or rolbypassrls as unsafe from pg_roles where rolname = ${role}`;
    if (existing?.unsafe) throw new Error(`Role ${role} bypasses row-level security; use another name.`);
    // Non-superusers may not alter superuser attributes, so set them only on create.
    const clause = existing ? "alter role %I login password %L" : "create role %I login nosuperuser nobypassrls password %L";
    const [{ statement }] = await sql`select format(${clause}::text, ${role}::text, ${password}::text) as statement`;
    await sql.unsafe(statement);
    await sql.unsafe(`grant ca_app to ${role}`);
    await sql.unsafe(`grant ca_system to ${role} with inherit false, set true`);
  } finally {
    await sql.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { MIGRATION_DATABASE_URL, DATABASE_URL } = process.env;
  if (!MIGRATION_DATABASE_URL || !DATABASE_URL) throw new Error("MIGRATION_DATABASE_URL and DATABASE_URL are required.");
  await ensureAppLogin(MIGRATION_DATABASE_URL, DATABASE_URL);
  console.log("App role ready.");
}
