/**
 * Database-backed integration tests for the Phase 4B admin operator API.
 *
 * Gated behind TRANSITFLOW_DB_TESTS=1 so the default `npm test` stays offline.
 *
 * Run with:
 *   set "TRANSITFLOW_DB_TESTS=1" && node --import tsx --test test/admin.operator.integration.test.ts
 *
 * Uses the real Express app, real Better Auth sessions and a dedicated test
 * database. Aborts if any other database is selected and never touches the
 * production database (only read-only count checks).
 */

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Db } from "mongodb";
import type { Server } from "node:http";

const TEST_DB = "transitflow_admin_test";
const PROD_DB = "transitflow";
const PORT = 5057;
const BASE = `http://localhost:${PORT}`;
const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassw0rd!123";
const RUN = process.env.TRANSITFLOW_DB_TESTS === "1";
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

type Role =
  | "PASSENGER"
  | "OPERATOR_OWNER"
  | "OPERATOR_MANAGER"
  | "COUNTER_AGENT"
  | "PLATFORM_ADMIN";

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
let disconnect: (() => Promise<void>) | undefined;
let ObjectId: ObjectIdClass | undefined;
let MongoClient: MongoClientClass | undefined;
let baselineProd: { users: number; operators: number } | undefined;

let admin: TestUser | undefined;
let passengerRole: TestUser | undefined;
let ownerRole: TestUser | undefined;
let managerRole: TestUser | undefined;
let counterRole: TestUser | undefined;

let emailCounter = 0;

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
  return [...client.jar.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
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

  const response = await fetch(`${BASE}${path}`, {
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
    /* keep raw text */
  }

  return { status: response.status, json, text };
}

async function createUser(role: Role, label: string): Promise<TestUser> {
  const client = newClient();
  const email = `${label}-${stamp}-${emailCounter++}@example.com`.toLowerCase();

  const signup = await http(client, "POST", "/api/auth/sign-up/email", {
    body: { name: label, email, password: PASSWORD },
  });
  assert.equal(signup.status, 200, `signup failed for ${label}: ${signup.text}`);

  const userId: string = signup.json.user.id;

  if (role !== "PASSENGER") {
    const updated = await db!.collection("user").updateOne({ email }, { $set: { role } });
    assert.equal(updated.matchedCount, 1, `role update failed for ${label}`);

    // Better Auth reads the user from MongoDB on getSession (no cookie cache),
    // so the existing session immediately reflects the new role.
    const session = await http(client, "GET", "/api/auth/get-session");
    assert.equal(session.json?.user?.role, role, `session role mismatch for ${label}`);
  }

  return { client, email, userId };
}

function applicationBody(registrationNumber: string) {
  return {
    companyName: "Test Operator",
    registrationNumber,
    contactEmail: "ops@example.com",
    contactPhone: "01700000000",
    address: { city: "Dhaka", area: "Motijheel" },
  };
}

async function applyForOperator(client: Client, registrationNumber: string): Promise<string> {
  const response = await http(client, "POST", "/api/operators/apply", {
    body: applicationBody(registrationNumber.toUpperCase()),
  });
  assert.equal(response.status, 201, `apply failed: ${response.text}`);
  return response.json.data.id;
}

async function clearOperators(): Promise<void> {
  await db!.collection("operators").deleteMany({});
}

async function prodCounts(): Promise<{ users: number; operators: number }> {
  assert.ok(MongoClient, "MongoClient not initialized");
  const client = new MongoClient(process.env.MONGODB_URI as string);
  try {
    await client.connect();
    const prod = client.db(PROD_DB);
    return {
      users: await prod.collection("user").countDocuments(),
      operators: await prod.collection("operators").countDocuments(),
    };
  } finally {
    await client.close();
  }
}

before(async () => {
  if (!RUN) return;

  process.env.DB_NAME = TEST_DB;
  process.env.BETTER_AUTH_URL = BASE;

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
    throw new Error(
      `SAFETY ABORT: connected DB "${connected.databaseName}" is not "${TEST_DB}".`,
    );
  }

  db = connected;
  await db.dropDatabase();
  await indexesModule.initializeIndexes();

  const auth = authModule.createAuth();
  const app = appModule.createApp(auth);
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(PORT, () => resolve(s));
  });

  baselineProd = await prodCounts();

  admin = await createUser("PLATFORM_ADMIN", "admin");
  passengerRole = await createUser("PASSENGER", "passenger-role");
  ownerRole = await createUser("OPERATOR_OWNER", "owner-role");
  managerRole = await createUser("OPERATOR_MANAGER", "manager-role");
  counterRole = await createUser("COUNTER_AGENT", "counter-role");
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
// Transaction capability
// ---------------------------------------------------------------------------

