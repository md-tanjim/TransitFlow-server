/**
 * Database-backed integration tests for Phase 4C.4 (operator staff management).
 * Gated behind TRANSITFLOW_DB_TESTS=1.
 *
 * Run with:
 *   set "TRANSITFLOW_DB_TESTS=1" && node --import tsx --test test/operator-staff.integration.test.ts
 *
 * Real Express app, real Better Auth sessions, dedicated test database,
 * dynamically assigned port (listen 0). Never touches the production database.
 */

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Db } from "mongodb";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

const TEST_DB = "transitflow_staff_test";
const PROD_DB = "transitflow";
const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassw0rd!123";
const RUN = process.env.TRANSITFLOW_DB_TESTS === "1";
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

type Role = "PASSENGER" | "PLATFORM_ADMIN";

const STAFF_ROLES = ["OPERATOR_MANAGER", "COUNTER_AGENT"] as const;

type ObjectIdClass = typeof import("mongodb").ObjectId;
type MongoClientClass = typeof import("mongodb").MongoClient;

interface Client {
  jar: Map<string, string>;
}

interface TestUser {
  client: Client;
  email: string;
  userId: string;
}

let db: Db | undefined;
let server: Server | undefined;
let base = "";
let disconnect: (() => Promise<void>) | undefined;
let ObjectId: ObjectIdClass | undefined;
let MongoClient: MongoClientClass | undefined;
let baselineProd: { users: number; operators: number; invitations: number } | undefined;

let owner: TestUser | undefined;
let ownerOperatorId = "";
let otherOwner: TestUser | undefined;
let otherOperatorId = "";

let counter = 0;

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function newClient(): Client {
  return { jar: new Map() };
}

