/**
 * Database-backed tests for operator registration-number uniqueness and the
 * index migration. Gated behind TRANSITFLOW_DB_TESTS=1 so the default `npm test`
 * run stays offline.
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

test("duplicate check runs when no valid active index exists", { skip: !RUN }, async () => {
  await clearOperators();
  for (const name of ["uniq_active_registration", "uniq_pending_registration"]) {
    try {
      await db!.collection(OPERATORS).dropIndex(name);
    } catch (error) {
      const code = (error as { code?: number }).code;
      if (code !== 27 && code !== 26) throw error;
    }
  }

  const now = new Date();
  const base = {
    companyName: "Dup Co",
    registrationNumber: "REG-NOIDX-1",
    contactEmail: "noidx@example.com",
    contactPhone: "01700000000",
    address: { city: "Dhaka", area: "Mirpur" },
    createdAt: now,
    updatedAt: now,
  };
  await db!.collection(OPERATORS).insertMany([
    { ...base, _id: new objectId!(), status: "APPROVED", applicantUserId: "noidx-1" },
    { ...base, _id: new objectId!(), status: "SUSPENDED", applicantUserId: "noidx-2" },
  ]);

  const before = await db!.collection(OPERATORS).countDocuments();
  await assert.rejects(() => initializeIndexes!(), /registration number/);
  assert.equal(await db!.collection(OPERATORS).countDocuments(), before);

  const indexes = await db!.collection(OPERATORS).indexes();
  assert.ok(
    !indexes.some((index) => index.name === "uniq_active_registration"),
    "must not create an index over conflicting data",
  );

  await clearOperators();
});

test("index with extra partial conditions is replaced with the exact definition", { skip: !RUN }, async () => {
  await clearOperators();
  for (const name of ["uniq_active_registration", "uniq_pending_registration"]) {
    try {
      await db!.collection(OPERATORS).dropIndex(name);
    } catch (error) {
      const code = (error as { code?: number }).code;
      if (code !== 27 && code !== 26) throw error;
    }
  }

  await db!.collection(OPERATORS).createIndex(
    { registrationNumber: 1 },
    {
      name: "uniq_active_registration",
      unique: true,
      partialFilterExpression: {
        status: { $in: ["PENDING", "APPROVED", "SUSPENDED"] },
        companyName: { $exists: true },
      },
    },
  );

  await initializeIndexes!();

  const indexes = await db!.collection(OPERATORS).indexes();
  const active = indexes.find((index) => index.name === "uniq_active_registration");
  assert.ok(active, "active registration index must exist");
  assert.equal(active!.unique, true);

  const partial = active!.partialFilterExpression as Record<string, unknown>;
  assert.deepEqual(Object.keys(partial), ["status"], "extra partial conditions must be removed");
  assert.deepEqual(
    [...((partial.status as { $in?: string[] }).$in ?? [])].sort(),
    ["APPROVED", "PENDING", "SUSPENDED"],
  );
});

test("index migration: old index replaced safely and idempotently", { skip: !RUN }, async () => {
  await clearOperators();

  // Remove current registration indexes so we can recreate the legacy one.
  for (const name of ["uniq_active_registration", "uniq_pending_registration"]) {
    try {
      await db!.collection(OPERATORS).dropIndex(name);
    } catch (error) {
      const code = (error as { code?: number }).code;
      if (code !== 27 && code !== 26) throw error;
    }
  }

  // Legacy index: only PENDING registration numbers were unique.
  await db!.collection(OPERATORS).createIndex(
    { registrationNumber: 1 },
    {
      name: "uniq_pending_registration",
      unique: true,
      partialFilterExpression: { status: "PENDING" },
    },
  );

  const now = new Date();
  const baseDoc = {
    companyName: "Migration Co",
    registrationNumber: "REG-MIG-1",
    contactEmail: "mig@example.com",
    contactPhone: "01700000000",
    address: { city: "Dhaka", area: "Uttara" },
    createdAt: now,
    updatedAt: now,
  };

  // Two active records share a registration number (allowed by the legacy index).
  await db!.collection(OPERATORS).insertMany([
    { ...baseDoc, _id: new objectId!(), status: "APPROVED", applicantUserId: "mig-1" },
    { ...baseDoc, _id: new objectId!(), status: "SUSPENDED", applicantUserId: "mig-2" },
  ]);
  const countBefore = await db!.collection(OPERATORS).countDocuments();

  // Migration must fail with a clear diagnostic and NOT modify data.
  await assert.rejects(() => initializeIndexes!(), /registration number/);

  assert.equal(
    await db!.collection(OPERATORS).countDocuments(),
    countBefore,
    "migration failure must not modify records",
  );
  const indexesAfterFailure = await db!.collection(OPERATORS).indexes();
  assert.ok(
    indexesAfterFailure.some((index) => index.name === "uniq_pending_registration"),
    "legacy index must remain after a failed migration",
  );

  // Resolve the conflict, then migrate successfully.
  await db!
    .collection(OPERATORS)
    .deleteOne({ registrationNumber: "REG-MIG-1", applicantUserId: "mig-1" });

  await initializeIndexes!();

  const indexes = await db!.collection(OPERATORS).indexes();
  assert.ok(
    !indexes.some((index) => index.name === "uniq_pending_registration"),
    "legacy index must be replaced",
  );

  const activeIndex = indexes.find((index) => index.name === "uniq_active_registration");
  assert.ok(activeIndex, "active registration index must exist");
  assert.equal(activeIndex!.unique, true);
  const partial = activeIndex!.partialFilterExpression as {
    status?: { $in?: string[] };
  };
  assert.deepEqual(
    [...(partial.status!.$in ?? [])].sort(),
    ["APPROVED", "PENDING", "SUSPENDED"],
  );

  // Idempotent on a second startup.
  await initializeIndexes!();
  const indexesAgain = await db!.collection(OPERATORS).indexes();
  assert.equal(
    indexesAgain.filter((index) => index.name === "uniq_active_registration").length,
    1,
  );

  // The new index now blocks a PENDING reuse of the active registration number.
  await assert.rejects(
    () =>
      db!.collection(OPERATORS).insertOne({
        ...baseDoc,
        _id: new objectId!(),
        status: "PENDING",
        applicantUserId: "mig-3",
      }),
    (error: unknown) => (error as { code?: number }).code === 11000,
  );
});
