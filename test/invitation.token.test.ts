/**
 * Unit tests for invitation token utilities (no database).
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  generateInvitationToken,
  hashInvitationToken,
  INVITATION_TOKEN_LENGTH,
} from "../src/utils/token.js";

test("token is 43-character base64url", () => {
  for (let i = 0; i < 50; i += 1) {
    const token = generateInvitationToken();
    assert.equal(token.length, 43);
    assert.equal(token.length, INVITATION_TOKEN_LENGTH);
    assert.match(token, /^[A-Za-z0-9_-]+$/);
  }
});

test("tokens are unpredictable (no duplicates)", () => {
  const tokens = new Set(Array.from({ length: 200 }, () => generateInvitationToken()));
  assert.equal(tokens.size, 200);
});

test("hashing is deterministic", () => {
  const token = generateInvitationToken();
  assert.equal(hashInvitationToken(token), hashInvitationToken(token));
});

test("hash is 64-char lowercase hex and differs from the raw token", () => {
  const token = generateInvitationToken();
  const hash = hashInvitationToken(token);
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.notEqual(hash, token);
});

test("different tokens produce different hashes", () => {
  const a = generateInvitationToken();
  const b = generateInvitationToken();
  assert.notEqual(a, b);
  assert.notEqual(hashInvitationToken(a), hashInvitationToken(b));
});
