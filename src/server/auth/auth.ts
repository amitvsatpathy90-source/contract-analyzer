import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { createAuthMiddleware } from "better-auth/api";
import { twoFactor } from "better-auth/plugins";

import { db } from "@/server/db/client";
import {
  authAccounts, authRateLimits, authSessions, authTwoFactors, authUsers, authVerifications,
} from "@/server/db/schema";

/** Returns the configured public origin; auth fails closed without it. */
export function getAppUrl(): string {
  const url = process.env.BETTER_AUTH_URL;
  if (!url) throw new Error("BETTER_AUTH_URL is required.");
  return url;
}

function createAuth() {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("BETTER_AUTH_SECRET of at least 32 characters is required.");
  }

  return betterAuth({
    appName: "Contract Analyzer",
    baseURL: getAppUrl(),
    secret,
    telemetry: { enabled: false },
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user: authUsers,
        session: authSessions,
        account: authAccounts,
        verification: authVerifications,
        twoFactor: authTwoFactors,
        rateLimit: authRateLimits,
      },
    }),
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12 },
    session: { expiresIn: 60 * 60 * 12, updateAge: 60 * 60 },
    rateLimit: { enabled: process.env.NODE_ENV !== "test", storage: "database" },
    hooks: {
      after: createAuthMiddleware(async (ctx) => {
        const current = ctx.context.session;
        const next = ctx.context.newSession;
        // MFA enrolment: end sessions created without a second factor.
        if (ctx.path !== "/two-factor/verify-totp" || !current || !next) return;

        const sessions = await ctx.context.internalAdapter.listSessions(next.user.id);
        for (const { token } of sessions) {
          if (token !== next.session.token) {
            await ctx.context.internalAdapter.deleteSession(token);
          }
        }
      }),
    },
    plugins: [twoFactor()],
  });
}

let instance: ReturnType<typeof createAuth> | undefined;

/** Lazily built so `next build` needs no auth secrets. */
export function getAuth() {
  instance ??= createAuth();
  return instance;
}
