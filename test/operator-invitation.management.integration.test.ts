/**
 * Database-backed integration tests for Phase 4C Stage 2 (owner invitation
 * management). Gated behind TRANSITFLOW_DB_TESTS=1.
 *
 * Run with:
 *   set "TRANSITFLOW_DB_TESTS=1" && node --import tsx --test test/operator-invitation.management.integration.test.ts
 *
 * Uses the real Express app, real Better Auth sessions, a dedicated test
 * database and a dynamically assigned port. Aborts if any other database is
 * selected; production DB is only read for count checks.
 */

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Db } from "mongodb";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

const TEST_DB = "transitflow_invitation_test";
const PROD_DB = "transitflow";
const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassw0rd!123";
const RUN = process.env.TRANSITFLOW_DB_TESTS === "1";
const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

type Role = "PASSENGER" | "PLATFORM_ADMIN";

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
): Promise<{ status: number; json: any; text: string; headers: Headers }> {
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
  return { status: response.status, json, text, headers: response.headers };
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

async function createUser(role: Role, label: string): Promise<TestUser> {
  const client = newClient();
  const email = `${label}-${stamp}-${counter++}@example.com`.toLowerCase();
  const signup = await http(client, "POST", "/api/auth/sign-up/email", {
    body: { name: label, email, password: PASSWORD },
  });
  assert.equal(signup.status, 200, `signup failed: ${signup.text}`);
  const userId: string = signup.json.user.id;

  if (role !== "PASSENGER") {
    await db!.collection("user").updateOne({ email }, { $set: { role } });
  }
  return { client, email, userId };
}

/** Inserts an APPROVED operator owned by `ownerUserId` and returns its hex id. */
async function createApprovedOperator(
  ownerUserId: string,
  label: string,
  status: "APPROVED" | "SUSPENDED" | "PENDING" = "APPROVED",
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

async function createInvite(
  client: Client,
  email: string,
  role: "OPERATOR_MANAGER" | "COUNTER_AGENT" = "COUNTER_AGENT",
  operatorIdOverride?: string,
) {
  const operatorId =
    operatorIdOverride ??
    (client === otherOwner?.client ? otherOperatorId : ownerOperatorId);
  return http(client, "POST", `/api/operators/${operatorId}/invitations`, { body: { email, role } });
}

function inviteEmail(label: string): string {
  return `invitee-${label}-${stamp}-${counter++}@example.com`.toLowerCase();
}

/** Moves a pending invitation into the past so it is effectively expired. */
async function expireInvitation(invitationId: string): Promise<void> {
  const past = new Date(Date.now() - 60_000);
  await db!
    .collection("operatorInvitations")
    .updateOne({ _id: new ObjectId!(invitationId) }, { $set: { expiresAt: past } });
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

  const auth = authModule.createAuth();
  const app = appModule.createApp(auth);
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const address = server.address() as AddressInfo;
  base = `http://127.0.0.1:${address.port}`;
  // BETTER_AUTH_URL must match the dynamically chosen origin for trusted headers.
  process.env.BETTER_AUTH_URL = base;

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
// 1. Authentication / authorization
// ---------------------------------------------------------------------------

test("authorization: 401 unauthenticated, 403 non-owner, owner allowed", { skip: !RUN }, async () => {
  const anon = await http(null, "GET", `/api/operators/${ownerOperatorId}/invitations`);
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
    const response = await http(user.client, "GET", `/api/operators/${ownerOperatorId}/invitations`);
    assert.equal(response.status, 403, `${label} must be forbidden`);
  }

  const allowed = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/invitations`);
  assert.equal(allowed.status, 200);
});

// ---------------------------------------------------------------------------
// 2. Creation for both roles
// ---------------------------------------------------------------------------

test("create: both allowed roles, token returned once, hash stored", { skip: !RUN }, async () => {
  for (const role of ["OPERATOR_MANAGER", "COUNTER_AGENT"] as const) {
    const email = inviteEmail(`create-${role}`);
    const response = await createInvite(owner!.client, email, role);
    assert.equal(response.status, 201, response.text);
    assert.equal(response.json.data.status, "PENDING");
    assert.equal(response.json.data.role, role);
    assert.equal(response.json.data.email, email);
    assert.equal(response.json.data.operatorId, ownerOperatorId);
    assert.equal(response.json.data.invitedBy, owner!.userId);
    assert.match(response.json.data.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(response.json.data.tokenHash, undefined);

    // Stored document holds only the hash, never the raw token.
    const doc: any = await db!
      .collection("operatorInvitations")
      .findOne({ _id: new ObjectId!(response.json.data.id) });
    assert.ok(doc);
    assert.match(doc.tokenHash, /^[a-f0-9]{64}$/);
    assert.notEqual(doc.tokenHash, response.json.data.token);
    assert.equal(JSON.stringify(doc).includes(response.json.data.token), false);
  }
});

test("create: rejects privileged roles at validation", { skip: !RUN }, async () => {
  for (const role of ["OPERATOR_OWNER", "PASSENGER", "PLATFORM_ADMIN"]) {
    const response = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/invitations`, {
      body: { email: inviteEmail("bad-role"), role },
    });
    assert.equal(response.status, 400);
  }
});

