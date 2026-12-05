/**
 * Database-backed tests for operator registration-number uniqueness.
 * Gated behind TRANSITFLOW_DB_TESTS=1 so the default `npm test` run stays offline.
 *
 * Run with:
 *   TRANSITFLOW_DB_TESTS=1 node --import tsx --test test/operator.uniqueness.integration.test.ts
 *
 * Uses a dedicated test database and aborts if any other DB is selected.
 */

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Db } from "mongodb";

import type { RegisterOperatorInput } from "../src/validations/operator.validation.js";

type ServiceModule = typeof import("../src/services/operator.service.js");

const TEST_DB = "transitflow_hardening_test";
const RUN = process.env.TRANSITFLOW_DB_TESTS === "1";

let db: Db | undefined;
let disconnect: (() => Promise<void>) | undefined;
let initializeIndexes: (() => Promise<void>) | undefined;
let registerOperator:
  | ((input: RegisterOperatorInput, applicantUserId: string) => Promise<unknown>)
  | undefined;
let DuplicateApplicationError: ServiceModule["DuplicateApplicationError"] | undefined;
let objectId: typeof import("mongodb").ObjectId | undefined;

const OPERATORS = "operators";

function input(
  registrationNumber: string,
  overrides: Partial<RegisterOperatorInput> = {},
): RegisterOperatorInput {
  return {
    companyName: "Test Operator",
    registrationNumber,
    contactEmail: "ops@example.com",
    contactPhone: "01700000000",
    address: { city: "Dhaka", area: "Motijheel" },
    ...overrides,
  };
}

async function clearOperators(): Promise<void> {
  await db!.collection(OPERATORS).deleteMany({});
}

before(async () => {
  if (!RUN) return;

  process.env.DB_NAME = TEST_DB;

  const dbModule = await import("../src/config/db.js");
  const indexesModule = await import("../src/config/indexes.js");
  const serviceModule = await import("../src/services/operator.service.js");
  const mongodb = await import("mongodb");

  disconnect = dbModule.disconnectFromDatabase;
  initializeIndexes = indexesModule.initializeIndexes;
  registerOperator = serviceModule.registerOperator;
  DuplicateApplicationError = serviceModule.DuplicateApplicationError;
  objectId = mongodb.ObjectId;

  const connected = await dbModule.connectToDatabase();
  if (connected.databaseName !== TEST_DB) {
    await dbModule.disconnectFromDatabase();
    throw new Error(
      `SAFETY ABORT: connected DB "${connected.databaseName}" is not "${TEST_DB}".`,
    );
  }

  db = connected;
  await db.dropDatabase();
  await initializeIndexes();
});

after(async () => {
  if (!RUN) return;

  if (db) {
    if (db.databaseName !== TEST_DB) {
      throw new Error("SAFETY ABORT: refusing to drop a non-test database.");
    }
    await db.dropDatabase();
  }
  if (disconnect) {
    await disconnect();
  }
});

test("duplicate registration rejected when existing is PENDING", { skip: !RUN }, async () => {
  await clearOperators();
  await registerOperator!(input("REG-PEND-1"), "applicant-pend-1");

  await assert.rejects(
    () => registerOperator!(input("REG-PEND-1"), "applicant-pend-2"),
    (error: unknown) =>
      error instanceof DuplicateApplicationError! && error.reason === "REGISTRATION",
  );
});