test("MongoDB deployment supports transactions (replica set or mongos)", { skip: !RUN }, async () => {
  const hello = await db!.admin().command({ hello: 1 });
  const setName = typeof hello.setName === "string" ? hello.setName : null;
  const msg = typeof hello.msg === "string" ? hello.msg : null;
  const supported = setName !== null || msg === "isdbgrid";

  console.log(
    `Transaction support evidence: ${JSON.stringify({ ok: hello.ok, setName, msg, isWritablePrimary: !!hello.isWritablePrimary })}`,
  );

  assert.ok(
    supported,
    `Transactions unavailable: server is neither a replica-set member nor mongos (${JSON.stringify({ ok: hello.ok, setName, msg })})`,
  );
});

// ---------------------------------------------------------------------------
// Authorization
// ---------------------------------------------------------------------------

test("authorization: 401 unauthenticated, 403 non-admin, 200 admin", { skip: !RUN }, async () => {
  const unauthenticated = await http(null, "GET", "/api/admin/operators");
  assert.equal(unauthenticated.status, 401);

  const forbidden = [
    ["PASSENGER", passengerRole!],
    ["OPERATOR_OWNER", ownerRole!],
    ["OPERATOR_MANAGER", managerRole!],
    ["COUNTER_AGENT", counterRole!],
  ] as const;

  for (const [label, user] of forbidden) {
    const response = await http(user.client, "GET", "/api/admin/operators");
    assert.equal(response.status, 403, `${label} must not access admin endpoints`);
  }

  const allowed = await http(admin!.client, "GET", "/api/admin/operators");
  assert.equal(allowed.status, 200);
});

// ---------------------------------------------------------------------------
// Listing / retrieval
// ---------------------------------------------------------------------------

let listedIds: string[] = [];

test("listing: defaults, pagination, ordering, status filtering", { skip: !RUN }, async () => {
  await clearOperators();

  listedIds = [];
  for (let i = 0; i < 5; i += 1) {
    const applicant = await createUser("PASSENGER", `list-${i}`);
    const id = await applyForOperator(applicant.client, `REG-LIST-${stamp}-${i}`);
    listedIds.push(id);
  }

  const defaults = await http(admin!.client, "GET", "/api/admin/operators");
  assert.equal(defaults.status, 200);
  assert.equal(defaults.json.data.pagination.page, 1);
  assert.equal(defaults.json.data.pagination.limit, 20);
  assert.equal(defaults.json.data.pagination.total, 5);
  assert.equal(defaults.json.data.items.length, 5);
  assert.equal(defaults.json.data.items[0].id, listedIds[4], "must be newest first");

  const page2 = await http(admin!.client, "GET", "/api/admin/operators?page=2&limit=2");
  assert.equal(page2.status, 200);
  assert.equal(page2.json.data.items.length, 2);
  assert.equal(page2.json.data.pagination.total, 5);
  assert.equal(page2.json.data.pagination.totalPages, 3);

  const page3 = await http(admin!.client, "GET", "/api/admin/operators?page=3&limit=2");
  assert.equal(page3.json.data.items.length, 1);

  const approve = await http(admin!.client, "POST", `/api/admin/operators/${listedIds[0]}/approve`);
  assert.equal(approve.status, 200);

  const reject = await http(admin!.client, "POST", `/api/admin/operators/${listedIds[1]}/reject`, {
    body: { rejectionReason: "Missing paperwork" },
  });
  assert.equal(reject.status, 200);

  const approved = await http(admin!.client, "GET", "/api/admin/operators?status=APPROVED");
  assert.equal(approved.json.data.pagination.total, 1);
  assert.equal(approved.json.data.items[0].id, listedIds[0]);

  const rejected = await http(admin!.client, "GET", "/api/admin/operators?status=REJECTED");
  assert.equal(rejected.json.data.pagination.total, 1);
  assert.equal(rejected.json.data.items[0].id, listedIds[1]);

  const pending = await http(admin!.client, "GET", "/api/admin/operators?status=PENDING");
  assert.equal(pending.json.data.pagination.total, 3);

  const invalidStatus = await http(admin!.client, "GET", "/api/admin/operators?status=NOPE");
  assert.equal(invalidStatus.status, 400);
});

