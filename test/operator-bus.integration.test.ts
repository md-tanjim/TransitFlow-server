/**
 * Database-backed integration tests for Stage 5.2 operator bus management.
 * Gated behind TRANSITFLOW_DB_TESTS=1 and isolated in a dedicated database.
 */

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Db } from "mongodb";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

const TEST_DB = "transitflow_bus_test";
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
let baseUrl = "";
let disconnect: (() => Promise<void>) | undefined;
let ObjectId: ObjectIdClass | undefined;
let MongoClient: MongoClientClass | undefined;
let baselineProd: { users: number; operators: number; buses: number } | undefined;

let owner: TestUser | undefined;
let ownerOperatorId = "";
let outsiderOwner: TestUser | undefined;
let outsiderOperatorId = "";
let manager: TestUser | undefined;
let counterAgent: TestUser | undefined;
let serial = 0;

function newClient(): Client {
  return { jar: new Map() };
}

function storeCookies(client: Client, response: unknown): void {
  const headers = (response as { headers?: { getSetCookie?: () => string[] } }).headers;
  const raw = headers && typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
  for (const entry of raw) {
    const pair = entry.split(";")[0] ?? "";
    const separator = pair.indexOf("=");
    if (separator < 0) continue;
    const name = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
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
  body?: unknown,
): Promise<{ status: number; json: any; text: string }> {
  const headers: Record<string, string> = { Origin: ORIGIN };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (client) {
    const cookie = cookieHeader(client);
    if (cookie) headers.cookie = cookie;
  }

  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (client) storeCookies(client, response);

  const text = await response.text();
  let json: any = text;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* preserve raw text */
  }
  return { status: response.status, json, text };
}

async function createUser(label: string, role: Role = "PASSENGER"): Promise<TestUser> {
  const client = newClient();
  const email = `${label}-${stamp}-${serial++}@example.com`.toLowerCase();
  const signup = await http(client, "POST", "/api/auth/sign-up/email", {
    name: label,
    email,
    password: PASSWORD,
  });
  assert.equal(signup.status, 200, `signup failed: ${signup.text}`);
  const userId: string = signup.json.user.id;

  if (role !== "PASSENGER") {
    await db!.collection("user").updateOne({ email }, { $set: { role } });
  }
  return { client, email, userId };
}

async function createOperatorForOwner(userId: string, label: string): Promise<string> {
  const operatorId = new ObjectId!();
  const now = new Date();
  await db!.collection("operators").insertOne({
    _id: operatorId,
    companyName: `${label} Coach`,
    registrationNumber: `${label}-REG-${stamp}`.toUpperCase(),
    contactEmail: `${label}-ops@example.com`,
    contactPhone: "01700000000",
    address: { city: "Dhaka", area: "Motijheel" },
    status: "APPROVED",
    applicantUserId: userId,
    createdAt: now,
    updatedAt: now,
  });
  await db!.collection("operator_memberships").insertOne({
    _id: new ObjectId!(),
    userId: new ObjectId!(userId),
    operatorId,
    role: "OPERATOR_OWNER",
    status: "ACTIVE",
    createdAt: now,
    updatedAt: now,
  });
  return operatorId.toHexString();
}

async function addMembership(
  userId: string,
  operatorId: string,
  role: "OPERATOR_MANAGER" | "COUNTER_AGENT",
): Promise<void> {
  const now = new Date();
  await db!.collection("operator_memberships").insertOne({
    _id: new ObjectId!(),
    userId: new ObjectId!(userId),
    operatorId: new ObjectId!(operatorId),
    role,
    status: "ACTIVE",
    createdAt: now,
    updatedAt: now,
  });
}

function busPayload(registrationNumber: string) {
  return {
    registrationNumber,
    displayName: "Green Line Coach",
    vehicleType: "COACH",
    serviceType: "AC",
    amenities: ["WIFI", "USB_CHARGING"],
    seatLayout: {
      seats: [
        { id: "A1", label: "A1", category: "STANDARD", position: { x: 80, y: 100, width: 80, height: 80 } },
        { id: "A2", label: "A2", category: "STANDARD", position: { x: 180, y: 100, width: 80, height: 80 } },
      ],
    },
  };
}

async function prodCounts() {
  assert.ok(MongoClient, "MongoClient not initialized");
  const client = new MongoClient(process.env.MONGODB_URI as string);
  try {
    await client.connect();
    const production = client.db(PROD_DB);
    return {
      users: await production.collection("user").countDocuments(),
      operators: await production.collection("operators").countDocuments(),
      buses: await production.collection("buses").countDocuments(),
    };
  } finally {
    await client.close();
  }
}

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
    const instance = appModule.createApp(authModule.createAuth()).listen(0, () => resolve(instance));
  });
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;

  baselineProd = await prodCounts();

  owner = await createUser("bus-owner");
  ownerOperatorId = await createOperatorForOwner(owner.userId, "Primary");
  outsiderOwner = await createUser("bus-outsider");
  outsiderOperatorId = await createOperatorForOwner(outsiderOwner.userId, "Secondary");
  manager = await createUser("bus-manager");
  await addMembership(manager.userId, ownerOperatorId, "OPERATOR_MANAGER");
  counterAgent = await createUser("bus-counter");
  await addMembership(counterAgent.userId, ownerOperatorId, "COUNTER_AGENT");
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
  if (disconnect) await disconnect();
  if (baselineProd) {
    const afterProd = await prodCounts();
    assert.deepEqual(afterProd, baselineProd, "production database must remain untouched");
  }
});

