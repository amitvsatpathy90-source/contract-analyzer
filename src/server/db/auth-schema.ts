import { bigint, boolean, index, integer, pgEnum, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

const time = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => time("created_at").notNull().defaultNow();
const updatedAt = () => time("updated_at").notNull().defaultNow();

/** Better Auth tables. Property names must match its field names. */
export const authUsers = pgTable("auth_users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  twoFactorEnabled: boolean("two_factor_enabled").default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

const userRef = () =>
  text("user_id").notNull().references(() => authUsers.id, { onDelete: "cascade" });

export const authSessions = pgTable("auth_sessions", {
  id: text("id").primaryKey(),
  userId: userRef(),
  token: text("token").notNull().unique(),
  expiresAt: time("expires_at").notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("auth_sessions_user_idx").on(t.userId)]);

export const authAccounts = pgTable("auth_accounts", {
  id: text("id").primaryKey(),
  userId: userRef(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: time("access_token_expires_at"),
  refreshTokenExpiresAt: time("refresh_token_expires_at"),
  scope: text("scope"),
  password: text("password"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("auth_accounts_user_idx").on(t.userId)]);

export const authVerifications = pgTable("auth_verifications", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: time("expires_at").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("auth_verifications_identifier_idx").on(t.identifier)]);

export const authTwoFactors = pgTable("auth_two_factors", {
  id: text("id").primaryKey(),
  userId: userRef(),
  secret: text("secret").notNull(),
  backupCodes: text("backup_codes").notNull(),
  verified: boolean("verified").default(true),
  failedVerificationCount: integer("failed_verification_count").default(0),
  lockedUntil: time("locked_until"),
}, (t) => [index("auth_two_factors_user_idx").on(t.userId)]);

export const authRateLimits = pgTable("auth_rate_limits", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

export const firmRoleEnum = pgEnum("firm_role", ["firm_admin", "lawyer", "staff", "customer"]);

export const firms = pgTable("firms", {
  id: uuid("id").primaryKey(),
  name: text("name").notNull(),
  createdAt: createdAt(),
});

const firmRef = () =>
  uuid("firm_id").notNull().references(() => firms.id, { onDelete: "cascade" });

/** A user belongs to exactly one firm. */
export const firmMemberships = pgTable("firm_memberships", {
  userId: userRef().primaryKey(),
  firmId: firmRef(),
  role: firmRoleEnum("role").notNull(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("firm_memberships_firm_user_uq").on(t.firmId, t.userId)]);

/** Single-use invitations. Only the token hash is stored. */
export const firmInvites = pgTable("firm_invites", {
  id: uuid("id").primaryKey(),
  firmId: firmRef(),
  email: text("email").notNull(),
  role: firmRoleEnum("role").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: time("expires_at").notNull(),
  acceptedAt: time("accepted_at"),
  createdAt: createdAt(),
});