function storeCookies(client: Client, response: unknown): void {
  const headers = (response as { headers?: { getSetCookie?: () => string[] } }).headers;
  const raw = headers && typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
  for (const entry of raw) {
    const pair = entry.split(";")[0] ?? "";
    const eq = pair.indexOf("=");
    if (eq < 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (value === "") client.jar.delete(name);
    else client.jar.set(name, value);
  }
}

function cookieHeader(client: Client): string {
  return [...client.jar.entries()].map(([n, v]) => `${n}=${v}`).join("; ");
}

async function http(
  client: Client | null,
  method: string,
  path: string,
  options: { body?: unknown; rawCookie?: string } = {},
): Promise<{ status: number; json: any; text: string }> {
  const headers: Record<string, string> = { Origin: ORIGIN };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const cookie = options.rawCookie ?? (client ? cookieHeader(client) : "");
  if (cookie) headers.cookie = cookie;

  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  if (client) storeCookies(client, response);

  const text = await response.text();
  let json: any = text;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* raw */
  }
  return { status: response.status, json, text };
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

async function createUser(
  role: Role,
  label: string,
  options: { verified?: boolean } = {},
): Promise<TestUser> {
  const client = newClient();
  const email = `${label}-${stamp}-${counter++}@example.com`.toLowerCase();
  const signup = await http(client, "POST", "/api/auth/sign-up/email", {
    body: { name: label, email, password: PASSWORD },
  });
  assert.equal(signup.status, 200, `signup failed: ${signup.text}`);
  const userId: string = signup.json.user.id;

  const set: Record<string, unknown> = {};
  if (role !== "PASSENGER") set.role = role;
  if (options.verified) set.emailVerified = true;
  if (Object.keys(set).length > 0) {
    await db!.collection("user").updateOne({ email }, { $set: set });
  }

  return { client, email, userId };
}

/** Creates a verified PASSENGER then assigns them as staff of `operatorId`. */
async function createStaff(
  label: string,
  role: (typeof STAFF_ROLES)[number],
  operatorId: string = ownerOperatorId,
): Promise<TestUser> {
  const user = await createUser("PASSENGER", label, { verified: true });
  await db!.collection("operator_memberships").insertOne({
    _id: new ObjectId!(),
    userId: new ObjectId!(user.userId),
    operatorId: new ObjectId!(operatorId),
    role,
    status: "ACTIVE",
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  return user;
}

async function createApprovedOperator(
  ownerUserId: string,
  label: string,
  status: "APPROVED" | "SUSPENDED" = "APPROVED",
): Promise<string> {
  const id = new ObjectId!();
  const now = new Date();
  await db!.collection("operators").insertOne({
    _id: id,
    companyName: `${label} Coach`,
    registrationNumber: `${label}-REG-${stamp}`.toUpperCase(),
    contactEmail: `${label}-ops@example.com`,
    contactPhone: "01700000000",
    address: { city: "Dhaka", area: "Motijheel" },
    status,
    applicantUserId: ownerUserId,
    createdAt: now,
    updatedAt: now,
  });
  await db!.collection("operator_memberships").insertOne({
    _id: new ObjectId!(),
    userId: new ObjectId!(ownerUserId),
    operatorId: id,
    role: "OPERATOR_OWNER",
    status: "ACTIVE",
    createdAt: now,
    updatedAt: now,
  });
  return id.toHexString();
}

async function setOperatorStatus(operatorId: string, status: "APPROVED" | "SUSPENDED") {
  await db!
    .collection("operators")
    .updateOne({ _id: new ObjectId!(operatorId) }, { $set: { status } });
}

async function clearAllStaff(): Promise<void> {
  await db!.collection("operator_memberships").deleteMany({
    role: { $in: [...STAFF_ROLES] },
  });
}

async function staffDoc(email: string): Promise<any> {
  return db!.collection("user").findOne({ email });
}

async function prodCounts() {
  assert.ok(MongoClient, "MongoClient not initialized");
  const client = new MongoClient(process.env.MONGODB_URI as string);
  try {
    await client.connect();
    const prod = client.db(PROD_DB);
    return {
      users: await prod.collection("user").countDocuments(),
      operators: await prod.collection("operators").countDocuments(),
      invitations: await prod.collection("operatorInvitations").countDocuments(),
    };
  } finally {
    await client.close();
  }
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

before(async () => {
  if (!RUN) return;

  process.env.DB_NAME = TEST_DB;

  const dbModule = await import("../src/config/db.js");
  const indexesModule = await import("../src/config/indexes.js");
  const authModule = await import("../src/config/auth.js");
  const appModule = await import("../src/app.js");
  const mongodb = await import("mongodb");

  disconnect = dbModule.disconnectFromDatabase;
  ObjectId = mongodb.ObjectId;
  MongoClient = mongodb.MongoClient;

  const connected = await dbModule.connectToDatabase();
  if (connected.databaseName !== TEST_DB) {
    await dbModule.disconnectFromDatabase();
    throw new Error(`SAFETY ABORT: connected DB "${connected.databaseName}" is not "${TEST_DB}".`);
  }

  db = connected;
  await db.dropDatabase();
  await indexesModule.initializeIndexes();

  server = await new Promise<Server>((resolve) => {
    const s = appModule.createApp(authModule.createAuth()).listen(0, () => resolve(s));
  });
  const address = server.address() as AddressInfo;
  base = `http://127.0.0.1:${address.port}`;

  baselineProd = await prodCounts();

  owner = await createUser("PASSENGER", "owner");
  ownerOperatorId = await createApprovedOperator(owner.userId, "Primary");

  otherOwner = await createUser("PASSENGER", "other-owner");
  otherOperatorId = await createApprovedOperator(otherOwner.userId, "Secondary");
});

after(async () => {
  if (!RUN) return;

  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
  }
  if (db) {
    if (db.databaseName !== TEST_DB) {
      throw new Error("SAFETY ABORT: refusing to drop a non-test database.");
    }
    await db.dropDatabase();
  }
  if (disconnect) {
    await disconnect();
  }
  if (baselineProd) {
    const afterProd = await prodCounts();
    assert.deepEqual(afterProd, baselineProd, "production database must be untouched");
  }
});

// ---------------------------------------------------------------------------
// 1-6. Authorization
// ---------------------------------------------------------------------------

test("authorization: 401 unauthenticated, 403 non-owner, 403, owner allowed", { skip: !RUN }, async () => {
  const anon = await http(null, "GET", `/api/operators/${ownerOperatorId}/staff`);
  assert.equal(anon.status, 401);

  const passenger = await createUser("PASSENGER", "authz-passenger");
  const managerWithoutMembership = await createUser("PASSENGER", "authz-no-membership-a");
  const counterWithoutMembership = await createUser("PASSENGER", "authz-no-membership-b");
  const admin = await createUser("PLATFORM_ADMIN", "authz-admin");

  for (const [label, user] of [
    ["PASSENGER", passenger],
    ["PASSENGER_WITHOUT_MEMBERSHIP", managerWithoutMembership],
    ["PASSENGER_WITHOUT_MEMBERSHIP", counterWithoutMembership],
    ["PLATFORM_ADMIN", admin],
  ] as const) {
    const response = await http(user.client, "GET", `/api/operators/${ownerOperatorId}/staff`);
    assert.equal(response.status, 403, `${label} list must be forbidden`);

    const deleteAttempt = await http(
      user.client,
      "DELETE",
      `/api/operators/${ownerOperatorId}/staff/${"a".repeat(24)}`,
    );
    assert.equal(deleteAttempt.status, 403, `${label} delete must be forbidden`);
  }

  const allowed = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/staff`);
  assert.equal(allowed.status, 200);
});

test("company context: one account can have different roles in different operators", { skip: !RUN }, async () => {
  // The owner is an OWNER in Company A, but only a MANAGER in Company B.
  await db!.collection("operator_memberships").insertOne({
    _id: new ObjectId!(),
    userId: new ObjectId!(owner!.userId),
    operatorId: new ObjectId!(otherOperatorId),
    role: "OPERATOR_MANAGER",
    status: "ACTIVE",
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  const companyA = await http(
    owner!.client,
    "GET",
    `/api/operators/${ownerOperatorId}/staff`,
  );
  assert.equal(companyA.status, 200, companyA.text);

  const companyB = await http(
    owner!.client,
    "GET",
    `/api/operators/${otherOperatorId}/staff`,
  );
  assert.equal(companyB.status, 403, "OPERATOR_MANAGER membership must not grant owner-only access");

  const memberships = await db!.collection("operator_memberships")
    .find({ userId: new ObjectId!(owner!.userId) })
    .toArray();
  assert.equal(memberships.find((m) => m.operatorId.toHexString() === ownerOperatorId)?.role, "OPERATOR_OWNER");
  assert.equal(memberships.find((m) => m.operatorId.toHexString() === otherOperatorId)?.role, "OPERATOR_MANAGER");
});

// ---------------------------------------------------------------------------
// 7-13. Listing
// ---------------------------------------------------------------------------

test("listing: only own-operator managers and counter agents, ordered newest first", { skip: !RUN }, async () => {
  await clearAllStaff();

  const expected: TestUser[] = [];
  for (let i = 0; i < 5; i += 1) {
    expected.push(await createStaff(`list-${i}`, i % 2 === 0 ? "OPERATOR_MANAGER" : "COUNTER_AGENT"));
    // Deterministic ordering: later index == newer.
    await db!.collection("user").updateOne(
      { email: expected[i].email },
      { $set: { createdAt: new Date(1_700_000_000_000 + i * 1000) } },
    );
  }

  // A passenger with no operator and staff belonging to another operator.
  const passenger = await createUser("PASSENGER", "listing-passenger");
  const otherOperatorStaff = await createStaff("listing-other", "COUNTER_AGENT", otherOperatorId);

  const all = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/staff?limit=100`);
  assert.equal(all.status, 200);
  assert.equal(all.json.data.pagination.total, 5, "only own-operator staff are counted");
  assert.equal(all.json.data.items.length, 5);

  const emails = all.json.data.items.map((i: any) => i.email);
  assert.deepEqual(
    emails,
    [4, 3, 2, 1, 0].map((i) => expected[i].email),
    "newest first",
  );

  assert.ok(!emails.includes(owner!.email), "owner must not be listed (8)");
  assert.ok(!emails.includes(passenger.email), "passenger must not be listed (9)");
  assert.ok(
    !emails.includes(otherOperatorStaff.email),
    "another operator's staff must not be listed (10)",
  );

  // 12. Safe DTO — only the five approved fields, no credentials/internal fields.
  const allowedKeys = ["createdAt", "email", "id", "name", "role"];
  for (const item of all.json.data.items) {
    assert.deepEqual(Object.keys(item).sort(), allowedKeys, JSON.stringify(Object.keys(item)));
    assert.match(item.id, /^[a-f0-9]{24}$/);
    assert.ok(["OPERATOR_MANAGER", "COUNTER_AGENT"].includes(item.role));
    assert.equal(typeof item.createdAt, "string");
    assert.ok(!("operatorId" in item));
    assert.ok(!("password" in item));
    assert.ok(!("account" in item));
    assert.ok(!("session" in item));
  }

  // 11. Pagination.
  const page2 = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/staff?page=2&limit=2`);
  assert.equal(page2.json.data.pagination.page, 2);
  assert.equal(page2.json.data.pagination.limit, 2);
  assert.equal(page2.json.data.pagination.total, 5);
  assert.equal(page2.json.data.pagination.totalPages, 3);
  assert.equal(page2.json.data.items.length, 2);
  assert.deepEqual(
    page2.json.data.items.map((i: any) => i.email),
    [expected[2].email, expected[1].email],
  );

  const bad = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/staff?page=0`);
  assert.equal(bad.status, 400);
  const unknown = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/staff?extra=1`);
  assert.equal(unknown.status, 400);

  await clearAllStaff();
});

test("listing: suspended operator owner can still list staff", { skip: !RUN }, async () => {
  await clearAllStaff();
  await createStaff("suspended-staff", "OPERATOR_MANAGER");
  await setOperatorStatus(ownerOperatorId, "SUSPENDED");

  try {
    const response = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/staff`);
    assert.equal(response.status, 200, response.text);
    assert.equal(response.json.data.pagination.total, 1);
  } finally {
    await setOperatorStatus(ownerOperatorId, "APPROVED");
    await clearAllStaff();
  }
});