test("bus routes require authentication and active operator membership", { skip: !RUN }, async () => {
  const anonymous = await http(null, "GET", `/api/operators/${ownerOperatorId}/buses`);
  assert.equal(anonymous.status, 401);

  const noMembership = await createUser("bus-no-membership");
  const forbidden = await http(noMembership.client, "GET", `/api/operators/${ownerOperatorId}/buses`);
  assert.equal(forbidden.status, 403);

  const crossCompany = await http(owner!.client, "GET", `/api/operators/${outsiderOperatorId}/buses`);
  assert.equal(crossCompany.status, 403);

  const admin = await createUser("bus-platform-admin", "PLATFORM_ADMIN");
  const adminForbidden = await http(admin.client, "GET", `/api/operators/${ownerOperatorId}/buses`);
  assert.equal(adminForbidden.status, 403);
});

test("owner and manager can create buses; server derives operator and audit fields", { skip: !RUN }, async () => {
  const registration = `DHAKA-METRO-BA-11-${serial++}`;
  const created = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/buses`, busPayload(registration));
  assert.equal(created.status, 201, created.text);
  assert.equal(created.json.data.registrationNumber, registration);
  assert.equal(created.json.data.operatorId, ownerOperatorId);
  assert.equal(created.json.data.capacity, 2);
  assert.equal(created.json.data.seatLayout.version, 1);
  assert.equal(created.json.data.status, "ACTIVE");
  assert.equal(created.json.data.createdBy, owner!.userId);
  assert.ok(!("_id" in created.json.data));

  const managerRegistration = `DHAKA-METRO-BA-11-${serial++}`;
  const managerCreated = await http(
    manager!.client,
    "POST",
    `/api/operators/${ownerOperatorId}/buses`,
    busPayload(managerRegistration),
  );
  assert.equal(managerCreated.status, 201, managerCreated.text);
});

test("counter agents can read buses but cannot create, update or deactivate", { skip: !RUN }, async () => {
  const registration = `DHAKA-METRO-BA-11-${serial++}`;
  const created = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/buses`, busPayload(registration));
  assert.equal(created.status, 201);
  const busId = created.json.data.id;

  const listed = await http(counterAgent!.client, "GET", `/api/operators/${ownerOperatorId}/buses`);
  assert.equal(listed.status, 200);
  const detail = await http(counterAgent!.client, "GET", `/api/operators/${ownerOperatorId}/buses/${busId}`);
  assert.equal(detail.status, 200);

  const createForbidden = await http(
    counterAgent!.client,
    "POST",
    `/api/operators/${ownerOperatorId}/buses`,
    busPayload(`DHAKA-METRO-BA-11-${serial++}`),
  );
  assert.equal(createForbidden.status, 403);

  const updateForbidden = await http(counterAgent!.client, "PATCH", `/api/operators/${ownerOperatorId}/buses/${busId}`, { displayName: "Changed" });
  assert.equal(updateForbidden.status, 403);

  const deactivateForbidden = await http(counterAgent!.client, "POST", `/api/operators/${ownerOperatorId}/buses/${busId}/deactivate`);
  assert.equal(deactivateForbidden.status, 403);
});

test("bus listing is operator-scoped, searchable, filterable and paginated", { skip: !RUN }, async () => {
  const plateA = `DHAKA-METRO-BA-11-${serial++}`;
  const plateB = `DHAKA-METRO-BA-11-${serial++}`;
  await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/buses`, { ...busPayload(plateA), displayName: "Coach v1.0" });
  await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/buses`, { ...busPayload(plateB), vehicleType: "MINIBUS", displayName: "Coach v1x0" });

  const search = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/buses?q=${encodeURIComponent(plateA)}`);
  assert.equal(search.status, 200);
  assert.equal(search.json.data.pagination.total, 1);
  assert.equal(search.json.data.items[0].registrationNumber, plateA);

  const literalSearch = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/buses?q=v1.0`);
  assert.equal(literalSearch.status, 200);
  assert.equal(literalSearch.json.data.pagination.total, 1, "regex characters in search terms must be treated literally");

  const filtered = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/buses?vehicleType=MINIBUS&limit=1`);
  assert.equal(filtered.status, 200);
  assert.equal(filtered.json.data.pagination.limit, 1);
  assert.ok(filtered.json.data.items.every((item: any) => item.vehicleType === "MINIBUS"));

  const otherCompany = await http(outsiderOwner!.client, "GET", `/api/operators/${outsiderOperatorId}/buses`);
  assert.equal(otherCompany.status, 200);
  assert.equal(otherCompany.json.data.pagination.total, 0);

  const badQuery = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/buses?unknown=yes`);
  assert.equal(badQuery.status, 400);
});

