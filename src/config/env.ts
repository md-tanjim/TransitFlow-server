import "dotenv/config";

import { z } from "zod";

/**
 * A credentialed-CORS origin must be an absolute http(s) origin with no
 * credentials, path, query or fragment. It is normalized to `URL.origin`
 * (lowercased host, default port dropped, no trailing slash) so the value is
 * always canonical for exact CORS matching and Better Auth's baseURL.
 */
const httpOriginSchema = z
  .string()
  .trim()
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === "http:" || url.protocol === "https:") &&
        url.username === "" &&
        url.password === "" &&
        url.pathname === "/" &&
        url.search === "" &&
        url.hash === ""
      );
    } catch {
      return false;
    }
  }, "must be an absolute http(s) origin without credentials, path, query or fragment (e.g. https://app.example.com)")
  .transform((value) => new URL(value).origin);

/**
 * Verifies a MongoDB URI actually contains at least one host.
 *
 * Handles optional userinfo, multi-host lists, and bracketed IPv6 hosts, and
 * rejects hostless authorities such as `mongodb://@` or `mongodb://:27017`
 * (which pass a naive scheme-only check).
 */
function hasMongoHost(value: string): boolean {
  const schemeEnd = value.indexOf("://");
  if (schemeEnd < 0) return false;

  // Authority runs until the first path/query/fragment delimiter.
  const authority = value.slice(schemeEnd + 3).split(/[/?#]/, 1)[0] ?? "";
  if (authority === "") return false;

  // Strip userinfo (everything up to the last '@').
  const atIndex = authority.lastIndexOf("@");
  const hostList = atIndex >= 0 ? authority.slice(atIndex + 1) : authority;
  if (hostList === "") return false;

  return hostList.split(",").every((entry) => {
    if (entry === "" || entry.startsWith(":")) return false;

    // Bracketed IPv6: [addr] or [addr]:port.
    if (entry.startsWith("[")) {
      const close = entry.indexOf("]");
      return close > 1;
    }

    const parts = entry.split(":");
    if (parts.length > 2) return false; // unbracketed IPv6 is invalid here
    const hostname = parts[0] ?? "";
    return hostname.length > 0;
  });
}

/**
 * Requires a MongoDB connection string with an actual host after the scheme
 * (rejects obviously incomplete/hostless values) and no whitespace.
 */
const mongodbUriSchema = z
  .string()
  .trim()
  .regex(
    /^mongodb(\+srv)?:\/\/[^\s]*$/,
    "must start with mongodb:// or mongodb+srv:// and contain no whitespace",
  )
  .refine(hasMongoHost, "must include a host after the scheme (e.g. mongodb://host:27017)");

/**
 * Single source of truth for environment configuration. Derived from the
 * variables actually consumed by the backend. Values are never logged.
 */
const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  MONGODB_URI: mongodbUriSchema,
  DB_NAME: z.string().trim().min(1, "is required"),
  FRONTEND_URL: httpOriginSchema,
  BETTER_AUTH_SECRET: z.string().min(32, "must be at least 32 characters"),
  BETTER_AUTH_URL: httpOriginSchema,
});

export type Env = z.infer<typeof envSchema>;

/**
 * Parses and validates environment configuration.
 *
 * Errors list only field names and reasons — never values, which may be secrets.
 */
export function parseEnv(raw: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(raw);

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  return result.data;
}

let cachedEnv: Env | null = null;

/** Returns the validated environment, parsing it once on first use. */
export function getEnv(): Env {
  if (cachedEnv === null) {
    cachedEnv = parseEnv();
  }
  return cachedEnv;
}
