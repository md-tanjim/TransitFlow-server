/**
 * Unit tests for admin operator controller error mapping and defensive auth.
 * No database: invalid ids are rejected before any database access.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { NextFunction, Request, Response } from "express";

import {
  approveOperatorApplication,
  handleAdminOperatorError,
} from "../src/controllers/admin.operator.controller.js";
import {
  InvalidOperatorIdError,
  OperatorApplicantNotPromotableError,
  OperatorApplicationNotFoundError,
  OperatorApplicationNotPendingError,
} from "../src/services/operator-admin.service.js";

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

test("InvalidOperatorIdError -> 400", () => {
  const { res, state } = mockResponse();
  let nextCalled = false;

  handleAdminOperatorError(new InvalidOperatorIdError(), res, () => {
    nextCalled = true;
  });

  assert.equal(state.status, 400);
  assert.deepEqual(state.body, { success: false, message: "Invalid operator id" });
  assert.equal(nextCalled, false);
});

test("OperatorApplicationNotFoundError -> 404", () => {
  const { res, state } = mockResponse();

  handleAdminOperatorError(new OperatorApplicationNotFoundError(), res, () => {});

  assert.equal(state.status, 404);
  assert.deepEqual(state.body, {
    success: false,
    message: "Operator application not found",
  });
});

test("OperatorApplicationNotPendingError -> 409", () => {
  const { res, state } = mockResponse();

  handleAdminOperatorError(new OperatorApplicationNotPendingError(), res, () => {});

  assert.equal(state.status, 409);
  assert.deepEqual(state.body, {
    success: false,
    message: "Operator application is not pending",
  });
});

test("OperatorApplicantNotPromotableError -> 409", () => {
  const { res, state } = mockResponse();

  handleAdminOperatorError(new OperatorApplicantNotPromotableError(), res, () => {});

  assert.equal(state.status, 409);
  assert.deepEqual(state.body, {
    success: false,
    message: "The applicant account is not eligible to own an operator",
  });
});

test("unexpected error -> forwarded via next(error)", () => {
  const { res, state } = mockResponse();
  const error = new Error("database unavailable");
  let forwarded: unknown = null;

  handleAdminOperatorError(error, res, (err?: unknown) => {
    forwarded = err;
  });

  assert.equal(forwarded, error);
  assert.equal(state.status, undefined);
  assert.equal(state.body, undefined);
});

test("approve handler returns 401 without a session", async () => {
  const { res, state } = mockResponse();
  let nextCalled = false;
  const next: NextFunction = () => {
    nextCalled = true;
  };
  const req = {
    validatedParams: { id: "507f1f77bcf86cd799439011" },
  } as unknown as Request;

  await approveOperatorApplication(req, res, next);

  assert.equal(state.status, 401);
  assert.deepEqual(state.body, { success: false, message: "Authentication required" });
  assert.equal(nextCalled, false);
});

test("approve handler maps an invalid id to 400 before any DB access", async () => {
  const { res, state } = mockResponse();
  let nextCalled = false;
  const next: NextFunction = () => {
    nextCalled = true;
  };
  const req = {
    validatedParams: { id: "not-an-object-id" },
    auth: { user: { id: "admin-user-id" } },
  } as unknown as Request;

  await approveOperatorApplication(req, res, next);

  assert.equal(state.status, 400);
  assert.deepEqual(state.body, { success: false, message: "Invalid operator id" });
  assert.equal(nextCalled, false);
});
