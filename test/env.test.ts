/**
 * Unit tests for centralized environment validation (no database, no secrets).
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { parseEnv } from "../src/config/env.js";

const valid = {
  PORT: "5001",
  MONGODB_URI: "mongodb+srv://user:password@cluster.example.net",
  DB_NAME: "transitflow",
  FRONTEND_URL: "http://localhost:3000",
  BETTER_AUTH_SECRET: "s".repeat(64),
  BETTER_AUTH_URL: "http://localhost:5000",
};

test("valid configuration parses", () => {
  const env = parseEnv(valid);
  assert.equal(env.PORT, 5001);
  assert.equal(env.DB_NAME, "transitflow");
  assert.equal(env.FRONTEND_URL, "http://localhost:3000");
  assert.equal(env.BETTER_AUTH_URL, "http://localhost:5000");
  assert.equal(env.TRIP_TURNAROUND_MINUTES, 60);
});

test("PORT defaults to 5000 when not supplied", () => {
  const { PORT, ...rest } = valid;
  void PORT;
  assert.equal(parseEnv(rest).PORT, 5000);
});

test("PORT must be a valid TCP port", () => {
  for (const port of ["0", "65536", "abc", "-1"]) {
    assert.throws(() => parseEnv({ ...valid, PORT: port }), /PORT/, `port ${port} should fail`);
  }
});

test("trip turnaround is configurable and defaults to 60 minutes", () => {
  assert.equal(parseEnv(valid).TRIP_TURNAROUND_MINUTES, 60);
  assert.equal(parseEnv({ ...valid, TRIP_TURNAROUND_MINUTES: "0" }).TRIP_TURNAROUND_MINUTES, 0);
  assert.equal(parseEnv({ ...valid, TRIP_TURNAROUND_MINUTES: "45" }).TRIP_TURNAROUND_MINUTES, 45);
  assert.equal(parseEnv({ ...valid, TRIP_TURNAROUND_MINUTES: "1440" }).TRIP_TURNAROUND_MINUTES, 1440);
});

test("trip turnaround rejects negative, fractional and excessive values", () => {
  for (const value of ["-1", "1.5", "1441", "invalid"]) {
    assert.throws(() => parseEnv({ ...valid, TRIP_TURNAROUND_MINUTES: value }), /TRIP_TURNAROUND_MINUTES/);
  }
});

test("missing DB_NAME fails", () => {
  const { DB_NAME, ...rest } = valid;
  void DB_NAME;
  assert.throws(() => parseEnv(rest), /DB_NAME/);
});

test("MONGODB_URI scheme is validated", () => {
  assert.throws(() => parseEnv({ ...valid, MONGODB_URI: "https://example.com" }), /MONGODB_URI/);
});

test("obviously incomplete MongoDB URIs are rejected", () => {
  for (const bad of [
    "mongodb://",
    "mongodb+srv://",
    "mongodb:// host",
    "mongodb://host /db",
    "mongodb://user:pass@ host",
    "mongodb:///db",
  ]) {
    assert.throws(
      () => parseEnv({ ...valid, MONGODB_URI: bad }),
      /MONGODB_URI/,
      `MONGODB_URI ${JSON.stringify(bad)} should fail`,
    );
  }
});

test("hostless MongoDB URIs are rejected", () => {
  for (const bad of [
    "mongodb://@",
    "mongodb://:27017",
    "mongodb://user:pass@",
    "mongodb://,",
    "mongodb://[]/",
  ]) {
    assert.throws(
      () => parseEnv({ ...valid, MONGODB_URI: bad }),
      /MONGODB_URI/,
      `MONGODB_URI ${JSON.stringify(bad)} should fail`,
    );
  }
});

test("valid MongoDB connection strings are accepted", () => {
  for (const good of [
    "mongodb://localhost:27017/transitflow",
    "mongodb+srv://user:pass@cluster0.example.net/db?retryWrites=true",
    "mongodb://h1:27017,h2:27017/transitflow",
    "mongodb://user:pass@host:27017/transitflow",
    "mongodb://[::1]:27017/transitflow",
  ]) {
    assert.doesNotThrow(
      () => parseEnv({ ...valid, MONGODB_URI: good }),
      `MONGODB_URI ${JSON.stringify(good)} should pass`,
    );
  }
});

test("FRONTEND_URL must be an absolute http(s) origin", () => {
  for (const bad of [
    "",
    "localhost:3000",
    "http://localhost:3000/api",
    "ftp://example.com",
    "http://example.com?x=1",
    "http://example.com#frag",
  ]) {
    assert.throws(
      () => parseEnv({ ...valid, FRONTEND_URL: bad }),
      /FRONTEND_URL/,
      `FRONTEND_URL ${JSON.stringify(bad)} should fail`,
    );
  }
});

test("FRONTEND_URL credentials are rejected", () => {
  for (const bad of [
    "http://user:pass@example.com",
    "http://user@example.com",
    "https://user:pw@example.com:8443",
  ]) {
    assert.throws(
      () => parseEnv({ ...valid, FRONTEND_URL: bad }),
      /FRONTEND_URL/,
      `FRONTEND_URL ${JSON.stringify(bad)} should reject credentials`,
    );
  }
});

test("FRONTEND_URL is normalized to a canonical origin", () => {
  assert.equal(
    parseEnv({ ...valid, FRONTEND_URL: "http://localhost:3000/" }).FRONTEND_URL,
    "http://localhost:3000",
  );
  assert.equal(
    parseEnv({ ...valid, FRONTEND_URL: "HTTP://LOCALHOST:80" }).FRONTEND_URL,
    "http://localhost",
  );
  assert.equal(
    parseEnv({ ...valid, FRONTEND_URL: "https://Example.COM:443" }).FRONTEND_URL,
    "https://example.com",
  );
});

test("missing FRONTEND_URL fails (no silent wildcard origin)", () => {
  const { FRONTEND_URL, ...rest } = valid;
  void FRONTEND_URL;
  assert.throws(() => parseEnv(rest), /FRONTEND_URL/);
});

test("BETTER_AUTH_URL is validated as an origin", () => {
  assert.throws(() => parseEnv({ ...valid, BETTER_AUTH_URL: "not-a-url" }), /BETTER_AUTH_URL/);
  assert.throws(
    () => parseEnv({ ...valid, BETTER_AUTH_URL: "http://user:pass@localhost:5000" }),
    /BETTER_AUTH_URL/,
  );
});

test("BETTER_AUTH_URL is normalized to a canonical origin", () => {
  assert.equal(
    parseEnv({ ...valid, BETTER_AUTH_URL: "http://localhost:5000/" }).BETTER_AUTH_URL,
    "http://localhost:5000",
  );
});

test("BETTER_AUTH_SECRET must be long enough", () => {
  assert.throws(() => parseEnv({ ...valid, BETTER_AUTH_SECRET: "short" }), /BETTER_AUTH_SECRET/);
});

test("validation errors never contain secret values", () => {
  const secret = "leak-marker-secret";
  try {
    parseEnv({ ...valid, BETTER_AUTH_SECRET: secret });
    assert.fail("expected validation to fail");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    assert.match(message, /BETTER_AUTH_SECRET/);
    assert.doesNotMatch(message, /leak-marker-secret/);
  }
});
