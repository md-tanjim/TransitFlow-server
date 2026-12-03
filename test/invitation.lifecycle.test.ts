/**
 * Unit tests for invitation lifecycle utilities (no database).
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  calculateInvitationExpiry,
  getEffectiveInvitationStatus,
  INVITATION_TTL_MS,
  isInvitationExpired,
} from "../src/utils/invitation.js";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

test("TTL is exactly seven days", () => {
  assert.equal(INVITATION_TTL_MS, SEVEN_DAYS_MS);
  assert.equal(INVITATION_TTL_MS, 604_800_000);
});

test("expiry is createdAt + seven days", () => {
  const createdAt = new Date("2026-01-01T00:00:00.000Z");
  const expiresAt = calculateInvitationExpiry(createdAt);
  assert.equal(expiresAt.getTime() - createdAt.getTime(), SEVEN_DAYS_MS);
  assert.equal(expiresAt.toISOString(), "2026-01-08T00:00:00.000Z");
});

test("PENDING before expiry stays PENDING", () => {
  const now = new Date("2026-01-02T00:00:00.000Z");
  const invitation = { status: "PENDING" as const, expiresAt: new Date("2026-01-08T00:00:00.000Z") };
  assert.equal(getEffectiveInvitationStatus(invitation, now), "PENDING");
  assert.equal(isInvitationExpired(invitation, now), false);
});

test("PENDING at/after expiry becomes EXPIRED", () => {
  const expiresAt = new Date("2026-01-08T00:00:00.000Z");
  assert.equal(
    getEffectiveInvitationStatus({ status: "PENDING", expiresAt }, expiresAt),
    "EXPIRED",
  );
  assert.equal(
    getEffectiveInvitationStatus({ status: "PENDING", expiresAt }, new Date("2026-01-09T00:00:00Z")),
    "EXPIRED",
  );
  assert.equal(isInvitationExpired({ status: "PENDING", expiresAt }, expiresAt), true);
});

test("ACCEPTED and REVOKED retain their status even past expiry", () => {
  const now = new Date("2030-01-01T00:00:00.000Z");
  const expiresAt = new Date("2026-01-08T00:00:00.000Z");
  assert.equal(getEffectiveInvitationStatus({ status: "ACCEPTED", expiresAt }, now), "ACCEPTED");
  assert.equal(getEffectiveInvitationStatus({ status: "REVOKED", expiresAt }, now), "REVOKED");
  assert.equal(isInvitationExpired({ status: "ACCEPTED", expiresAt }, now), false);
});

test("stored EXPIRED is returned as-is", () => {
  const invitation = { status: "EXPIRED" as const, expiresAt: new Date("2026-01-08T00:00:00.000Z") };
  assert.equal(getEffectiveInvitationStatus(invitation, new Date("2026-01-02T00:00:00Z")), "EXPIRED");
});
