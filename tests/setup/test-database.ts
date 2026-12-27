const TEST_DATABASE_NAME = /^[a-z0-9_]+_test$/;

/**
 * Resolves the database used by the test suite.
 *
 * Uses TEST_DATABASE_URL when set; otherwise derives `<name>_test` from
 * DATABASE_URL so tests never touch the development database.
 *
 * @returns Connection URL whose database name ends with `_test`.
 * @throws If no URL is configured or the name does not end with `_test`.
 */
export function resolveTestDatabaseUrl(): string {
  const explicit = process.env.TEST_DATABASE_URL;
  const base = process.env.MIGRATION_DATABASE_URL;

  if (!explicit && !base) {
    throw new Error("MIGRATION_DATABASE_URL or TEST_DATABASE_URL is required to run tests.");
  }

  const url = new URL(explicit ?? (base as string));

  if (!explicit) {
    url.pathname = `${url.pathname}_test`; // derive the test database name
  }

  if (!TEST_DATABASE_NAME.test(url.pathname.slice(1))) {
    throw new Error(
      "Refusing to run tests: the database name must be lowercase and end with _test.",
    );
  }

  return url.toString();
}

/** Same test database, connected as the restricted app login. */
export function resolveAppTestDatabaseUrl(): string {
  const url = new URL(resolveTestDatabaseUrl());
  url.username = "contract_app_test";
  url.password = "contract_app_test"; // local and CI test databases only
  return url.toString();
}
