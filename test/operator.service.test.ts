/**
 * Unit tests for duplicate-key error classification (no database).
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { duplicateReasonFromError } from "../src/services/operator.service.js";

type ClassifierInput = Parameters<typeof duplicateReasonFromError>[0];

function dupError(message: string, keyPattern?: Record<string, unknown>): ClassifierInput {
  const error = new Error(message) as Error & {
    code?: number;
    keyPattern?: Record<string, unknown>;
  };
  error.name = "MongoServerError";
  error.code = 11000;
  if (keyPattern) error.keyPattern = keyPattern;
  return error as unknown as ClassifierInput;
}

test("registration key pattern -> REGISTRATION", () => {
  assert.equal(duplicateReasonFromError(dupError("E11000", { registrationNumber: 1 })), "REGISTRATION");
});

test("applicant key pattern -> APPLICANT", () => {
  assert.equal(duplicateReasonFromError(dupError("E11000", { applicantUserId: 1 })), "APPLICANT");
});

test("known registration index name -> REGISTRATION", () => {
  assert.equal(
    duplicateReasonFromError(dupError("dup key ... index: uniq_active_registration ...")),
    "REGISTRATION",
  );
  assert.equal(
    duplicateReasonFromError(dupError("dup key ... index: uniq_pending_registration ...")),
    "REGISTRATION",
  );
});

test("known applicant index name -> APPLICANT", () => {
  assert.equal(
    duplicateReasonFromError(dupError("dup key ... index: uniq_pending_applicant ...")),
    "APPLICANT",
  );
});

test("unrelated duplicate-key error -> null (not defaulted to APPLICANT)", () => {
  assert.equal(
    duplicateReasonFromError(dupError("dup key ... index: uniq_contact_email_test ...", { contactEmail: 1 })),
    null,
  );
});

test("registrationNumber in message without a known index name -> null", () => {
  assert.equal(
    duplicateReasonFromError(dupError("E11000 dup key { registrationNumber: 'REG-1' }")),
    null,
  );
});

test("no identifying information -> null", () => {
  assert.equal(duplicateReasonFromError(dupError("E11000 duplicate key error")), null);
});