test("retrieval: existing, not found, malformed id", { skip: !RUN }, async () => {
  const existing = await http(admin!.client, "GET", `/api/admin/operators/${listedIds[2]}`);
  assert.equal(existing.status, 200);
  assert.equal(existing.json.data.id, listedIds[2]);

  const missingId = new ObjectId!().toHexString();
  const missing = await http(admin!.client, "GET", `/api/admin/operators/${missingId}`);
  assert.equal(missing.status, 404);

  const malformed = await http(admin!.client, "GET", "/api/admin/operators/not-an-id");
  assert.equal(malformed.status, 400);
});

// ---------------------------------------------------------------------------
// Approval
// ---------------------------------------------------------------------------

test("approval: atomically approves application and promotes applicant", { skip: !RUN }, async () => {
  const applicant = await createUser("PASSENGER", "approve-applicant");
  const applicationId = await applyForOperator(applicant.client, `REG-APPROVE-${stamp}`);

  const response = await http(
    admin!.client,
    "POST",
    `/api/admin/operators/${applicationId}/approve`,
  );
  assert.equal(response.status, 200);
  assert.equal(response.json.data.status, "APPROVED");

  const operator = await db!.collection("operators").findOne({ _id: new ObjectId!(applicationId) });
  assert.ok(operator);
  assert.equal(operator.status, "APPROVED");
  assert.equal(operator.ownerUserId, applicant.userId);
  assert.equal(operator.reviewedBy, admin!.userId);
  assert.ok(operator.reviewedAt instanceof Date);
  assert.ok(operator.updatedAt instanceof Date);

  const user = await db!.collection("user").findOne({ email: applicant.email });
  assert.ok(user);
  // Transitional compatibility mirror remains until legacy routes are migrated.
  assert.equal(user.role, "OPERATOR_OWNER");
  assert.equal(user.operatorId, applicationId);

  const membership = await db!.collection("operator_memberships").findOne({
    userId: new ObjectId!(applicant.userId),
    operatorId: new ObjectId!(applicationId),
  });
  assert.ok(membership, "approval must create the owner membership");
  assert.equal(membership.role, "OPERATOR_OWNER");
  assert.equal(membership.status, "ACTIVE");
  assert.ok(membership.createdAt instanceof Date);
  assert.ok(membership.updatedAt instanceof Date);

  const mine = await http(applicant.client, "GET", "/api/operators/my-application");
  assert.equal(mine.status, 200);
  assert.equal(mine.json.data.id, applicationId);
  assert.equal(mine.json.data.status, "APPROVED");
});

// ---------------------------------------------------------------------------
// Rejection
// ---------------------------------------------------------------------------

test("rejection: rejects application without touching the user", { skip: !RUN }, async () => {
  const applicant = await createUser("PASSENGER", "reject-applicant");
  const applicationId = await applyForOperator(applicant.client, `REG-REJECT-${stamp}`);

  const response = await http(
    admin!.client,
    "POST",
    `/api/admin/operators/${applicationId}/reject`,
    { body: { rejectionReason: "Incomplete documents" } },
  );
  assert.equal(response.status, 200);
  assert.equal(response.json.data.status, "REJECTED");

  const operator = await db!.collection("operators").findOne({ _id: new ObjectId!(applicationId) });
  assert.ok(operator);
  assert.equal(operator.status, "REJECTED");
  assert.equal(operator.rejectionReason, "Incomplete documents");
  assert.equal(operator.reviewedBy, admin!.userId);
  assert.ok(operator.reviewedAt instanceof Date);

  const user = await db!.collection("user").findOne({ email: applicant.email });
  assert.ok(user);
  assert.equal(user.role, "PASSENGER");
  assert.ok(user.operatorId === undefined || user.operatorId === null);

  const mine = await http(applicant.client, "GET", "/api/operators/my-application");
  assert.equal(mine.status, 200);
  assert.equal(mine.json.data.status, "REJECTED");
  assert.equal(mine.json.data.rejectionReason, "Incomplete documents");
});

// ---------------------------------------------------------------------------
// Transaction rollback
// ---------------------------------------------------------------------------