test("duplicate registration rejected when existing is APPROVED", { skip: !RUN }, async () => {
  await clearOperators();
  await db!.collection(OPERATORS).insertOne({
    _id: new objectId!(),
    companyName: "Approved Co",
    registrationNumber: "REG-APP-1",
    contactEmail: "approved@example.com",
    contactPhone: "01700000000",
    address: { city: "Dhaka", area: "Gulshan" },
    status: "APPROVED",
    applicantUserId: "owner-approved-1",
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  await assert.rejects(
    () => registerOperator!(input("REG-APP-1"), "applicant-new-1"),
    (error: unknown) =>
      error instanceof DuplicateApplicationError! && error.reason === "REGISTRATION",
  );
});

test("duplicate registration rejected when existing is SUSPENDED", { skip: !RUN }, async () => {
  await clearOperators();
  await db!.collection(OPERATORS).insertOne({
    _id: new objectId!(),
    companyName: "Suspended Co",
    registrationNumber: "REG-SUS-1",
    contactEmail: "suspended@example.com",
    contactPhone: "01700000000",
    address: { city: "Dhaka", area: "Banani" },
    status: "SUSPENDED",
    applicantUserId: "owner-suspended-1",
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  await assert.rejects(
    () => registerOperator!(input("REG-SUS-1"), "applicant-new-2"),
    (error: unknown) =>
      error instanceof DuplicateApplicationError! && error.reason === "REGISTRATION",
  );
});

test("REJECTED application does not reserve the registration number", { skip: !RUN }, async () => {
  await clearOperators();
  await registerOperator!(input("REG-REJ-1"), "applicant-rejected");
  await db!
    .collection(OPERATORS)
    .updateOne({ registrationNumber: "REG-REJ-1" }, { $set: { status: "REJECTED" } });

  const reapplied = await registerOperator!(input("REG-REJ-1"), "applicant-rejected");
  assert.ok(reapplied);

  const docs = await db!.collection(OPERATORS).find({ registrationNumber: "REG-REJ-1" }).toArray();
  assert.equal(docs.length, 2, "rejected history must be preserved");
  assert.equal(docs.filter((doc) => doc.status === "REJECTED").length, 1);
  assert.equal(docs.filter((doc) => doc.status === "PENDING").length, 1);
});

test("applicant-level duplicate protection still works", { skip: !RUN }, async () => {
  await clearOperators();
  await registerOperator!(input("REG-APP-A"), "same-applicant");

  await assert.rejects(
    () => registerOperator!(input("REG-APP-B"), "same-applicant"),
    (error: unknown) =>
      error instanceof DuplicateApplicationError! && error.reason === "APPLICANT",
  );
});

test("concurrent submissions cannot bypass database uniqueness", { skip: !RUN }, async () => {
  await clearOperators();
  const attempts = Array.from({ length: 5 }, (_, index) =>
    registerOperator!(input("REG-CONC-1"), `concurrent-applicant-${index}`),
  );

  const results = await Promise.allSettled(attempts);
  const fulfilled = results.filter((result) => result.status === "fulfilled");
  const rejected = results.filter((result) => result.status === "rejected");

  assert.equal(fulfilled.length, 1, "exactly one submission should succeed");
  assert.equal(rejected.length, 4);

  for (const result of rejected) {
    if (result.status !== "rejected") continue;
    assert.ok(result.reason instanceof DuplicateApplicationError!);
    assert.equal((result.reason as { reason: string }).reason, "REGISTRATION");
  }

  const pending = await db!
    .collection(OPERATORS)
    .countDocuments({ registrationNumber: "REG-CONC-1", status: "PENDING" });
  assert.equal(pending, 1);
});

test("unidentified duplicate-key error is rethrown, not mapped to APPLICANT", { skip: !RUN }, async () => {
  await clearOperators();
  const emailIndex = "uniq_contact_email_test";
  await db!.collection(OPERATORS).createIndex({ contactEmail: 1 }, { name: emailIndex, unique: true });

  try {
    await registerOperator!(
      input("REG-UNK-1", { contactEmail: "dup@example.com" }),
      "unk-applicant-1",
    );

    await assert.rejects(
      () =>
        registerOperator!(
          input("REG-UNK-2", { contactEmail: "dup@example.com" }),
          "unk-applicant-2",
        ),
      (error: unknown) =>
        !(error instanceof DuplicateApplicationError!) &&
        (error as { code?: number }).code === 11000,
    );
  } finally {
    await db!
      .collection(OPERATORS)
      .dropIndex(emailIndex)
      .catch(() => undefined);
  }
});