// ---------------------------------------------------------------------------
// 14-25. Removal
// ---------------------------------------------------------------------------

test("removal: manager and counter agent are removed with correct state", { skip: !RUN }, async () => {
  await clearAllStaff();
  const manager = await createStaff("remove-manager", "OPERATOR_MANAGER");
  const counterAgent = await createStaff("remove-counter", "COUNTER_AGENT");

  const accountsBefore = await db!.collection("account").countDocuments();

  // 14. Manager removal.
  const managerResponse = await http(
    owner!.client,
    "DELETE",
    `/api/operators/${ownerOperatorId}/staff/${manager.userId}`,
  );
  assert.equal(managerResponse.status, 200, managerResponse.text);
  assert.equal(managerResponse.json.data.role, "OPERATOR_MANAGER");
  assert.equal(managerResponse.json.data.status, "REMOVED");
  assert.equal(managerResponse.json.data.email, manager.email);

  // Removal changes the company membership, not the global account.
  const managerDoc = await staffDoc(manager.email);
  assert.equal(managerDoc.role, "PASSENGER");
  const managerMembership = await db!.collection("operator_memberships").findOne({
    operatorId: new ObjectId!(ownerOperatorId),
    userId: new ObjectId!(manager.userId),
  });
  assert.equal(managerMembership?.status, "REMOVED");

  // 15. Counter agent removal.
  const counterResponse = await http(
    owner!.client,
    "DELETE",
    `/api/operators/${ownerOperatorId}/staff/${counterAgent.userId}`,
  );
  assert.equal(counterResponse.status, 200, counterResponse.text);
  assert.equal(counterResponse.json.data.role, "COUNTER_AGENT");
  assert.equal(counterResponse.json.data.status, "REMOVED");

  const counterDoc = await staffDoc(counterAgent.email);
  assert.equal(counterDoc.role, "PASSENGER");
  const counterMembership = await db!.collection("operator_memberships").findOne({
    operatorId: new ObjectId!(ownerOperatorId),
    userId: new ObjectId!(counterAgent.userId),
  });
  assert.equal(counterMembership?.status, "REMOVED");

  // 18. Account stays intact: same user document and no records deleted.
  const stillExists = await db!
    .collection("user")
    .countDocuments({ email: manager.email });
  assert.equal(stillExists, 1, "user account must not be deleted");
  assert.equal(
    await db!.collection("account").countDocuments(),
    accountsBefore,
    "auth account/credential records must be untouched",
  );

  await clearAllStaff();
});

