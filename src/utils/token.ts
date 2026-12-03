import { createHash, randomBytes } from "node:crypto";

/** Expected length of a base64url-encoded 32-byte (256-bit) token. */
const TOKEN_BYTE_LENGTH = 32;
export const INVITATION_TOKEN_LENGTH = 43;

/**
 * Generates a cryptographically secure invitation token.
 *
 * 256 bits of entropy, encoded as base64url (43 characters). Callers must treat
 * the result as a secret: never log it and never persist it raw.
 */
export function generateInvitationToken(): string {
  return randomBytes(TOKEN_BYTE_LENGTH).toString("base64url");
}

/**
 * Hashes an invitation token for storage and lookup.
 *
 * SHA-256 over the UTF-8 token, hex encoded. Deterministic so a presented token
 * can be matched against the stored hash via a unique index.
 */
export function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
