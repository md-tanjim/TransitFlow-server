/**
 * Unit tests for operator invitation validation + shared identifier helpers.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createOperatorInvitationSchema,
  invitationTokenParamsSchema,
  listOperatorInvitationsQuerySchema,
  operatorInvitationIdParamsSchema,
  staffUserIdParamsSchema,
} from "../src/validations/operator-invitation.validation.js";
import { betterAuthUserFilter, isObjectIdString } from "../src/utils/identifiers.js";
import { generateInvitationToken } from "../src/utils/token.js";

// ---------------------------------------------------------------------------
// Create invitation
// ---------------------------------------------------------------------------

test("create normalizes email and accepts allowed roles", () => {
  for (const role of ["OPERATOR_MANAGER", "COUNTER_AGENT"]) {
    const parsed = createOperatorInvitationSchema.parse({
      email: "  Staff@Example.COM ",
      role,
    });
    assert.equal(parsed.email, "staff@example.com");
    assert.equal(parsed.role, role);
  }
});

test("create rejects privileged or unknown roles", () => {
  for (const role of ["OPERATOR_OWNER", "PASSENGER", "PLATFORM_ADMIN", "ADMIN", ""]) {
    assert.equal(
      createOperatorInvitationSchema.safeParse({ email: "a@b.com", role }).success,
      false,
      `role ${JSON.stringify(role)} should fail`,
    );
  }
});

test("create rejects invalid, oversized or missing emails", () => {
  for (const email of ["not-an-email", "", `${"a".repeat(250)}@b.com`]) {
    assert.equal(
      createOperatorInvitationSchema.safeParse({ email, role: "COUNTER_AGENT" }).success,
      false,
    );
  }
});

test("create rejects unknown properties (strict)", () => {
  assert.equal(
    createOperatorInvitationSchema.safeParse({
      email: "a@b.com",
      role: "COUNTER_AGENT",
      operatorId: "x",
    }).success,
    false,
  );
});

// ---------------------------------------------------------------------------
// List query
// ---------------------------------------------------------------------------

test("list query defaults", () => {
  const parsed = listOperatorInvitationsQuerySchema.parse({});
  assert.equal(parsed.page, 1);
  assert.equal(parsed.limit, 20);
  assert.equal(parsed.status, undefined);
});

test("list query coerces numbers and accepts every status", () => {
  const parsed = listOperatorInvitationsQuerySchema.parse({ page: "2", limit: "50" });
  assert.equal(parsed.page, 2);
  assert.equal(parsed.limit, 50);

  for (const status of ["PENDING", "ACCEPTED", "REVOKED", "EXPIRED"]) {
    assert.equal(listOperatorInvitationsQuerySchema.safeParse({ status }).success, true);
  }
});

test("list query rejects invalid status, bounds and unknown keys", () => {
  for (const bad of [
    { status: "NOPE" },
    { page: "0" },
    { page: "1.5" },
    { limit: "0" },
    { limit: "101" },
    { limit: "abc" },
    { page: "1", extra: "x" },
  ]) {
    assert.equal(
      listOperatorInvitationsQuerySchema.safeParse(bad).success,
      false,
      JSON.stringify(bad),
    );
  }
});

// ---------------------------------------------------------------------------
// Route params
// ---------------------------------------------------------------------------

test("invitation and staff ids accept strict 24-hex ObjectIds", () => {
  const id = "507f1f77bcf86cd799439011";
  assert.equal(operatorInvitationIdParamsSchema.safeParse({ id }).success, true);
  assert.equal(staffUserIdParamsSchema.safeParse({ userId: id }).success, true);
  assert.deepEqual(operatorInvitationIdParamsSchema.parse({ id }), { id });
});

test("route params reject malformed ids and unknown keys", () => {
  for (const id of ["123", "507f1f77bcf86cd79943901z", "", " 507f1f77bcf86cd799439011"]) {
    assert.equal(operatorInvitationIdParamsSchema.safeParse({ id }).success, false);
    assert.equal(staffUserIdParamsSchema.safeParse({ userId: id }).success, false);
  }
  assert.equal(
    operatorInvitationIdParamsSchema.safeParse({ id: "507f1f77bcf86cd799439011", x: 1 }).success,
    false,
  );
});

test("token param accepts a real generated token and rejects malformed ones", () => {
  const token = generateInvitationToken();
  const parsed = invitationTokenParamsSchema.parse({ token });
  assert.equal(parsed.token, token);

  for (const bad of [
    "",
    "short",
    `${token}extra`,
    token.slice(0, 42),
    // A '+' char is not base64url-safe.
    `${token.slice(0, 42)}+`,
  ]) {
    assert.equal(
      invitationTokenParamsSchema.safeParse({ token: bad }).success,
      false,
      `token ${JSON.stringify(bad)} should fail`,
    );
  }

  assert.equal(
    invitationTokenParamsSchema.safeParse({ token, extra: "x" }).success,
    false,
  );
});

// ---------------------------------------------------------------------------
// Shared identity helpers
// ---------------------------------------------------------------------------

test("isObjectIdString accepts only strict 24-hex strings", () => {
  assert.equal(isObjectIdString("507f1f77bcf86cd799439011"), true);
  assert.equal(isObjectIdString("507F1F77BCF86CD799439011"), true);
  assert.equal(isObjectIdString("123"), false);
  assert.equal(isObjectIdString("507f1f77bcf86cd79943901z"), false);
  assert.equal(isObjectIdString(123), false);
  assert.equal(isObjectIdString(null), false);
});

test("betterAuthUserFilter covers ObjectId and string user ids", () => {
  const filter = betterAuthUserFilter("507f1f77bcf86cd799439011") as {
    $or: Array<Record<string, unknown>>;
  };
  assert.equal(filter.$or.length, 3);
  // ObjectId, hex string _id, and a separate id field.
  assert.ok(filter.$or.some((c) => c._id && typeof c._id === "object"));
  assert.ok(filter.$or.some((c) => c._id === "507f1f77bcf86cd799439011"));
  assert.ok(filter.$or.some((c) => c.id === "507f1f77bcf86cd799439011"));

  const stringId = betterAuthUserFilter("string-user-id") as {
    $or: Array<Record<string, unknown>>;
  };
  assert.deepEqual(stringId.$or, [{ _id: "string-user-id" }, { id: "string-user-id" }]);
});
