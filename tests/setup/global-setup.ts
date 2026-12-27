import path from "node:path";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

import { ensureAppLogin } from "../../scripts/db-roles.mjs";
import { resolveAppTestDatabaseUrl, resolveTestDatabaseUrl } from "./test-database";

/**
 * Creates the test database if missing and applies all migrations.
 * Needs a role with CREATEDB on the target server.
 */
export default async function setup(): Promise<void> {
  const testUrl = new URL(resolveTestDatabaseUrl());
  const databaseName = testUrl.pathname.slice(1); // validated as [a-z0-9_]+_test

  const adminUrl = new URL(testUrl);
  adminUrl.pathname = "/postgres";

  const admin = postgres(adminUrl.toString(), { max: 1, onnotice: () => {} });

  try {
    const existing = await admin`
      select 1 from pg_database where datname = ${databaseName}
    `;

    if (existing.length === 0) {
      await admin.unsafe(`create database "${databaseName}"`);
    }
  } finally {
    await admin.end();
  }

  const client = postgres(testUrl.toString(), { max: 1, onnotice: () => {} });

  try {
    await migrate(drizzle(client), {
      migrationsFolder: path.resolve(process.cwd(), "drizzle"),
    });
  } finally {
    await client.end();
  }

  await ensureAppLogin(testUrl.toString(), resolveAppTestDatabaseUrl());
}