test("removal: removed membership loses company access; global session remains unchanged", { skip: !RUN }, async () => {
  await clearAllStaff();
  const staff = await createStaff("post-removal", "OPERATOR_MANAGER");

  const before = await http(staff.client, "GET", `/api/operators/${ownerOperatorId}/staff`);
  assert.equal(before.status, 403, "staff cannot access owner endpoints before removal either");

  await http(owner!.client, "DELETE", `/api/operators/${ownerOperatorId}/staff/${staff.userId}`);

  // The fresh session remains a global PASSENGER; company roles live in memberships.
  const session = await http(staff.client, "GET", "/api/auth/get-session");
  assert.equal(session.status, 200);
  assert.equal(session.json?.user?.role, "PASSENGER");
  assert.equal(session.json?.user?.operatorId ?? null, null);

  const after = await http(staff.client, "GET", `/api/operators/${ownerOperatorId}/staff`);
  assert.equal(after.status, 403, "removed user must be refused by owner endpoints");

  // Their session is still valid (they can use public auth endpoints).
  const health = await http(staff.client, "GET", "/api/health");
  assert.equal(health.status, 200);

  await clearAllStaff();
});

test("removal: owner cannot remove themselves (409)", { skip: !RUN }, async () => {
  const response = await http(owner!.client, "DELETE", `/api/operators/${ownerOperatorId}/staff/${owner!.userId}`);
  assert.equal(response.status, 409);

  const doc = await staffDoc(owner!.email);
  assert.equal(doc.role, "PASSENGER", "company ownership must not change the global account role");
  const membership = await db!.collection("operator_memberships").findOne({
    operatorId: new ObjectId!(ownerOperatorId),
    userId: new ObjectId!(owner!.userId),
  });
  assert.equal(membership?.role, "OPERATOR_OWNER");
  assert.equal(membership?.status, "ACTIVE");
});

