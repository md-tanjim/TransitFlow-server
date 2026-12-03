/**
 * Unit tests for operator validation + validateBody middleware (no database).
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { NextFunction, Request, Response } from "express";

import { validateBody } from "../src/middlewares/validate.middleware.js";
import { registerOperatorSchema } from "../src/validations/operator.validation.js";

const validBody = {
  companyName: "Green Line",
  registrationNumber: "reg-12345",
  contactEmail: "GreenLine@Example.com",
  contactPhone: "+01700000000",
  address: { city: "Dhaka", area: "Kamalapur", streetAddress: "Example office address" },
};

function mockResponse() {
  const state: { status?: number; body?: any } = {};
  const res = {
    status(code: number) {
      state.status = code;
      return this as unknown as Response;
    },
    json(body: unknown) {
      state.body = body;
      return this as unknown as Response;
    },
  };
  return { res: res as unknown as Response, state };
}

function runValidate(body: unknown) {
  const { res, state } = mockResponse();
  let nextCalled = false;
  const next: NextFunction = () => {
    nextCalled = true;
  };
  const req = { body } as unknown as Request;
  validateBody(registerOperatorSchema)(req, res, next);
  return { state, nextCalled, req };
}

test("valid body passes and is normalized", () => {
  const { state, nextCalled, req } = runValidate(validBody);
  assert.equal(nextCalled, true);
  assert.equal(state.status, undefined);
  assert.equal((req.body as any).registrationNumber, "REG-12345");
  assert.equal((req.body as any).contactEmail, "greenline@example.com");
  assert.equal((req.body as any).companyName, "Green Line");
});

test("short company name rejected (400)", () => {
  const { state, nextCalled } = runValidate({ ...validBody, companyName: "A" });
  assert.equal(nextCalled, false);
  assert.equal(state.status, 400);
  assert.equal(state.body.message, "Invalid request data");
  assert.ok(Array.isArray(state.body.errors));
});

test("invalid email rejected", () => {
  const { state, nextCalled } = runValidate({ ...validBody, contactEmail: "not-an-email" });
  assert.equal(nextCalled, false);
  assert.equal(state.status, 400);
});

test("invalid phone rejected", () => {
  for (const phone of ["123", "abcdefghij", "+123456789", "1234567890123456"]) {
    const { state, nextCalled } = runValidate({ ...validBody, contactPhone: phone });
    assert.equal(nextCalled, false, `phone ${phone} should be rejected`);
    assert.equal(state.status, 400);
  }
});

test("valid phones accepted", () => {
  for (const phone of ["01700000000", "+8801700000000", "1234567890"]) {
    const { nextCalled } = runValidate({ ...validBody, contactPhone: phone });
    assert.equal(nextCalled, true, `phone ${phone} should be accepted`);
  }
});

test("protected/unexpected fields rejected (strict)", () => {
  for (const field of [
    "status",
    "applicantUserId",
    "ownerUserId",
    "reviewedBy",
    "reviewedAt",
    "rejectionReason",
    "_id",
    "createdAt",
    "updatedAt",
  ]) {
    const { state, nextCalled } = runValidate({ ...validBody, [field]: "x" });
    assert.equal(nextCalled, false, `${field} should be rejected`);
    assert.equal(state.status, 400);
  }
});

test("unexpected nested address field rejected", () => {
  const { state, nextCalled } = runValidate({
    ...validBody,
    address: { ...validBody.address, country: "BD" },
  });
  assert.equal(nextCalled, false);
  assert.equal(state.status, 400);
});

test("missing required address city rejected", () => {
  const { state, nextCalled } = runValidate({
    ...validBody,
    address: { area: "Kamalapur" },
  });
  assert.equal(nextCalled, false);
  assert.equal(state.status, 400);
});

test("trim + max lengths enforced", () => {
  const { state, nextCalled } = runValidate({ ...validBody, companyName: "A".repeat(121) });
  assert.equal(nextCalled, false);
  assert.equal(state.status, 400);
});