test("create: rejects self-invitation", { skip: !RUN }, async () => {
  const response = await createInvite(owner!.client, owner!.email);
  assert.equal(response.status, 400);
  assert.match(response.json.message, /own email/i);
});

test("create: allows an existing member of another operator to be invited", { skip: !RUN }, async () => {
  const existingMember = await createUser("PASSENGER", "member-of-secondary");
  await db!.collection("operator_memberships").insertOne({
    _id: new ObjectId!(),
    userId: new ObjectId!(existingMember.userId),
    operatorId: new ObjectId!(otherOperatorId),
    role: "COUNTER_AGENT",
    status: "ACTIVE",
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  const response = await createInvite(owner!.client, existingMember.email, "OPERATOR_MANAGER");
  assert.equal(response.status, 201, response.text);
  assert.equal(response.json.data.operatorId, ownerOperatorId);
  assert.equal(response.json.data.role, "OPERATOR_MANAGER");
});

test("create: rejects a user who already has an active membership in the target operator", { skip: !RUN }, async () => {
  const staff = await createUser("PASSENGER", "already-target-member");
  await db!.collection("operator_memberships").insertOne({
    _id: new ObjectId!(),
    userId: new ObjectId!(staff.userId),
    operatorId: new ObjectId!(ownerOperatorId),
    role: "OPERATOR_MANAGER",
    status: "ACTIVE",
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  const response = await createInvite(owner!.client, staff.email);
  assert.equal(response.status, 409);
  assert.match(response.json.message, /already belongs to this operator/i);
});

test("create: rejects existing user with incompatible role", { skip: !RUN }, async () => {
  const admin = await createUser("PLATFORM_ADMIN", "incompatible-admin");
  const response = await createInvite(owner!.client, admin.email);
  assert.equal(response.status, 409);
});

test("create: normalizes upper-case email", { skip: !RUN }, async () => {
  const email = inviteEmail("case");
  const response = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/invitations`, {
    body: { email: email.toUpperCase(), role: "COUNTER_AGENT" },
  });
  assert.equal(response.status, 201);
  assert.equal(response.json.data.email, email);
});

// ---------------------------------------------------------------------------
// 3-4. Operator scoping / status
// ---------------------------------------------------------------------------

test("create: suspended operator conflicts, account without membership is forbidden", { skip: !RUN }, async () => {
  const suspendedOwner = await createUser("PASSENGER", "suspended-owner");
  const suspendedOperatorId = await createApprovedOperator(
    suspendedOwner.userId,
    "Suspended",
    "SUSPENDED",
  );

  const suspended = await createInvite(
    suspendedOwner.client,
    inviteEmail("susp"),
    "COUNTER_AGENT",
    suspendedOperatorId,
  );
  assert.equal(suspended.status, 409);

  // A global owner role without an ACTIVE membership grants no company access.
  const ghostOwner = await createUser("PASSENGER", "ghost-owner");
  const ghost = await http(
    ghostOwner.client,
    "POST",
    `/api/operators/${ownerOperatorId}/invitations`,
    { body: { email: inviteEmail("ghost"), role: "COUNTER_AGENT" } },
  );
  assert.equal(ghost.status, 403);
});

test("company authorization: owner of one operator cannot manage another operator", { skip: !RUN }, async () => {
  const response = await http(
    owner!.client,
    "POST",
    `/api/operators/${otherOperatorId}/invitations`,
    { body: { email: inviteEmail("mismatch"), role: "COUNTER_AGENT" } },
  );
  assert.equal(response.status, 403);
});

// ---------------------------------------------------------------------------
// 8-10. Duplicates, revocation, expiry
// ---------------------------------------------------------------------------

test("duplicate pending invitation returns 409", { skip: !RUN }, async () => {
  const email = inviteEmail("dup");
  const first = await createInvite(owner!.client, email);
  assert.equal(first.status, 201);

  const second = await createInvite(owner!.client, email);
  assert.equal(second.status, 409);
  assert.match(second.json.message, /pending invitation already exists/i);
});

test("re-invitation works after revocation", { skip: !RUN }, async () => {
  const email = inviteEmail("revoke-reinvite");
  const first = await createInvite(owner!.client, email);
  assert.equal(first.status, 201);

  const revoked = await http(
    owner!.client,
    "POST",
    `/api/operators/${ownerOperatorId}/invitations/${first.json.data.id}/revoke`,
  );
  assert.equal(revoked.status, 200);
  assert.equal(revoked.json.data.status, "REVOKED");

  const again = await createInvite(owner!.client, email);
  assert.equal(again.status, 201);
});

test("re-invitation works after expiration", { skip: !RUN }, async () => {
  const email = inviteEmail("expire-reinvite");
  const first = await createInvite(owner!.client, email);
  assert.equal(first.status, 201);
  await expireInvitation(first.json.data.id);

  const again = await createInvite(owner!.client, email);
  assert.equal(again.status, 201, again.text);

  const old: any = await db!
    .collection("operatorInvitations")
    .findOne({ _id: new ObjectId!(first.json.data.id) });
  assert.equal(old.status, "EXPIRED", "stale pending row must be persisted as EXPIRED");
});

test("concurrent identical creation: exactly one succeeds", { skip: !RUN }, async () => {
  const email = inviteEmail("concurrent");
  const cookie = cookieHeader(owner!.client);
  const responses = await Promise.all(
    Array.from({ length: 4 }, () =>
      http(null, "POST", `/api/operators/${ownerOperatorId}/invitations`, {
        body: { email, role: "COUNTER_AGENT" },
        rawCookie: cookie,
      }),
    ),
  );
  const statuses = responses.map((r) => r.status).sort();
  assert.equal(statuses.filter((s) => s === 201).length, 1, `statuses=${statuses}`);
  assert.equal(statuses.filter((s) => s === 409).length, 3);

  const pending = await db!.collection("operatorInvitations").countDocuments({
    operatorId: new ObjectId!(ownerOperatorId),
    email,
    status: "PENDING",
  });
  assert.equal(pending, 1);
});

// ---------------------------------------------------------------------------
// 11-13. Listing / retrieval / isolation
// ---------------------------------------------------------------------------

test("listing: ordering, pagination, status filter", { skip: !RUN }, async () => {
  await db!.collection("operatorInvitations").deleteMany({ operatorId: new ObjectId!(ownerOperatorId) });

  const createdIds: string[] = [];
  for (let i = 0; i < 5; i += 1) {
    const response = await createInvite(owner!.client, inviteEmail(`list-${i}`));
    assert.equal(response.status, 201);
    createdIds.push(response.json.data.id);
  }

  const defaults = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/invitations`);
  assert.equal(defaults.status, 200);
  assert.equal(defaults.json.data.pagination.page, 1);
  assert.equal(defaults.json.data.pagination.limit, 20);
  assert.equal(defaults.json.data.pagination.total, 5);
  assert.equal(defaults.json.data.items[0].id, createdIds[4], "newest first");
  for (const item of defaults.json.data.items) {
    assert.equal(item.token, undefined);
    assert.equal(item.tokenHash, undefined);
  }

  const page2 = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/invitations?page=2&limit=2`);
  assert.equal(page2.json.data.items.length, 2);
  assert.equal(page2.json.data.pagination.totalPages, 3);

  // Revoke one, then filter by status.
  await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/invitations/${createdIds[0]}/revoke`);
  const revokedList = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/invitations?status=REVOKED`);
  assert.equal(revokedList.json.data.pagination.total, 1);
  assert.equal(revokedList.json.data.items[0].id, createdIds[0]);

  const pendingList = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/invitations?status=PENDING`);
  assert.equal(pendingList.json.data.pagination.total, 4);

  const invalid = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/invitations?status=NOPE`);
  assert.equal(invalid.status, 400);
});

test("retrieval: existing, malformed and cross-operator", { skip: !RUN }, async () => {
  const created = await createInvite(owner!.client, inviteEmail("retrieve"));
  const id = created.json.data.id;

  const ok = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/invitations/${id}`);
  assert.equal(ok.status, 200);
  assert.equal(ok.json.data.id, id);
  assert.equal(ok.json.data.tokenHash, undefined);

  const malformed = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/invitations/not-an-id`);
  assert.equal(malformed.status, 400);

  const missing = await http(
    owner!.client,
    "GET",
    `/api/operators/${ownerOperatorId}/invitations/${new ObjectId!().toHexString()}`,
  );
  assert.equal(missing.status, 404);

  // Another operator cannot see it.
  const crossOperator = await http(otherOwner!.client, "GET", `/api/operators/${otherOperatorId}/invitations/${id}`);
  assert.equal(crossOperator.status, 404);
});

test("cross-operator revocation returns 404", { skip: !RUN }, async () => {
  const created = await createInvite(owner!.client, inviteEmail("cross-revoke"));
  const response = await http(
    otherOwner!.client,
    "POST",
    `/api/operators/${otherOperatorId}/invitations/${created.json.data.id}/revoke`,
  );
  assert.equal(response.status, 404);
});

// ---------------------------------------------------------------------------
// 14. Revocation semantics
// ---------------------------------------------------------------------------

test("revocation: repeated revoke returns 409", { skip: !RUN }, async () => {
  const created = await createInvite(owner!.client, inviteEmail("double-revoke"));
  const id = created.json.data.id;

  const first = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/invitations/${id}/revoke`);
  assert.equal(first.status, 200);
  assert.ok(first.json.data.revokedAt);
  assert.equal(first.json.data.revokedBy, owner!.userId);

  const second = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/invitations/${id}/revoke`);
  assert.equal(second.status, 409);
});

test("revocation: expired invitation returns 410", { skip: !RUN }, async () => {
  const created = await createInvite(owner!.client, inviteEmail("revoke-expired"));
  await expireInvitation(created.json.data.id);

  const response = await http(
    owner!.client,
    "POST",
    `/api/operators/${ownerOperatorId}/invitations/${created.json.data.id}/revoke`,
  );
  assert.equal(response.status, 410);
});

// ---------------------------------------------------------------------------
// 15-16. Public token metadata
// ---------------------------------------------------------------------------

test("public token: pending, revoked, expired, accepted, unknown", { skip: !RUN }, async () => {
  const pending = await createInvite(owner!.client, inviteEmail("public-pending"));
  const pendingMeta = await http(null, "GET", `/api/invitations/${pending.json.data.token}`);
  assert.equal(pendingMeta.status, 200);
  assert.equal(pendingMeta.json.data.status, "PENDING");
  assert.equal(pendingMeta.json.data.email, pending.json.data.email);
  assert.equal(pendingMeta.json.data.role, "COUNTER_AGENT");
  assert.equal(pendingMeta.json.data.companyName, "Primary Coach");
  assert.equal(pendingMeta.json.data.token, undefined);
  assert.equal(pendingMeta.json.data.tokenHash, undefined);
  assert.equal(pendingMeta.headers.get("cache-control"), "no-store");

  const revoked = await createInvite(owner!.client, inviteEmail("public-revoked"));
  await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/invitations/${revoked.json.data.id}/revoke`);
  const revokedMeta = await http(null, "GET", `/api/invitations/${revoked.json.data.token}`);
  assert.equal(revokedMeta.json.data.status, "REVOKED");

  const expired = await createInvite(owner!.client, inviteEmail("public-expired"));
  await expireInvitation(expired.json.data.id);
  const expiredMeta = await http(null, "GET", `/api/invitations/${expired.json.data.token}`);
  assert.equal(expiredMeta.json.data.status, "EXPIRED");

  // Simulate an accepted invitation (acceptance itself is Stage 3).
  const accepted = await createInvite(owner!.client, inviteEmail("public-accepted"));
  await db!
    .collection("operatorInvitations")
    .updateOne(
      { _id: new ObjectId!(accepted.json.data.id) },
      { $set: { status: "ACCEPTED", acceptedAt: new Date() } },
    );
  const acceptedMeta = await http(null, "GET", `/api/invitations/${accepted.json.data.token}`);
  assert.equal(acceptedMeta.json.data.status, "ACCEPTED");

  const unknown = await http(null, "GET", `/api/invitations/${"A".repeat(43)}`);
  assert.equal(unknown.status, 404);

  const malformed = await http(null, "GET", "/api/invitations/short-token");
  assert.equal(malformed.status, 400);
});