test("removal: another operator's staff and unknown users are 404", { skip: !RUN }, async () => {
  await clearAllStaff();
  const otherStaff = await createStaff("other-op-remove", "OPERATOR_MANAGER", otherOperatorId);
  const passenger = await createUser("PASSENGER", "cannot-remove-passenger");

  // 21. Other operator's staff — scoped lookup, no existence disclosure.
  const cross = await http(owner!.client, "DELETE", `/api/operators/${ownerOperatorId}/staff/${otherStaff.userId}`);
  assert.equal(cross.status, 404);
  assert.equal((await staffDoc(otherStaff.email)).role, "PASSENGER");
  const otherMembership = await db!.collection("operator_memberships").findOne({
    operatorId: new ObjectId!(otherOperatorId),
    userId: new ObjectId!(otherStaff.userId),
  });
  assert.equal(otherMembership?.status, "ACTIVE");

  // 22. Passenger (no operator assignment).
  const passengerAttempt = await http(
    owner!.client,
    "DELETE",
    `/api/operators/${ownerOperatorId}/staff/${passenger.userId}`,
  );
  assert.equal(passengerAttempt.status, 404);
  assert.equal((await staffDoc(passenger.email)).role, "PASSENGER");

  // 23. Nonexistent user.
  const missing = await http(
    owner!.client,
    "DELETE",
    `/api/operators/${ownerOperatorId}/staff/${new ObjectId!().toHexString()}`,
  );
  assert.equal(missing.status, 404);

  // Malformed id rejected by validation.
  const malformed = await http(owner!.client, "DELETE", `/api/operators/${ownerOperatorId}/staff/not-an-id`);
  assert.equal(malformed.status, 400);

  await clearAllStaff();
});

test("removal: suspended operator owner can still remove staff", { skip: !RUN }, async () => {
  await clearAllStaff();
  const staff = await createStaff("suspended-remove", "COUNTER_AGENT");
  await setOperatorStatus(ownerOperatorId, "SUSPENDED");

  try {
    const response = await http(owner!.client, "DELETE", `/api/operators/${ownerOperatorId}/staff/${staff.userId}`);
    assert.equal(response.status, 200, response.text);
    assert.equal((await staffDoc(staff.email)).role, "PASSENGER");
    const membership = await db!.collection("operator_memberships").findOne({
      operatorId: new ObjectId!(ownerOperatorId),
      userId: new ObjectId!(staff.userId),
    });
    assert.equal(membership?.status, "REMOVED");
  } finally {
    await setOperatorStatus(ownerOperatorId, "APPROVED");
    await clearAllStaff();
  }
});

