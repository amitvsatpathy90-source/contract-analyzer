import "dotenv/config";
import path from "node:path";

import { defineConfig } from "vitest/config";

import { resolveAppTestDatabaseUrl, resolveTestDatabaseUrl } from "./tests/setup/test-database";

export default defineConfig({
  resolve: {
    alias: {
      // Match the existing TypeScript/Next.js @/* alias.
      "@": path.resolve(process.cwd(), "src"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    pool: "forks",
    globalSetup: ["./tests/setup/global-setup.ts"],
    // Point every test worker at the isolated test database.
    env: {
      DATABASE_URL: resolveAppTestDatabaseUrl(),
      TEST_OWNER_DATABASE_URL: resolveTestDatabaseUrl(),
      BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-000",
      BETTER_AUTH_URL: "http://localhost",
    },
  },
});
