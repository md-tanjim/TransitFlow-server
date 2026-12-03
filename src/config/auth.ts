import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { betterAuth } from "better-auth";

import { getClient, getDatabase } from "./db.js";
import { getEnv } from "./env.js";

const USER_ROLES = [
  "PASSENGER",
  "OPERATOR_OWNER",
  "OPERATOR_MANAGER",
  "COUNTER_AGENT",
  "PLATFORM_ADMIN",
] as const;

export type UserRole = (typeof USER_ROLES)[number];

export const DEFAULT_USER_ROLE: UserRole = "PASSENGER";

/**
 * Creates the Better Auth instance.
 *
 * This must be called AFTER `connectToDatabase()` has resolved, because the
 * MongoDB adapter receives the already-connected database and client
 * instances. Passing the existing MongoClient (rather than letting the adapter
 * create its own) enables replica-set transaction support on Atlas.
 */
export function createAuth() {
  const database = getDatabase();
  const client = getClient();
  const env = getEnv();

  return betterAuth({
    appName: "TransitFlow",
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [env.FRONTEND_URL],
    database: mongodbAdapter(database, { client }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      autoSignIn: true,
    },
    user: {
      additionalFields: {
        role: {
          type: [...USER_ROLES],
          required: true,
          defaultValue: DEFAULT_USER_ROLE,
          // Prevents clients from setting the role during signup/update.
          input: false,
          returned: true,
        },
        operatorId: {
          type: "string",
          required: false,
          input: false,
          returned: true,
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
