/**
 * Database-backed integration tests for Phase 4C Stage 3 (invitation
 * acceptance). Gated behind TRANSITFLOW_DB_TESTS=1.
 *
 * Run with:
 *   set "TRANSITFLOW_DB_TESTS=1" && node --import tsx --test test/operator-invitation.acceptance.integration.test.ts
 *
 * Uses the real Express app, real Better Auth sessions, real transactions, a
 * dedicated test database and a dynamically assigned port.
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

function userFilter(userId: string) {
  if (!ObjectId || !/^[a-fA-F0-9]{24}$/.test(userId)) return { id: userId };
  const oid = new ObjectId(userId);
  return { $or: [{ _id: oid }, { _id: oid.toHexString() }, { id: oid.toHexString() }] };
}

async function verifyEmail(email: string): Promise<void> {
  await db!.collection("user").updateOne({ email }, { $set: { emailVerified: true } });
}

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
    ownerUserId,
    createdAt: now,
    updatedAt: now,
  });
  await db!.collection("user").updateOne(userFilter(ownerUserId), {
    $set: { operatorId: id.toHexString() },
  });
  return id.toHexString();
}

async function createInvite(
  client: Client,
  email: string,
  role: "OPERATOR_MANAGER" | "COUNTER_AGENT" = "COUNTER_AGENT",
) {
  const response = await http(client, "POST", "/api/operator/invitations", {
    body: { email, role },
  });
  assert.equal(response.status, 201, `invite creation failed: ${response.text}`);
  return response.json.data as { id: string; token: string; email: string; role: string };
}

function inviteEmail(label: string): string {
  return `invitee-${label}-${stamp}-${counter++}@example.com`.toLowerCase();
}

async function acceptance(user: TestUser | null, token: string) {
  return http(user?.client ?? null, "POST", "/api/invitations/accept", { body: { token } });
}

/**
 * Seeds a PENDING invitation directly in the database.
 *
 * Needed for acceptance-only scenarios where Stage 2's creation guards would
 * correctly refuse to issue the invitation (e.g. the invitee is already
 * assigned to an operator). The invitation row is the system state under test.
 */
async function seedInvitation(
  email: string,
  role: "OPERATOR_MANAGER" | "COUNTER_AGENT" = "COUNTER_AGENT",
): Promise<{ id: string; token: string }> {
  const { generateInvitationToken, hashInvitationToken } = await import(
    "../src/utils/token.js"
  );
  const token = generateInvitationToken();
  const now = new Date();
  const _id = new ObjectId!();
  await db!.collection("operatorInvitations").insertOne({
    _id,
    operatorId: new ObjectId!(ownerOperatorId),
    email: email.trim().toLowerCase(),
    role,
    tokenHash: hashInvitationToken(token),
    status: "PENDING",
    invitedBy: owner!.userId,
    expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
    createdAt: now,
    updatedAt: now,
  });
  return { id: _id.toHexString(), token };
}

async function inviteDoc(invitationId: string): Promise<any> {
  return db!.collection("operatorInvitations").findOne({ _id: new ObjectId!(invitationId) });
}

async function userDoc(byEmail: string): Promise<any> {
  return db!.collection("user").findOne({ email: byEmail });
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

/**
 * Creates a verified PASSENGER with an invitation to the primary operator.
 * Returns the passenger and the raw token.
 */
async function passengerWithInvitation(
  label: string,
  role: "OPERATOR_MANAGER" | "COUNTER_AGENT" = "COUNTER_AGENT",
) {
  const passenger = await createUser("PASSENGER", label, { verified: true });
  const invitation = await createInvite(owner!.client, passenger.email, role);
  return { passenger, invitation };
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
    const app = appModule.createApp(authModule.createAuth());
    const s = app.listen(0, () => resolve(s));
  });
  const address = server.address() as AddressInfo;
  base = `http://127.0.0.1:${address.port}`;

  baselineProd = await prodCounts();

  owner = await createUser("OPERATOR_OWNER", "owner");
  ownerOperatorId = await createApprovedOperator(owner.userId, "Primary");

  otherOwner = await createUser("OPERATOR_OWNER", "other-owner");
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
// Transaction capability
// ---------------------------------------------------------------------------

