import "dotenv/config";

import { z } from "zod";

/**
 * A credentialed-CORS origin must be an absolute http(s) origin with no
 * credentials, path, query or fragment. It is normalized to URL.origin.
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

function hasMongoHost(value: string): boolean {
  const schemeEnd = value.indexOf("://");
  if (schemeEnd < 0) return false;
  const authority = value.slice(schemeEnd + 3).split(/[/?#]/, 1)[0] ?? "";
  if (authority === "") return false;
  const atIndex = authority.lastIndexOf("@");
  const hostList = atIndex >= 0 ? authority.slice(atIndex + 1) : authority;
  if (hostList === "") return false;
  return hostList.split(",").every((entry) => {
    if (entry === "" || entry.startsWith(":")) return false;
    if (entry.startsWith("[")) return entry.indexOf("]") > 1;
    const parts = entry.split(":");
    if (parts.length > 2) return false;
    return (parts[0] ?? "").length > 0;
  });
}

const mongodbUriSchema = z
  .string()
  .trim()
  .regex(
    /^mongodb(\+srv)?:\/\/[^\s]*$/,
    "must start with mongodb:// or mongodb+srv:// and contain no whitespace",
  )
  .refine(hasMongoHost, "must include a host after the scheme (e.g. mongodb://host:27017)");

/**
 * Minimum idle time between two trips assigned to the same bus.
 * Default is 60 minutes. Set to 0 to enforce overlap prevention only.
 */
const tripTurnaroundSchema = z.coerce.number().int().min(0).max(1440).default(60);

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  MONGODB_URI: mongodbUriSchema,
  DB_NAME: z.string().trim().min(1, "is required"),
  FRONTEND_URL: httpOriginSchema,
  BETTER_AUTH_SECRET: z.string().min(32, "must be at least 32 characters"),
  BETTER_AUTH_URL: httpOriginSchema,
  TRIP_TURNAROUND_MINUTES: tripTurnaroundSchema,
});

export type Env = z.infer<typeof envSchema>;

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

export function getEnv(): Env {
  if (cachedEnv === null) cachedEnv = parseEnv();
  return cachedEnv;
}