test("removal: concurrent attempts perform only one transition", { skip: !RUN }, async () => {
  await clearAllStaff();
  const staff = await createStaff("concurrent-remove", "OPERATOR_MANAGER");
  const cookie = cookieHeader(owner!.client);

  const responses = await Promise.all([
    http(null, "DELETE", `/api/operators/${ownerOperatorId}/staff/${staff.userId}`, { rawCookie: cookie }),
    http(null, "DELETE", `/api/operators/${ownerOperatorId}/staff/${staff.userId}`, { rawCookie: cookie }),
    http(null, "DELETE", `/api/operators/${ownerOperatorId}/staff/${staff.userId}`, { rawCookie: cookie }),
  ]);

  const statuses = responses.map((r) => r.status);
  const successes = statuses.filter((s) => s === 200);
  assert.equal(successes.length, 1, `statuses=${JSON.stringify(statuses)}`);
  // Losers see 409 (pre-read still saw staff) or 404 (already unassigned).
  for (const s of statuses.filter((s) => s !== 200)) {
    assert.ok([404, 409].includes(s), `unexpected loser status ${s}`);
  }

  const doc = await staffDoc(staff.email);
  assert.equal(doc.role, "PASSENGER");
  assert.ok(!("operatorId" in doc));
  const removedMembership = await db!.collection("operator_memberships").findOne({
    operatorId: new ObjectId!(ownerOperatorId),
    userId: new ObjectId!(staff.userId),
  });
  assert.equal(removedMembership?.status, "REMOVED");

  await clearAllStaff();
});

// ---------------------------------------------------------------------------
// 27-28. Regression
// ---------------------------------------------------------------------------

test("regression: invitation creation/acceptance and Phase 4A/4B still work", { skip: !RUN }, async () => {
  const health = await http(null, "GET", "/api/health");
  assert.equal(health.status, 200);
  const authOk = await http(null, "GET", "/api/auth/ok");
  assert.equal(authOk.status, 200);

  // Phase 4A: apply + my-application.
  const applicant = await createUser("PASSENGER", "regress-applicant");
  const apply = await http(applicant.client, "POST", "/api/operators/apply", {
    body: {
      companyName: "Staff Regression Co",
      registrationNumber: `REG-STAFF-REGRESSION-${stamp}`.toUpperCase(),
      contactEmail: "regression@example.com",
      contactPhone: "01700000000",
      address: { city: "Dhaka", area: "Motijheel" },
    },
  });
  assert.equal(apply.status, 201);
  const mine = await http(applicant.client, "GET", "/api/operators/my-application");
  assert.equal(mine.status, 200);
  assert.equal(mine.json.data.id, apply.json.data.id);

  // Phase 4B: admin listing.
  const admin = await createUser("PLATFORM_ADMIN", "regress-admin");
  const adminList = await http(admin.client, "GET", "/api/admin/operators");
  assert.equal(adminList.status, 200);

  // Stage 4C.3: invitation creation + acceptance still work.
  const invitee = await createUser("PASSENGER", "staff-regress-invitee", { verified: true });
  const created = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/invitations`, {
    body: { email: invitee.email, role: "OPERATOR_MANAGER" },
  });
  assert.equal(created.status, 201, created.text);

  const accepted = await http(invitee.client, "POST", "/api/invitations/accept", {
    body: { token: created.json.data.token },
  });
  assert.equal(accepted.status, 200, accepted.text);

  const inviteeDoc = await staffDoc(invitee.email);
  assert.equal(inviteeDoc.role, "PASSENGER", "acceptance must not change the global account role");
  assert.ok(!("operatorId" in inviteeDoc), "acceptance must not assign a global operatorId");

  const inviteeMembership = await db!.collection("operator_memberships").findOne({
    operatorId: new ObjectId!(ownerOperatorId),
    userId: new ObjectId!(invitee.userId),
  });
  assert.equal(inviteeMembership?.role, "OPERATOR_MANAGER");
  assert.equal(inviteeMembership?.status, "ACTIVE");

  // The new company membership is now visible in the staff list.
  const list = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/staff?limit=100`);
  assert.equal(list.status, 200);
  assert.ok(list.json.data.items.some((i: any) => i.email === invitee.email));

  await clearAllStaff();
});
