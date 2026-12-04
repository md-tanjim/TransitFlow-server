import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Db } from "mongodb";

const TEST_DB = "transitflow_membership_index_test";
const RUN = process.env.TRANSITFLOW_DB_TESTS === "1";

let db: Db | undefined;
let disconnect: (() => Promise<void>) | undefined;
let initializeIndexes: (() => Promise<void>) | undefined;

before(async () => {
  if (!RUN) return;

  process.env.DB_NAME = TEST_DB;
  const dbModule = await import("../src/config/db.js");
  const indexesModule = await import("../src/config/indexes.js");
  disconnect = dbModule.disconnectFromDatabase;
  initializeIndexes = indexesModule.initializeIndexes;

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
  if (disconnect) await disconnect();
});

test("membership indexes are created with the intended definitions", { skip: !RUN }, async () => {
  const indexes = await db!.collection("operator_memberships").indexes();

  const uniquePair = indexes.find((index) => index.name === "uniq_operator_membership");
  assert.ok(uniquePair);
  assert.equal(uniquePair.unique, true);
  assert.deepEqual(uniquePair.key, { operatorId: 1, userId: 1 });

  assert.ok(indexes.some((index) => index.name === "membership_user_status_createdAt"));
  assert.ok(indexes.some((index) => index.name === "membership_operator_status_role_createdAt"));
});

test("one user can have memberships in multiple operators", { skip: !RUN }, async () => {
  const collection = db!.collection("operator_memberships");
  const { ObjectId } = await import("mongodb");
  const userId = new ObjectId();
  const operatorA = new ObjectId();
  const operatorB = new ObjectId();
  const now = new Date();

  await collection.insertMany([
    {
      userId,
      operatorId: operatorA,
      role: "OPERATOR_MANAGER",
      status: "ACTIVE",
      createdAt: now,
      updatedAt: now,
    },
    {
      userId,
      operatorId: operatorB,
      role: "COUNTER_AGENT",
      status: "ACTIVE",
      createdAt: now,
      updatedAt: now,
    },
  ]);

  assert.equal(await collection.countDocuments({ userId }), 2);
});

test("the same user cannot have duplicate membership documents for one operator", { skip: !RUN }, async () => {
  const collection = db!.collection("operator_memberships");
  const { ObjectId } = await import("mongodb");
  const userId = new ObjectId();
  const operatorId = new ObjectId();
  const now = new Date();
  const membership = {
    userId,
    operatorId,
    role: "OPERATOR_MANAGER",
    status: "ACTIVE",
    createdAt: now,
    updatedAt: now,
  };

  await collection.insertOne(membership);
  await assert.rejects(
    () => collection.insertOne({ ...membership }),
    (error: unknown) => (error as { code?: number }).code === 11000,
  );
});

test("removed membership retains the unique pair so rejoining updates the same record", { skip: !RUN }, async () => {
  const collection = db!.collection("operator_memberships");
  const { ObjectId } = await import("mongodb");
  const userId = new ObjectId();
  const operatorId = new ObjectId();
  const now = new Date();

  await collection.insertOne({
    userId,
    operatorId,
    role: "OPERATOR_MANAGER",
    status: "REMOVED",
    removedAt: now,
    createdAt: now,
    updatedAt: now,
  });

  const result = await collection.updateOne(
    { userId, operatorId, status: "REMOVED" },
    {
      $set: {
        role: "COUNTER_AGENT",
        status: "ACTIVE",
        updatedAt: new Date(),
      },
      $unset: { removedAt: "" },
    },
  );

  assert.equal(result.matchedCount, 1);
  assert.equal(await collection.countDocuments({ userId, operatorId }), 1);
  const active = await collection.findOne({ userId, operatorId });
  assert.equal(active?.status, "ACTIVE");
  assert.equal(active?.role, "COUNTER_AGENT");
});
