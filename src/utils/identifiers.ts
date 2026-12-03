import { ObjectId } from "mongodb";
import type { Document } from "mongodb";

/** Strict 24-character hexadecimal MongoDB ObjectId pattern. */
export const OBJECT_ID_PATTERN = /^[a-fA-F0-9]{24}$/;

/**
 * True only for a strict 24-hex ObjectId string.
 *
 * `ObjectId.isValid()` also accepts 12-character strings (treated as raw
 * bytes), so callers should prefer this check when accepting user input.
 */
export function isObjectIdString(value: unknown): value is string {
  return typeof value === "string" && OBJECT_ID_PATTERN.test(value);
}

/**
 * Parses a strict 24-hex ObjectId string, returning null when invalid.
 * Callers map the null to their own domain error.
 */
export function parseObjectId(value: string): ObjectId | null {
  if (!isObjectIdString(value)) {
    return null;
  }
  return new ObjectId(value);
}

/**
 * Builds a defensive filter for a Better Auth user document.
 *
 * Better Auth's Mongo adapter maps the logical `id` to `_id` and converts
 * 24-hex ids to ObjectId on create, so the stored `_id` is an ObjectId whose
 * hex string is the logical user id. Older/custom configurations may store a
 * string `_id` (or a separate `id` field), so both representations are matched.
 */
export function betterAuthUserFilter(userId: string): Document {
  if (!isObjectIdString(userId)) {
    return { $or: [{ _id: userId }, { id: userId }] };
  }

  const objectId = new ObjectId(userId);
  const hex = objectId.toHexString();
  return { $or: [{ _id: objectId }, { _id: hex }, { id: hex }] };
}
