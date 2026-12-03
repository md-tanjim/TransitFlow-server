/**
 * Unit tests for admin operator-application validation + validateQuery.
 * No database.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { NextFunction, Request, Response } from "express";

import { validateQuery } from "../src/middlewares/validate.middleware.js";
import {
  listOperatorApplicationsQuerySchema,
  operatorIdParamsSchema,
  rejectOperatorApplicationSchema,
} from "../src/validations/admin.operator.validation.js";
import { OPERATOR_STATUSES } from "../src/types/operator.js";

// ---------------------------------------------------------------------------
// List query schema
// ---------------------------------------------------------------------------

test("list query defaults: page 1, limit 20, no status", () => {
  const parsed = listOperatorApplicationsQuerySchema.parse({});
  assert.equal(parsed.page, 1);
  assert.equal(parsed.limit, 20);
  assert.equal(parsed.status, undefined);
});

test("list query coerces string numbers", () => {
  const parsed = listOperatorApplicationsQuerySchema.parse({ page: "2", limit: "50" });
  assert.equal(parsed.page, 2);
  assert.equal(parsed.limit, 50);
});

test("list query accepts every valid status", () => {
  for (const status of OPERATOR_STATUSES) {
    const parsed = listOperatorApplicationsQuerySchema.parse({ status });
    assert.equal(parsed.status, status);
  }
});

test("list query rejects an invalid status", () => {
  for (const status of ["FOO", "pending", "APPROVED ", ""]) {
    assert.equal(
      listOperatorApplicationsQuerySchema.safeParse({ status }).success,
      false,
      `status ${JSON.stringify(status)} should fail`,
    );
  }
});

test("list query enforces pagination bounds", () => {
  for (const bad of [
    { page: "0" },
    { page: "-1" },
    { page: "1.5" },
    { page: "abc" },
    { limit: "0" },
    { limit: "101" },
    { limit: "-5" },
    { limit: "abc" },
  ]) {
    assert.equal(
      listOperatorApplicationsQuerySchema.safeParse(bad).success,
      false,
      `${JSON.stringify(bad)} should fail`,
    );
  }
});

test("list query accepts boundary values", () => {
  assert.equal(listOperatorApplicationsQuerySchema.safeParse({ page: "1" }).success, true);
  assert.equal(listOperatorApplicationsQuerySchema.safeParse({ limit: "1" }).success, true);
  assert.equal(listOperatorApplicationsQuerySchema.safeParse({ limit: "100" }).success, true);
});

test("list query rejects unknown properties (strict)", () => {
  assert.equal(
    listOperatorApplicationsQuerySchema.safeParse({ page: "1", extra: "x" }).success,
    false,
  );
});

// ---------------------------------------------------------------------------
// Reject body schema
// ---------------------------------------------------------------------------

test("reject body trims the reason", () => {
  const parsed = rejectOperatorApplicationSchema.parse({ rejectionReason: "  incomplete docs  " });
  assert.equal(parsed.rejectionReason, "incomplete docs");
});

test("reject body rejects empty or whitespace-only reasons", () => {
  for (const value of ["", "   ", "\n\t"]) {
    assert.equal(
      rejectOperatorApplicationSchema.safeParse({ rejectionReason: value }).success,
      false,
      `${JSON.stringify(value)} should fail`,
    );
  }
});

test("reject body enforces the maximum length", () => {
  assert.equal(
    rejectOperatorApplicationSchema.safeParse({ rejectionReason: "a".repeat(500) }).success,
    true,
  );
  assert.equal(
    rejectOperatorApplicationSchema.safeParse({ rejectionReason: "a".repeat(501) }).success,
    false,
  );
});

test("reject body rejects unknown properties (strict)", () => {
  assert.equal(
    rejectOperatorApplicationSchema.safeParse({ rejectionReason: "x", status: "APPROVED" }).success,
    false,
  );
});

// ---------------------------------------------------------------------------
// ObjectId params schema
// ---------------------------------------------------------------------------

test("operator id accepts valid 24-hex ObjectIds", () => {
  for (const id of ["507f1f77bcf86cd799439011", "507F1F77BCF86CD799439011"]) {
    const parsed = operatorIdParamsSchema.parse({ id });
    assert.equal(parsed.id, id);
  }
});

test("operator id rejects malformed values", () => {
  for (const id of ["123", "507f1f77bcf86cd79943901", "507f1f77bcf86cd79943901z", "", " 507f1f77bcf86cd799439011 "]) {
    assert.equal(
      operatorIdParamsSchema.safeParse({ id }).success,
      false,
      `id ${JSON.stringify(id)} should fail`,
    );
  }
});

test("operator id params rejects unknown properties (strict)", () => {
  assert.equal(
    operatorIdParamsSchema.safeParse({ id: "507f1f77bcf86cd799439011", extra: "x" }).success,
    false,
  );
});

// ---------------------------------------------------------------------------
// validateQuery middleware
// ---------------------------------------------------------------------------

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

function runValidateQuery(query: unknown) {
  const { res, state } = mockResponse();
  let nextCalled = false;
  const next: NextFunction = () => {
    nextCalled = true;
  };
  const req = { query } as unknown as Request;
  validateQuery(listOperatorApplicationsQuerySchema)(req, res, next);
  return { state, nextCalled, req };
}

test("validateQuery stores parsed data in req.validatedQuery", () => {
  const query = Object.freeze({ page: "2", limit: "10", status: "PENDING" });
  const { state, nextCalled, req } = runValidateQuery(query);

  assert.equal(nextCalled, true);
  assert.equal(state.status, undefined);
  assert.deepEqual(req.validatedQuery, { page: 2, limit: 10, status: "PENDING" });
});

test("validateQuery does not modify req.query", () => {
  // Frozen to prove no mutation is attempted.
  const query = Object.freeze({ page: "3" });
  const { req } = runValidateQuery(query);

  assert.equal(req.query, query);
  assert.deepEqual(req.query, { page: "3" });
});

test("validateQuery returns 400 and does not continue on invalid data", () => {
  const { state, nextCalled, req } = runValidateQuery({ page: "0" });

  assert.equal(nextCalled, false);
  assert.equal(state.status, 400);
  assert.equal(state.body.message, "Invalid request data");
  assert.ok(Array.isArray(state.body.errors));
  assert.equal(req.validatedQuery, undefined);
});

test("validateQuery rejects unknown query keys with 400", () => {
  const { state, nextCalled } = runValidateQuery({ page: "1", extra: "x" });

  assert.equal(nextCalled, false);
  assert.equal(state.status, 400);
});
