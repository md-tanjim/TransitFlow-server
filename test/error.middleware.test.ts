/**
 * Unit tests for the centralized Express error handler.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import type { NextFunction, Request, Response } from "express";

import { errorHandler } from "../src/middlewares/error.middleware.js";

function mockResponse(headersSent = false) {
  const state = {
    status: undefined as number | undefined,
    body: undefined as unknown,
    statusCalls: 0,
  };
  const res = {
    headersSent,
    status(code: number) {
      state.status = code;
      state.statusCalls += 1;
      return this as unknown as Response;
    },
    json(body: unknown) {
      state.body = body;
      return this as unknown as Response;
    },
  };
  return { res: res as unknown as Response, state };
}

/** Mimics body-parser's error objects (type discriminator + status fields). */
function bodyParserError(type: string, status: number): Error {
  return Object.assign(new Error(`simulated ${type}`), {
    type,
    status,
    statusCode: status,
    expose: true,
  });
}

test("malformed JSON -> 400", () => {
  const { res, state } = mockResponse();
  let nextCalled = false;
  const next: NextFunction = () => {
    nextCalled = true;
  };

  errorHandler(bodyParserError("entity.parse.failed", 400), {} as Request, res, next);

  assert.equal(state.status, 400);
  assert.deepEqual(state.body, { success: false, message: "Malformed JSON in request body" });
  assert.equal(nextCalled, false);
});

test("oversized body -> 413", () => {
  const { res, state } = mockResponse();
  const next: NextFunction = () => {};

  errorHandler(bodyParserError("entity.too.large", 413), {} as Request, res, next);

  assert.equal(state.status, 413);
  assert.deepEqual(state.body, { success: false, message: "Request body too large" });
});

test("unexpected application error -> generic 500", () => {
  const { res, state } = mockResponse();
  const next: NextFunction = () => {};

  errorHandler(new Error("database exploded: secret-host"), {} as Request, res, next);

  assert.equal(state.status, 500);
  assert.deepEqual(state.body, { success: false, message: "Internal server error" });
});

test("arbitrary status fields without a known type are not trusted -> 500", () => {
  const { res, state } = mockResponse();
  const next: NextFunction = () => {};
  const forged = Object.assign(new Error("looks like a bad request"), {
    status: 400,
    statusCode: 400,
  });

  errorHandler(forged, {} as Request, res, next);

  assert.equal(state.status, 500);
});

test("headers already sent -> delegate to next(err)", () => {
  const { res, state } = mockResponse(true);
  let forwarded: unknown = null;
  const next: NextFunction = (err?: unknown) => {
    forwarded = err;
  };
  const err = new Error("late failure");

  errorHandler(err, {} as Request, res, next);

  assert.equal(forwarded, err);
  assert.equal(state.statusCalls, 0);
  assert.equal(state.body, undefined);
});

function captureErrorLog(run: () => void): string {
  const captured: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    captured.push(args);
  };
  try {
    run();
  } finally {
    console.error = original;
  }
  return JSON.stringify(captured);
}

test("logging never includes Authorization tokens or MongoDB credentials", () => {
  const { res } = mockResponse();
  const logged = captureErrorLog(() => {
    errorHandler(
      new Error(
        "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.super-secret-token; mongodb+srv://dbUser:dbPassword123@cluster0.example.net/db",
      ),
      {} as Request,
      res,
      () => {},
    );
  });

  assert.doesNotMatch(logged, /Authorization/);
  assert.doesNotMatch(logged, /Bearer/);
  assert.doesNotMatch(logged, /super-secret-token/);
  assert.doesNotMatch(logged, /dbUser/);
  assert.doesNotMatch(logged, /dbPassword123/);
  assert.doesNotMatch(logged, /mongodb\+srv/);
});

test("logging includes only safe metadata (name and numeric code)", () => {
  const { res } = mockResponse();
  const err = Object.assign(new Error("secret failure message"), { code: 11000 });
  err.name = "MongoServerError";

  const logged = captureErrorLog(() => {
    errorHandler(err, {} as Request, res, () => {});
  });

  assert.match(logged, /MongoServerError/);
  assert.match(logged, /11000/);
  assert.doesNotMatch(logged, /secret failure message/);
});

test("logging does not include stack traces", () => {
  const { res } = mockResponse();
  const logged = captureErrorLog(() => {
    errorHandler(new Error("boom"), {} as Request, res, () => {});
  });

  assert.doesNotMatch(logged, /at .*error\.middleware/);
  assert.doesNotMatch(logged, /\n\s+at /);
});