// ---------------------------------------------------------------------------
// 17-18. Token storage discipline
// ---------------------------------------------------------------------------

test("tokens are stored hashed only; raw token appears only at creation", { skip: !RUN }, async () => {
  const email = inviteEmail("storage");
  const created = await createInvite(owner!.client, email);
  const rawToken: string = created.json.data.token;
  assert.ok(rawToken);

  const all = await db!.collection("operatorInvitations").find({}).toArray();
  assert.equal(all.some((doc: any) => JSON.stringify(doc).includes(rawToken)), false);

  const list = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/invitations?limit=100`);
  const listed = list.json.data.items.find((i: any) => i.id === created.json.data.id);
  assert.ok(listed);
  assert.equal(listed.token, undefined);
  assert.equal(listed.tokenHash, undefined);
});

// ---------------------------------------------------------------------------
// 19. Regression
// ---------------------------------------------------------------------------

test("regression: health, auth, 4A and 4B endpoints", { skip: !RUN }, async () => {
  const health = await http(null, "GET", "/api/health");
  assert.equal(health.status, 200);
  assert.equal(health.json.success, true);

  const authOk = await http(null, "GET", "/api/auth/ok");
  assert.equal(authOk.status, 200);

  const passenger = await createUser("PASSENGER", "regression-passenger");
  const apply = await http(passenger.client, "POST", "/api/operators/apply", {
    body: {
      companyName: "Regression Co",
      registrationNumber: `REG-REGRESSION-${stamp}`.toUpperCase(),
      contactEmail: "regression@example.com",
      contactPhone: "01700000000",
      address: { city: "Dhaka", area: "Motijheel" },
    },
  });
  assert.equal(apply.status, 201);

  const mine = await http(passenger.client, "GET", "/api/operators/my-application");
  assert.equal(mine.status, 200);
  assert.equal(mine.json.data.id, apply.json.data.id);

  // Phase 4B admin listing still works for an admin.
  const admin = await createUser("PLATFORM_ADMIN", "regression-admin");
  const adminList = await http(admin.client, "GET", "/api/admin/operators");
  assert.equal(adminList.status, 200);
});

// ---------------------------------------------------------------------------
// 20. Index safety / idempotency
// ---------------------------------------------------------------------------

test("indexes: invitation indexes exist, are idempotent and correct", { skip: !RUN }, async () => {
  const { initializeIndexes } = await import("../src/config/indexes.js");

  await initializeIndexes();
  await initializeIndexes();

  const indexes = await db!.collection("operatorInvitations").indexes();
  const byName = new Map(indexes.map((index) => [index.name, index]));

  const tokenIndex: any = byName.get("uniq_invitation_token_hash");
  assert.ok(tokenIndex, "token hash index must exist");
  assert.equal(tokenIndex.unique, true);

  const pendingIndex: any = byName.get("uniq_pending_invitation_operator_email");
  assert.ok(pendingIndex, "pending invitation index must exist");
  assert.equal(pendingIndex.unique, true);
  assert.deepEqual(pendingIndex.partialFilterExpression, { status: "PENDING" });

  for (const name of [
    "invitation_operator_createdAt",
    "invitation_email_status_createdAt",
    "invitation_status_expiresAt",
  ]) {
    assert.ok(byName.has(name), `${name} must exist`);
  }

  // No TTL index was created.
  const expiresIndex: any = byName.get("invitation_status_expiresAt");
  assert.equal(expiresIndex.expireAfterSeconds, undefined);

  // Exactly one copy of each unique index after repeated initialization.
  assert.equal(indexes.filter((i) => i.name === "uniq_invitation_token_hash").length, 1);


});
