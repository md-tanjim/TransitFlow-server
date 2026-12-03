/**
 * Unit tests for authentication + role-based authorization middleware.
 *
 * These use MOCKED sessions to test the middleware logic in isolation. The real
 * Better Auth session integration is exercised separately by an integration
 * test against a temporary database (see run-integration below), so the mocked
 * role-middleware tests stay clearly distinguishable from real auth.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { NextFunction, Request, Response } from "express";

import type { Auth, UserRole } from "../src/config/auth.js";
import type { AuthSession } from "../src/types/express.js";
import { requireAuth } from "../src/middlewares/auth.middleware.js";
import { allowRoles } from "../src/middlewares/role.middleware.js";
import { validateQuery, validateParams } from "../src/middlewares/validate.middleware.js";
import {
  listOperatorApplicationsQuerySchema,
  operatorIdParamsSchema,
} from "../src/validations/admin.operator.validation.js";

type Status = 200 | 401 | 403 | 500;

function mockResponse() {
  const state: { status?: Status; body?: unknown; headersSent: boolean } = { headersSent: false };
  const res = {
    status(code: Status) {
      state.status = code;
      return this as unknown as Response;
    },
    json(body: unknown) {
      state.body = body;
      state.headersSent = true;
      return this as unknown as Response;
    },
  };
  return { res: res as unknown as Response, state };
}

function sessionFor(role: UserRole, operatorId: string | null = null): AuthSession {
  return {
    user: {
      id: "user_test_123",
      name: "Test User",
      email: "test@example.com",
      emailVerified: false,
      image: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      role,
      operatorId,
    },
    session: {
      id: "session_test_456",
      token: "redacted",
      userId: "user_test_123",
      expiresAt: new Date(Date.now() + 3_600_000),
      createdAt: new Date(),
      updatedAt: new Date(),
      ipAddress: null,
      userAgent: null,
    },
  } as unknown as AuthSession;
}

/** Builds a fake `auth` whose getSession resolves to `session` (or throws). */
function fakeAuth(session: AuthSession | null, error?: Error): Auth {
  return {
    api: {
      getSession: async () => {
        if (error) throw error;
        return session;
      },
    },
  } as unknown as Auth;
}

function request(overrides: Partial<Request> = {}): Request {
  return {
    headers: {},
    body: {},
    query: {},
    ...overrides,
  } as unknown as Request;
}

// ---------------------------------------------------------------------------
// Authentication middleware
// ---------------------------------------------------------------------------

test("no session -> 401 Authentication required", async () => {
  const { res, state } = mockResponse();
  let nextCalled = false;
  const next: NextFunction = () => {
    nextCalled = true;
  };

  await requireAuth(fakeAuth(null))(request(), res, next);

  assert.equal(state.status, 401);
  assert.deepEqual(state.body, { success: false, message: "Authentication required" });
  assert.equal(nextCalled, false);
});

test("valid session -> attaches req.auth and calls next", async () => {
  const { res } = mockResponse();
  let nextCalled = false;
  const next: NextFunction = () => {
    nextCalled = true;
  };
  const req = request();

  await requireAuth(fakeAuth(sessionFor("PASSENGER")))(req, res, next);

  assert.equal(nextCalled, true);
  assert.equal(req.auth?.user.role, "PASSENGER");
  assert.equal(req.auth?.user.email, "test@example.com");
});

test("infrastructure error -> forwarded to next(error), not a false auth", async () => {
  const { res, state } = mockResponse();
  const infraError = new Error("db down");
  let forwarded: unknown = null;
  const next: NextFunction = (err?: unknown) => {
    forwarded = err ?? true;
  };
  const req = request();

  await requireAuth(fakeAuth(null, infraError))(req, res, next);

  assert.equal(forwarded, infraError);
  assert.equal(state.status, undefined);
  assert.equal(req.auth, undefined);
});

// ---------------------------------------------------------------------------
// Role middleware
// ---------------------------------------------------------------------------

function runRole(
  role: UserRole | undefined,
  allowed: UserRole[],
): { status?: Status; body?: unknown; nextCalled: boolean } {
  const { res, state } = mockResponse();
  let nextCalled = false;
  const next: NextFunction = () => {
    nextCalled = true;
  };
  const req = request();
  if (role) req.auth = sessionFor(role);

  allowRoles(...allowed)(req, res, next);
  return { status: state.status, body: state.body, nextCalled };
}

test("PASSENGER on PASSENGER-allowed route -> allowed", () => {
  const r = runRole("PASSENGER", ["PASSENGER"]);
  assert.equal(r.nextCalled, true);
  assert.equal(r.status, undefined);
});