test("transactions supported (replica set or mongos)", { skip: !RUN }, async () => {
  const hello = await db!.admin().command({ hello: 1 });
  assert.ok(
    typeof hello.setName === "string" || hello.msg === "isdbgrid",
    `Transactions unavailable: ${JSON.stringify({ setName: hello.setName ?? null, msg: hello.msg ?? null })}`,
  );
});

// ---------------------------------------------------------------------------
// 1-6. Successful acceptance
// ---------------------------------------------------------------------------

test("accept: manager invitation promotes user atomically", { skip: !RUN }, async () => {
  const { passenger, invitation } = await passengerWithInvitation("accept-manager", "OPERATOR_MANAGER");

  const response = await acceptance(passenger, invitation.token);
  assert.equal(response.status, 200, response.text);
  assert.equal(response.json.data.role, "OPERATOR_MANAGER");
  assert.equal(response.json.data.operatorId, ownerOperatorId);
  assert.equal(response.headers.get("cache-control"), "no-store");

  const user = await userDoc(passenger.email);
  assert.equal(user.role, "OPERATOR_MANAGER");
  assert.equal(user.operatorId, ownerOperatorId);

  const membership = await db!.collection("operator_memberships").findOne({
    userId: new ObjectId!(passenger.userId),
    operatorId: new ObjectId!(ownerOperatorId),
  });
  assert.ok(membership);
  assert.equal(membership.role, "OPERATOR_MANAGER");
  assert.equal(membership.status, "ACTIVE");

  const doc = await inviteDoc(invitation.id);
  assert.equal(doc.status, "ACCEPTED");
  assert.ok(doc.acceptedAt instanceof Date);
  assert.equal(doc.acceptedBy, passenger.userId);

  // Existing session reflects the new role on the next request.
  const session = await http(passenger.client, "GET", "/api/auth/get-session");
  assert.equal(session.json?.user?.role, "OPERATOR_MANAGER");
  assert.equal(session.json?.user?.operatorId, ownerOperatorId);
});

test("accept: counter-agent invitation", { skip: !RUN }, async () => {
  const { passenger, invitation } = await passengerWithInvitation("accept-counter", "COUNTER_AGENT");

  const response = await acceptance(passenger, invitation.token);
  assert.equal(response.status, 200, response.text);
  assert.equal(response.json.data.role, "COUNTER_AGENT");

  const user = await userDoc(passenger.email);
  assert.equal(user.role, "COUNTER_AGENT");
  assert.equal(user.operatorId, ownerOperatorId);
});

// ---------------------------------------------------------------------------
// 7-8. Registration flow
// ---------------------------------------------------------------------------

test("registration flow: signup then verify then accept", { skip: !RUN }, async () => {
  const email = inviteEmail("signup-flow");
  const invitation = await createInvite(owner!.client, email, "OPERATOR_MANAGER");

  // Unverified signup cannot accept.
  const client = newClient();
  const signup = await http(client, "POST", "/api/auth/sign-up/email", {
    body: { name: "New Hire", email, password: PASSWORD },
  });
  assert.equal(signup.status, 200);

  const unverified = await acceptance({ client, email, userId: signup.json.user.id }, invitation.token);
  assert.equal(unverified.status, 403);

  // Acceptance never created a user; the account already existed from signup.
  const countBefore = await db!.collection("user").countDocuments({ email });
  assert.equal(countBefore, 1);

  await verifyEmail(email);
  const accepted = await acceptance({ client, email, userId: signup.json.user.id }, invitation.token);
  assert.equal(accepted.status, 200, accepted.text);

  const user = await userDoc(email);
  assert.equal(user.role, "OPERATOR_MANAGER");
  assert.equal(user.operatorId, ownerOperatorId);
});

// ---------------------------------------------------------------------------
// 9-18. Security failures
// ---------------------------------------------------------------------------

test("security: unauthenticated -> 401; invalid token -> 404", { skip: !RUN }, async () => {
  const { invitation } = await passengerWithInvitation("sec-anon");

  const anon = await acceptance(null, invitation.token);
  assert.equal(anon.status, 401);

  const { passenger } = await passengerWithInvitation("sec-badtoken");
  const invalid = await acceptance(passenger, "A".repeat(43));
  assert.equal(invalid.status, 404);
});