test("bus detail is scoped to the operator and returns 404 for a different company", { skip: !RUN }, async () => {
  const created = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/buses`, busPayload(`DHAKA-METRO-BA-11-${serial++}`));
  assert.equal(created.status, 201);
  const busId = created.json.data.id;

  const own = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/buses/${busId}`);
  assert.equal(own.status, 200);

  const wrongCompany = await http(outsiderOwner!.client, "GET", `/api/operators/${outsiderOperatorId}/buses/${busId}`);
  assert.equal(wrongCompany.status, 404);

  const invalidId = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/buses/not-an-object-id`);
  assert.equal(invalidId.status, 400);
});

test("bus updates normalize registration and increment seat-layout version", { skip: !RUN }, async () => {
  const created = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/buses`, busPayload(`DHAKA-METRO-BA-11-${serial++}`));
  assert.equal(created.status, 201);
  const busId = created.json.data.id;

  const updated = await http(manager!.client, "PATCH", `/api/operators/${ownerOperatorId}/buses/${busId}`, {
    registrationNumber: "  dhaka-metro-ba-11-updated  ",
    displayName: "Updated Coach",
    seatLayout: {
      seats: [
        { id: "A1", label: "A1", category: "PREMIUM", position: { x: 100, y: 100, width: 90, height: 90 } },
        { id: "A2", label: "A2", category: "STANDARD", position: { x: 210, y: 100, width: 90, height: 90 } },
        { id: "B1", label: "B1", category: "STANDARD", position: { x: 100, y: 220, width: 90, height: 90 } },
      ],
    },
  });
  assert.equal(updated.status, 200, updated.text);
  assert.equal(updated.json.data.registrationNumber, "DHAKA-METRO-BA-11-UPDATED");
  assert.equal(updated.json.data.displayName, "Updated Coach");
  assert.equal(updated.json.data.seatLayout.version, 2);
  assert.equal(updated.json.data.capacity, 3);
});

test("registration number is unique within an operator but reusable by another operator", { skip: !RUN }, async () => {
  const registration = `DHAKA-METRO-BA-11-${serial++}`;
  const first = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/buses`, busPayload(registration));
  assert.equal(first.status, 201);

  const duplicate = await http(manager!.client, "POST", `/api/operators/${ownerOperatorId}/buses`, busPayload(registration.toLowerCase()));
  assert.equal(duplicate.status, 409);

  const separateCompany = await http(outsiderOwner!.client, "POST", `/api/operators/${outsiderOperatorId}/buses`, busPayload(registration));
  assert.equal(separateCompany.status, 201, separateCompany.text);
});

test("bus deactivation and reactivation preserve the bus record and unique registration", { skip: !RUN }, async () => {
  const registration = `DHAKA-METRO-BA-11-${serial++}`;
  const created = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/buses`, busPayload(registration));
  assert.equal(created.status, 201);
  const busId = created.json.data.id;

  const deactivated = await http(manager!.client, "POST", `/api/operators/${ownerOperatorId}/buses/${busId}/deactivate`);
  assert.equal(deactivated.status, 200);
  assert.equal(deactivated.json.data.status, "INACTIVE");

  const duplicate = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/buses`, busPayload(registration));
  assert.equal(duplicate.status, 409, "inactive registrations remain reserved");

  const invalidEdit = await http(owner!.client, "PATCH", `/api/operators/${ownerOperatorId}/buses/${busId}`, { displayName: "No reactivation" });
  assert.equal(invalidEdit.status, 409);

  const reactivated = await http(owner!.client, "PATCH", `/api/operators/${ownerOperatorId}/buses/${busId}`, { status: "ACTIVE" });
  assert.equal(reactivated.status, 200);
  assert.equal(reactivated.json.data.status, "ACTIVE");

  const repeatedDeactivate = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/buses/${busId}/deactivate`);
  assert.equal(repeatedDeactivate.status, 200);
  const secondDeactivate = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/buses/${busId}/deactivate`);
  assert.equal(secondDeactivate.status, 409);
});

test("bus writes reject server-managed and malformed seat-layout fields", { skip: !RUN }, async () => {
  const spoofedOperator = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/buses`, {
    ...busPayload(`DHAKA-METRO-BA-11-${serial++}`),
    operatorId: outsiderOperatorId,
  });
  assert.equal(spoofedOperator.status, 400);

  const invalidSeats = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/buses`, {
    ...busPayload(`DHAKA-METRO-BA-11-${serial++}`),
    seatLayout: { seats: [{ id: "A1", label: "A1", category: "STANDARD", position: { x: 990, y: 10, width: 80, height: 80 } }] },
  });
  assert.equal(invalidSeats.status, 400);

  const emptyPatch = await http(owner!.client, "PATCH", `/api/operators/${ownerOperatorId}/buses/${"a".repeat(24)}`, {});
  assert.equal(emptyPatch.status, 400);
});