test("PASSENGER on PLATFORM_ADMIN-only route -> 403", () => {
  const r = runRole("PASSENGER", ["PLATFORM_ADMIN"]);
  assert.equal(r.nextCalled, false);
  assert.equal(r.status, 403);
  assert.deepEqual(r.body, {
    success: false,
    message: "You do not have permission to perform this action",
  });
});

test("PLATFORM_ADMIN on PLATFORM_ADMIN-only route -> allowed", () => {
  const r = runRole("PLATFORM_ADMIN", ["PLATFORM_ADMIN"]);
  assert.equal(r.nextCalled, true);
});

test("OPERATOR_MANAGER on OWNER+MANAGER route -> allowed", () => {
  const r = runRole("OPERATOR_MANAGER", ["OPERATOR_OWNER", "OPERATOR_MANAGER"]);
  assert.equal(r.nextCalled, true);
});

test("OPERATOR_MANAGER on OWNER-only route -> 403 (no hierarchy)", () => {
  const r = runRole("OPERATOR_MANAGER", ["OPERATOR_OWNER"]);
  assert.equal(r.nextCalled, false);
  assert.equal(r.status, 403);
});

test("no attached session -> 401 (defensive)", () => {
  const r = runRole(undefined, ["PLATFORM_ADMIN"]);
  assert.equal(r.nextCalled, false);
  assert.equal(r.status, 401);
});

test("empty allowed-roles list -> throws at construction", () => {
  assert.throws(() => allowRoles(), /at least one role/);
});

test("spoofed role in body/headers is ignored -> 403", () => {
  const { res, state } = mockResponse();
  let nextCalled = false;
  const next: NextFunction = () => {
    nextCalled = true;
  };
  const req = request({
    body: { role: "PLATFORM_ADMIN" },
    query: { role: "PLATFORM_ADMIN" },
    headers: { "x-role": "PLATFORM_ADMIN", "x-user-role": "PLATFORM_ADMIN" },
  });
  // Authenticated as PASSENGER; forged PLATFORM_ADMIN tries to escalate.
  req.auth = sessionFor("PASSENGER");

  allowRoles("PLATFORM_ADMIN")(req, res, next);

  assert.equal(nextCalled, false);
  assert.equal(state.status, 403);
});

// ---------------------------------------------------------------------------
// Query validation middleware
// ---------------------------------------------------------------------------

test("validateQuery attaches parsed data without touching req.query", () => {
  const { res, state } = mockResponse();
  let nextCalled = false;
  const next: NextFunction = () => {
    nextCalled = true;
  };
  const query = Object.freeze({ page: "2", limit: "5" });
  const req = request({ query });

  validateQuery(listOperatorApplicationsQuerySchema)(req, res, next);

  const validated = req.validatedQuery as { page: number; limit: number; status?: string };
  assert.equal(nextCalled, true);
  assert.equal(state.status, undefined);
  assert.equal(validated.page, 2);
  assert.equal(validated.limit, 5);
  assert.equal(validated.status, undefined);
  assert.equal(req.query, query);
});

test("validateQuery returns 400 and stops on invalid query", () => {
  const { res, state } = mockResponse();
  let nextCalled = false;
  const next: NextFunction = () => {
    nextCalled = true;
  };
  const req = request({ query: { page: "0" } });

  validateQuery(listOperatorApplicationsQuerySchema)(req, res, next);

  assert.equal(nextCalled, false);
  assert.equal(state.status, 400);
  assert.equal(req.validatedQuery, undefined);
});

test("validateParams attaches parsed params without touching req.params", () => {
  const { res, state } = mockResponse();
  let nextCalled = false;
  const next: NextFunction = () => {
    nextCalled = true;
  };
  const params = Object.freeze({ id: "507f1f77bcf86cd799439011" });
  const req = request({ params });

  validateParams(operatorIdParamsSchema)(req, res, next);

  assert.equal(nextCalled, true);
  assert.equal(state.status, undefined);
  assert.deepEqual(req.validatedParams, { id: "507f1f77bcf86cd799439011" });
  assert.equal(req.params, params);
});

test("validateParams returns 400 and stops on invalid params", () => {
  const { res, state } = mockResponse();
  let nextCalled = false;
  const next: NextFunction = () => {
    nextCalled = true;
  };
  const req = request({ params: { id: "not-an-object-id" } });

  validateParams(operatorIdParamsSchema)(req, res, next);

  assert.equal(nextCalled, false);
  assert.equal(state.status, 400);
  assert.equal(req.validatedParams, undefined);
});