test("security: email mismatch -> 403", { skip: !RUN }, async () => {
  const invitation = await createInvite(owner!.client, inviteEmail("mismatch-target"));
  const other = await createUser("PASSENGER", "mismatch-user", { verified: true });

  const response = await acceptance(other, invitation.token);
  assert.equal(response.status, 403);

  const doc = await inviteDoc(invitation.id);
  assert.equal(doc.status, "PENDING", "failed acceptance must not change the invitation");
  const user = await userDoc(other.email);
  assert.equal(user.role, "PASSENGER");
  assert.equal(user.operatorId ?? null, null);
});

test("security: email not verified -> 403 and no writes", { skip: !RUN }, async () => {
  const passenger = await createUser("PASSENGER", "unverified-user");
  const invitation = await createInvite(owner!.client, passenger.email);

  const response = await acceptance(passenger, invitation.token);
  assert.equal(response.status, 403);

  assert.equal((await inviteDoc(invitation.id)).status, "PENDING");
  const user = await userDoc(passenger.email);
  assert.equal(user.role, "PASSENGER");
  assert.equal(user.operatorId ?? null, null);
});

test("multi-company: existing staff member joins another operator without losing the first", { skip: !RUN }, async () => {
  const staff = await createUser("OPERATOR_MANAGER", "already-assigned", { verified: true });
  await db!.collection("user").updateOne(
    { email: staff.email },
    { $set: { operatorId: otherOperatorId } },
  );
  const otherMembership = {
    _id: new ObjectId!(),
    userId: new ObjectId!(staff.userId),
    operatorId: new ObjectId!(otherOperatorId),
    role: "OPERATOR_MANAGER",
    status: "ACTIVE",
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  await db!.collection("operator_memberships").insertOne(otherMembership);

  const invitation = await seedInvitation(staff.email, "COUNTER_AGENT");
  const response = await acceptance(staff, invitation.token);
  assert.equal(response.status, 200, response.text);
  assert.equal(response.json.data.operatorId, ownerOperatorId);
  assert.equal(response.json.data.role, "COUNTER_AGENT");

  const user = await userDoc(staff.email);
  assert.equal(user.role, "OPERATOR_MANAGER", "legacy global role must remain compatible");
  assert.equal(user.operatorId, otherOperatorId, "original company assignment must be preserved");

  const memberships = await db!.collection("operator_memberships").find({
    userId: new ObjectId!(staff.userId),
  }).toArray();
  assert.equal(memberships.length, 2);
  assert.deepEqual(
    memberships.map((membership) => [membership.operatorId.toHexString(), membership.role, membership.status]).sort(),
    [
      [otherOperatorId, "OPERATOR_MANAGER", "ACTIVE"],
      [ownerOperatorId, "COUNTER_AGENT", "ACTIVE"],
    ].sort(),
  );
  assert.equal((await inviteDoc(invitation.id)).status, "ACCEPTED");
});

test("membership: active target membership is rejected and removed membership is reactivated", { skip: !RUN }, async () => {
  const alreadyMember = await createUser("OPERATOR_MANAGER", "active-target-member", { verified: true });
  await db!.collection("user").updateOne(
    { email: alreadyMember.email },
    { $set: { operatorId: ownerOperatorId } },
  );
  await db!.collection("operator_memberships").insertOne({
    _id: new ObjectId!(),
    userId: new ObjectId!(alreadyMember.userId),
    operatorId: new ObjectId!(ownerOperatorId),
    role: "OPERATOR_MANAGER",
    status: "ACTIVE",
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  const duplicateInvitation = await seedInvitation(alreadyMember.email);
  const duplicateResponse = await acceptance(alreadyMember, duplicateInvitation.token);
  assert.equal(duplicateResponse.status, 409);
  assert.equal((await inviteDoc(duplicateInvitation.id)).status, "PENDING");

  const removedMember = await createUser("OPERATOR_MANAGER", "removed-target-member", { verified: true });
  await db!.collection("user").updateOne(
    { email: removedMember.email },
    { $set: { operatorId: ownerOperatorId } },
  );
  const createdAt = new Date(Date.now() - 86_400_000);
  const removedMembershipId = new ObjectId!();
  await db!.collection("operator_memberships").insertOne({
    _id: removedMembershipId,
    userId: new ObjectId!(removedMember.userId),
    operatorId: new ObjectId!(ownerOperatorId),
    role: "OPERATOR_MANAGER",
    status: "REMOVED",
    createdAt,
    updatedAt: createdAt,
    removedAt: createdAt,
  });

  const rejoinInvitation = await seedInvitation(removedMember.email, "COUNTER_AGENT");
  const rejoinResponse = await acceptance(removedMember, rejoinInvitation.token);
  assert.equal(rejoinResponse.status, 200, rejoinResponse.text);

  const reactivated = await db!.collection("operator_memberships").findOne({
    _id: removedMembershipId,
  });
  assert.ok(reactivated);
  assert.equal(reactivated.role, "COUNTER_AGENT");
  assert.equal(reactivated.status, "ACTIVE");
  assert.equal(reactivated.createdAt.getTime(), createdAt.getTime());
  assert.equal(reactivated.removedAt, undefined);
  assert.ok(reactivated.updatedAt.getTime() > createdAt.getTime());
});

test("security: platform administrator cannot join as operator staff", { skip: !RUN }, async () => {
  const admin = await createUser("PLATFORM_ADMIN", "role-conflict", { verified: true });
  const invitation = await seedInvitation(admin.email);

  const response = await acceptance(admin, invitation.token);
  assert.equal(response.status, 409);
  assert.equal((await inviteDoc(invitation.id)).status, "PENDING");

  const user = await userDoc(admin.email);
  assert.equal(user.role, "PLATFORM_ADMIN");
  assert.equal(user.operatorId ?? null, null);
});

test("security: operator not approved -> 409", { skip: !RUN }, async () => {
  const suspendedOwner = await createUser("OPERATOR_OWNER", "suspended-owner");
  const suspendedOperatorId = await createApprovedOperator(
    suspendedOwner.userId,
    "Suspended",
    "SUSPENDED",
  );
  // Create the invitation while the operator is approved, then suspend it.
  await db!
    .collection("operators")
    .updateOne({ _id: new ObjectId!(suspendedOperatorId) }, { $set: { status: "APPROVED" } });
  const passenger = await createUser("PASSENGER", "suspended-invitee", { verified: true });
  const invitation = await createInvite(suspendedOwner.client, passenger.email);
  await db!
    .collection("operators")
    .updateOne({ _id: new ObjectId!(suspendedOperatorId) }, { $set: { status: "SUSPENDED" } });

  const response = await acceptance(passenger, invitation.token);
  assert.equal(response.status, 409);
  assert.equal((await inviteDoc(invitation.id)).status, "PENDING");
});

test("security: revoked -> 409, already accepted -> 409", { skip: !RUN }, async () => {
  const { passenger, invitation } = await passengerWithInvitation("revoked-accept");
  await http(owner!.client, "POST", `/api/operator/invitations/${invitation.id}/revoke`);
  const revoked = await acceptance(passenger, invitation.token);
  assert.equal(revoked.status, 409);

  const second = await passengerWithInvitation("reuse-accept");
  const first = await acceptance(second.passenger, second.invitation.token);
  assert.equal(first.status, 200);
  const again = await acceptance(second.passenger, second.invitation.token);
  assert.equal(again.status, 409);
});

test("security: expired -> 410 and stored as EXPIRED", { skip: !RUN }, async () => {
  const { passenger, invitation } = await passengerWithInvitation("expired-accept");
  await db!
    .collection("operatorInvitations")
    .updateOne(
      { _id: new ObjectId!(invitation.id) },
      { $set: { expiresAt: new Date(Date.now() - 60_000) } },
    );

  const response = await acceptance(passenger, invitation.token);
  assert.equal(response.status, 410);

  const doc = await inviteDoc(invitation.id);
  assert.equal(doc.status, "EXPIRED");

  const user = await userDoc(passenger.email);
  assert.equal(user.role, "PASSENGER");
  assert.equal(user.operatorId ?? null, null);
});

// ---------------------------------------------------------------------------
// 19. Atomicity / rollback
// ---------------------------------------------------------------------------

test("atomicity: role change before acceptance rolls back, invitation stays PENDING", { skip: !RUN }, async () => {
  const { passenger, invitation } = await passengerWithInvitation("race-role");
  // Change the user's role after the invitation exists but before acceptance.
  await db!
    .collection("user")
    .updateOne({ email: passenger.email }, { $set: { role: "OPERATOR_MANAGER" } });

  const response = await acceptance(passenger, invitation.token);
  assert.equal(response.status, 409);

  const doc = await inviteDoc(invitation.id);
  assert.equal(doc.status, "PENDING", "invitation must not be accepted");
  assert.equal(doc.acceptedAt, undefined);

  const user = await userDoc(passenger.email);
  assert.equal(user.operatorId ?? null, null, "user must not be assigned");
});

test("atomicity: unverified role change mid-flight leaves no partial writes", { skip: !RUN }, async () => {
  const { passenger, invitation } = await passengerWithInvitation("race-verify");
  await db!
    .collection("user")
    .updateOne({ email: passenger.email }, { $set: { emailVerified: false } });

  const response = await acceptance(passenger, invitation.token);
  assert.equal(response.status, 403);
  assert.equal((await inviteDoc(invitation.id)).status, "PENDING");
  assert.equal((await userDoc(passenger.email)).operatorId ?? null, null);
});

// ---------------------------------------------------------------------------
// 20-22. Concurrency
// ---------------------------------------------------------------------------

test("concurrency: same token accepted twice -> exactly one success", { skip: !RUN }, async () => {
  const { passenger, invitation } = await passengerWithInvitation("concurrent-same");
  const cookie = cookieHeader(passenger.client);

  const responses = await Promise.all([
    http(null, "POST", "/api/invitations/accept", { body: { token: invitation.token }, rawCookie: cookie }),
    http(null, "POST", "/api/invitations/accept", { body: { token: invitation.token }, rawCookie: cookie }),
  ]);
  const statuses = responses.map((r) => r.status).sort();
  assert.deepEqual(statuses, [200, 409]);

  const doc = await inviteDoc(invitation.id);
  assert.equal(doc.status, "ACCEPTED");
  const user = await userDoc(passenger.email);
  assert.equal(user.operatorId, ownerOperatorId);
});

test("concurrency: invitations from two operators create two memberships", { skip: !RUN }, async () => {
  const passenger = await createUser("PASSENGER", "concurrent-two", { verified: true });
  const first = await createInvite(owner!.client, passenger.email, "OPERATOR_MANAGER");
  const second = await createInvite(otherOwner!.client, passenger.email, "COUNTER_AGENT");
  const cookie = cookieHeader(passenger.client);

  const responses = await Promise.all([
    http(null, "POST", "/api/invitations/accept", { body: { token: first.token }, rawCookie: cookie }),
    http(null, "POST", "/api/invitations/accept", { body: { token: second.token }, rawCookie: cookie }),
  ]);
  const statuses = responses.map((r) => r.status);
  assert.deepEqual(statuses.sort(), [200, 200], `statuses=${statuses}`);

  const user = await userDoc(passenger.email);
  assert.ok(["OPERATOR_MANAGER", "COUNTER_AGENT"].includes(user.role));
  assert.ok([ownerOperatorId, otherOperatorId].includes(user.operatorId));

  const memberships = await db!.collection("operator_memberships").find({
    userId: new ObjectId!(passenger.userId),
  }).toArray();
  assert.equal(memberships.length, 2);
  assert.deepEqual(
    memberships.map((membership) => [membership.operatorId.toHexString(), membership.role, membership.status]).sort(),
    [
      [ownerOperatorId, "OPERATOR_MANAGER", "ACTIVE"],
      [otherOperatorId, "COUNTER_AGENT", "ACTIVE"],
    ].sort(),
  );

  assert.equal((await inviteDoc(first.id)).status, "ACCEPTED");
  assert.equal((await inviteDoc(second.id)).status, "ACCEPTED");
});

test("concurrency: acceptance vs revocation -> one transition wins", { skip: !RUN }, async () => {
  const { passenger, invitation } = await passengerWithInvitation("race-revoke");
  const cookie = cookieHeader(passenger.client);

  const [acceptResult, revokeResult] = await Promise.all([
    http(null, "POST", "/api/invitations/accept", { body: { token: invitation.token }, rawCookie: cookie }),
    http(owner!.client, "POST", `/api/operator/invitations/${invitation.id}/revoke`),
  ]);

  const acceptWon = acceptResult.status === 200;
  const revokeWon = revokeResult.status === 200;
  assert.equal([acceptWon, revokeWon].filter(Boolean).length, 1, `accept=${acceptResult.status}, revoke=${revokeResult.status}`);

  const doc = await inviteDoc(invitation.id);
  const user = await userDoc(passenger.email);

  if (acceptWon) {
    assert.equal(doc.status, "ACCEPTED");
    assert.equal(user.operatorId, ownerOperatorId);
  } else {
    assert.equal(doc.status, "REVOKED");
    assert.equal(user.operatorId ?? null, null, "user must not be promoted when revocation wins");
    assert.equal(user.role, "PASSENGER");
  }
});

// ---------------------------------------------------------------------------
// 23-24. Cross-operator cleanup
// ---------------------------------------------------------------------------

test("multi-company: accepting one operator invitation preserves another company's invitation", { skip: !RUN }, async () => {
  const passenger = await createUser("PASSENGER", "cross-company-pending", { verified: true });
  const primary = await createInvite(owner!.client, passenger.email, "OPERATOR_MANAGER");
  const secondary = await createInvite(otherOwner!.client, passenger.email, "COUNTER_AGENT");
  const expired = await createInvite(otherOwner!.client, inviteEmail("cross-expired"));

  await db!
    .collection("operatorInvitations")
    .updateOne(
      { _id: new ObjectId!(expired.id) },
      { $set: { expiresAt: new Date(Date.now() - 60_000) } },
    );

  const firstResponse = await acceptance(passenger, primary.token);
  assert.equal(firstResponse.status, 200, firstResponse.text);

  const secondaryAfterFirst = await inviteDoc(secondary.id);
  assert.equal(secondaryAfterFirst.status, "PENDING");
  assert.equal(secondaryAfterFirst.revokedAt, undefined);

  // The second operator's invitation remains independently usable.
  const secondResponse = await acceptance(passenger, secondary.token);
  assert.equal(secondResponse.status, 200, secondResponse.text);
  assert.equal((await inviteDoc(secondary.id)).status, "ACCEPTED");

  const memberships = await db!.collection("operator_memberships").find({
    userId: new ObjectId!(passenger.userId),
  }).toArray();
  assert.equal(memberships.length, 2);
  assert.deepEqual(
    memberships.map((membership) => membership.operatorId.toHexString()).sort(),
    [ownerOperatorId, otherOperatorId].sort(),
  );

  // Expired pending invitations are not revoked as a side effect either.
  const expiredDoc = await inviteDoc(expired.id);
  assert.notEqual(expiredDoc.status, "REVOKED");
});

// ---------------------------------------------------------------------------
// 25-27. Regression
// ---------------------------------------------------------------------------

test("regression: 4A apply/my-application, 4B admin, Stage 2 management", { skip: !RUN }, async () => {
  const health = await http(null, "GET", "/api/health");
  assert.equal(health.status, 200);
  const authOk = await http(null, "GET", "/api/auth/ok");
  assert.equal(authOk.status, 200);

  const applicant = await createUser("PASSENGER", "regression-applicant");
  const apply = await http(applicant.client, "POST", "/api/operators/apply", {
    body: {
      companyName: "Regression Co",
      registrationNumber: `REG-ACCEPT-REGRESSION-${stamp}`.toUpperCase(),
      contactEmail: "regression@example.com",
      contactPhone: "01700000000",
      address: { city: "Dhaka", area: "Motijheel" },
    },
  });
  assert.equal(apply.status, 201);
  const mine = await http(applicant.client, "GET", "/api/operators/my-application");
  assert.equal(mine.status, 200);
  assert.equal(mine.json.data.id, apply.json.data.id);

  const admin = await createUser("PLATFORM_ADMIN", "regression-admin");
  const adminList = await http(admin.client, "GET", "/api/admin/operators");
  assert.equal(adminList.status, 200);

  const inviteeEmail = inviteEmail("regression-stage2");
  const created = await createInvite(owner!.client, inviteeEmail, "OPERATOR_MANAGER");
  const list = await http(owner!.client, "GET", "/api/operator/invitations?status=PENDING&limit=100");
  assert.equal(list.status, 200);
  assert.ok(list.json.data.items.some((i: any) => i.id === created.id));

  const retrieved = await http(owner!.client, "GET", `/api/operator/invitations/${created.id}`);
  assert.equal(retrieved.status, 200);

  const revoke = await http(owner!.client, "POST", `/api/operator/invitations/${created.id}/revoke`);
  assert.equal(revoke.status, 200);

  const meta = await http(null, "GET", `/api/invitations/${created.token}`);
  assert.equal(meta.status, 200);
  assert.equal(meta.json.data.status, "REVOKED");
});

// ---------------------------------------------------------------------------
// Part A hardening: unassigned operatorId + expiry race safety
// ---------------------------------------------------------------------------

test("hardening: empty-string operatorId is not unassigned", { skip: !RUN }, async () => {
  const passenger = await createUser("PASSENGER", "empty-operatorid", { verified: true });
  await db!.collection("user").updateOne({ email: passenger.email }, { $set: { operatorId: "" } });
  const invitation = await seedInvitation(passenger.email);

  const response = await acceptance(passenger, invitation.token);
  assert.equal(response.status, 409);

  const doc = await inviteDoc(invitation.id);
  assert.equal(doc.status, "PENDING");
  const user = await userDoc(passenger.email);
  assert.equal(user.operatorId, "", "empty operatorId must be left untouched");
  assert.equal(user.role, "PASSENGER");
});

test("hardening: absent and null operatorId are unassigned", { skip: !RUN }, async () => {
  // Absent: betterAuthUserFilter's `$or` plus `$exists:false` branch.
  const absent = await createUser("PASSENGER", "absent-operatorid", { verified: true });
  const absentInvite = await seedInvitation(absent.email);
  const absentResponse = await acceptance(absent, absentInvite.token);
  assert.equal(absentResponse.status, 200, absentResponse.text);
  const absentUser = await userDoc(absent.email);
  assert.equal(absentUser.role, "COUNTER_AGENT");
  assert.equal(absentUser.operatorId, ownerOperatorId);

  // Explicit null.
  const nulled = await createUser("PASSENGER", "null-operatorid", { verified: true });
  await db!.collection("user").updateOne({ email: nulled.email }, { $set: { operatorId: null } });
  const nullInvite = await seedInvitation(nulled.email);
  const nullResponse = await acceptance(nulled, nullInvite.token);
  assert.equal(nullResponse.status, 200, nullResponse.text);
  const nullUser = await userDoc(nulled.email);
  assert.equal(nullUser.role, "COUNTER_AGENT");
  assert.equal(nullUser.operatorId, ownerOperatorId);
});

test("hardening: expiry write cannot overwrite REVOKED or ACCEPTED", { skip: !RUN }, async () => {
  const revoked = await seedInvitation(inviteEmail("expiry-revoked"));
  const accepted = await seedInvitation(inviteEmail("expiry-accepted"));

  for (const [id, status] of [
    [revoked.id, "REVOKED"],
    [accepted.id, "ACCEPTED"],
  ] as const) {
    await db!
      .collection("operatorInvitations")
      .updateOne(
        { _id: new ObjectId!(id) },
        { $set: { status, revokedAt: new Date(), expiresAt: new Date(Date.now() - 60_000) } },
      );
    const doc = await inviteDoc(id);

    // Mirrors the conditional expiry write inside acceptOperatorInvitation.
    const result = await db!.collection("operatorInvitations").updateOne(
      {
        _id: new ObjectId!(id),
        tokenHash: doc.tokenHash,
        status: "PENDING",
        expiresAt: { $lte: new Date() },
      },
      { $set: { status: "EXPIRED", updatedAt: new Date() } },
    );

    assert.equal(result.matchedCount, 0, `${status} must not be overwritten`);
    const after = await inviteDoc(id);
    assert.equal(after.status, status, `${status} must survive the expiry write`);
  }
});

test("hardening: concurrent acceptance of an expired invitation", { skip: !RUN }, async () => {
  const { passenger, invitation } = await passengerWithInvitation("expiry-concurrent");
  await db!
    .collection("operatorInvitations")
    .updateOne(
      { _id: new ObjectId!(invitation.id) },
      { $set: { expiresAt: new Date(Date.now() - 60_000) } },
    );
  const cookie = cookieHeader(passenger.client);

  const responses = await Promise.all([
    http(null, "POST", "/api/invitations/accept", {
      body: { token: invitation.token },
      rawCookie: cookie,
    }),
    http(null, "POST", "/api/invitations/accept", {
      body: { token: invitation.token },
      rawCookie: cookie,
    }),
  ]);

  // Every attempt is rejected as expired; exactly one wins the expiry write.
  assert.deepEqual(responses.map((r) => r.status).sort(), [410, 410]);

  const doc = await inviteDoc(invitation.id);
  assert.equal(doc.status, "EXPIRED");
  const user = await userDoc(passenger.email);
  assert.equal(user.role, "PASSENGER");
  assert.equal(user.operatorId ?? null, null);
});