test("rollback: approval aborts when the applicant cannot be promoted", { skip: !RUN }, async () => {
  const orphanUserId = new ObjectId!().toHexString();
  const operatorId = new ObjectId!();
  const createdAt = new Date();

  await db!.collection("operators").insertOne({
    _id: operatorId,
    companyName: "Orphan Operator",
    registrationNumber: `REG-ORPHAN-${stamp}`.toUpperCase(),
    contactEmail: "orphan@example.com",
    contactPhone: "01700000000",
    address: { city: "Dhaka", area: "Motijheel" },
    status: "PENDING",
    applicantUserId: orphanUserId,
    createdAt,
    updatedAt: createdAt,
  });

  const response = await http(
    admin!.client,
    "POST",
    `/api/admin/operators/${operatorId.toHexString()}/approve`,
  );
  assert.equal(response.status, 409);
  assert.equal(response.json.message, "The applicant cannot be promoted to operator owner");

  const operator = await db!.collection("operators").findOne({ _id: operatorId });
  assert.ok(operator);
  assert.equal(operator.status, "PENDING", "operator update must be rolled back");
  assert.equal(operator.reviewedBy, undefined);
  assert.equal(operator.reviewedAt, undefined);
  assert.equal(operator.ownerUserId, undefined);
  assert.equal(operator.updatedAt.getTime(), createdAt.getTime());

  const orphanUsers = await db!.collection("user").countDocuments({
    $or: [{ _id: new ObjectId!(orphanUserId) }, { _id: orphanUserId }, { id: orphanUserId }],
  });
  assert.equal(orphanUsers, 0);

  const orphanMemberships = await db!.collection("operator_memberships").countDocuments({
    userId: new ObjectId!(orphanUserId),
    operatorId,
  });
  assert.equal(orphanMemberships, 0, "membership creation must also roll back");
});

// ---------------------------------------------------------------------------
// Concurrency
// ---------------------------------------------------------------------------

test("concurrency: two approvals yield exactly one success", { skip: !RUN }, async () => {
  const applicant = await createUser("PASSENGER", "race-applicant");
  const applicationId = await applyForOperator(applicant.client, `REG-RACE-${stamp}`);
  const adminCookie = cookieHeader(admin!.client);

  const [first, second] = await Promise.all([
    http(null, "POST", `/api/admin/operators/${applicationId}/approve`, { rawCookie: adminCookie }),
    http(null, "POST", `/api/admin/operators/${applicationId}/approve`, { rawCookie: adminCookie }),
  ]);

  const statuses = [first.status, second.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);

  const operator = await db!.collection("operators").findOne({ _id: new ObjectId!(applicationId) });
  assert.ok(operator);
  assert.equal(operator.status, "APPROVED");
  assert.equal(operator.ownerUserId, applicant.userId);

  const user = await db!.collection("user").findOne({ email: applicant.email });
  assert.ok(user);
  assert.equal(user.role, "OPERATOR_OWNER");
  assert.equal(user.operatorId, applicationId);

  const memberships = await db!.collection("operator_memberships").find({
    userId: new ObjectId!(applicant.userId),
    operatorId: new ObjectId!(applicationId),
  }).toArray();
  assert.equal(memberships.length, 1, "concurrent approval must create exactly one membership");
  assert.equal(memberships[0].role, "OPERATOR_OWNER");
  assert.equal(memberships[0].status, "ACTIVE");

  const owners = await db!
    .collection("operators")
    .countDocuments({ _id: new ObjectId!(applicationId), ownerUserId: applicant.userId });
  assert.equal(owners, 1);
});

// ---------------------------------------------------------------------------
// Regression
// ---------------------------------------------------------------------------

test("regression: health, auth, apply and my-application still work", { skip: !RUN }, async () => {
  const health = await http(null, "GET", "/api/health");
  assert.equal(health.status, 200);
  assert.equal(health.json.success, true);

  const authOk = await http(null, "GET", "/api/auth/ok");
  assert.equal(authOk.status, 200);
  assert.equal(authOk.json.ok, true);

  const applicant = await createUser("PASSENGER", "regression-applicant");
  const applicationId = await applyForOperator(applicant.client, `REG-REGRESSION-${stamp}`);

  const mine = await http(applicant.client, "GET", "/api/operators/my-application");
  assert.equal(mine.status, 200);
  assert.equal(mine.json.data.id, applicationId);
  assert.equal(mine.json.data.status, "PENDING");
});
