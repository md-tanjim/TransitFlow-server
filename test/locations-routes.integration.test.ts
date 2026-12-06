/**
 * Database-backed integration tests for Stage 5.3 shared locations and routes.
 * Gated behind TRANSITFLOW_DB_TESTS=1 and isolated in a dedicated database.
 */

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Db } from "mongodb";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

const TEST_DB = "transitflow_locations_routes_test";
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
let baselineProd: { users: number; operators: number; locations: number; routes: number } | undefined;

let admin: TestUser | undefined;
let passenger: TestUser | undefined;
let owner: TestUser | undefined;
let ownerOperatorId = "";
let manager: TestUser | undefined;
let counter: TestUser | undefined;
let otherOwner: TestUser | undefined;
let otherOperatorId = "";
let serial = 0;

let dhakaLocationId = "";
let feniLocationId = "";
let chattogramLocationId = "";
let inactiveLocationId = "";
let routeId = "";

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
    /* preserve raw response */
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

async function addMembership(userId: string, operatorId: string, role: "OPERATOR_MANAGER" | "COUNTER_AGENT") {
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

function locationPayload(slug: string, name: string, city: string) {
  return {
    slug,
    name,
    nameBangla: "বাংলা নাম",
    aliases: [`${name} Bus Stand`],
    type: "BUS_TERMINAL",
    city,
    district: city,
    division: city === "Dhaka" ? "Dhaka" : "Chattogram",
    address: `${name}, Bangladesh`,
    coordinates: { longitude: 90.4, latitude: 23.8 },
  };
}

function routePayload(originId: string, middleId: string, destinationId: string) {
  return {
    name: "Dhaka to Chattogram",
    distanceKm: 250,
    estimatedDurationMinutes: 360,
    stops: [
      { locationId: originId, sequence: 1, arrivalOffsetMinutes: 0, departureOffsetMinutes: 0, boardingAllowed: true, droppingAllowed: false },
      { locationId: middleId, sequence: 2, arrivalOffsetMinutes: 120, departureOffsetMinutes: 125, boardingAllowed: true, droppingAllowed: true },
      { locationId: destinationId, sequence: 3, arrivalOffsetMinutes: 350, departureOffsetMinutes: 350, boardingAllowed: false, droppingAllowed: true },
    ],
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
      locations: await production.collection("locations").countDocuments(),
      routes: await production.collection("routes").countDocuments(),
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

  admin = await createUser("locations-admin", "PLATFORM_ADMIN");
  passenger = await createUser("locations-passenger");
  owner = await createUser("locations-owner");
  ownerOperatorId = await createOperatorForOwner(owner.userId, "Primary");
  manager = await createUser("routes-manager");
  await addMembership(manager.userId, ownerOperatorId, "OPERATOR_MANAGER");
  counter = await createUser("routes-counter");
  await addMembership(counter.userId, ownerOperatorId, "COUNTER_AGENT");
  otherOwner = await createUser("routes-other-owner");
  otherOperatorId = await createOperatorForOwner(otherOwner.userId, "Secondary");
});

after(async () => {
  if (!RUN) return;
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  if (db) {
    if (db.databaseName !== TEST_DB) throw new Error("SAFETY ABORT: refusing to drop a non-test database.");
    await db.dropDatabase();
  }
  if (disconnect) await disconnect();
  if (baselineProd) {
    const afterProd = await prodCounts();
    assert.deepEqual(afterProd, baselineProd, "production database must remain untouched");
  }
});

test("location catalogue is public-read and admin-write only", { skip: !RUN }, async () => {
  const anonymousRead = await http(null, "GET", "/api/locations");
  assert.equal(anonymousRead.status, 200);

  const unauthenticatedWrite = await http(null, "POST", "/api/admin/locations", locationPayload("unauth-location", "Unauth Location", "Dhaka"));
  assert.equal(unauthenticatedWrite.status, 401);

  const passengerWrite = await http(passenger!.client, "POST", "/api/admin/locations", locationPayload("passenger-location", "Passenger Location", "Dhaka"));
  assert.equal(passengerWrite.status, 403);

  const createdDhaka = await http(admin!.client, "POST", "/api/admin/locations", locationPayload("Dhaka-Gabtoli", "Gabtoli Bus Terminal", "Dhaka"));
  assert.equal(createdDhaka.status, 201, createdDhaka.text);
  assert.equal(createdDhaka.json.data.slug, "dhaka-gabtoli");
  assert.equal(createdDhaka.json.data.normalizedName, "gabtoli bus terminal");
  assert.deepEqual(createdDhaka.json.data.coordinates, { longitude: 90.4, latitude: 23.8 });
  dhakaLocationId = createdDhaka.json.data.id;

  const createdFeni = await http(admin!.client, "POST", "/api/admin/locations", locationPayload("Feni-Central", "Feni Central Stop", "Feni"));
  assert.equal(createdFeni.status, 201, createdFeni.text);
  feniLocationId = createdFeni.json.data.id;

  const createdChattogram = await http(admin!.client, "POST", "/api/admin/locations", locationPayload("Chattogram-AK-Khan", "AK Khan Terminal", "Chattogram"));
  assert.equal(createdChattogram.status, 201, createdChattogram.text);
  chattogramLocationId = createdChattogram.json.data.id;

  const createdInactiveCandidate = await http(admin!.client, "POST", "/api/admin/locations", locationPayload("Unused-Terminal", "Unused Terminal", "Dhaka"));
  assert.equal(createdInactiveCandidate.status, 201);
  inactiveLocationId = createdInactiveCandidate.json.data.id;

  const duplicateSlug = await http(admin!.client, "POST", "/api/admin/locations", locationPayload("dhaka gabtoli", "Duplicate Gabtoli", "Dhaka"));
  assert.equal(duplicateSlug.status, 409);

  const updated = await http(admin!.client, "PATCH", `/api/admin/locations/${dhakaLocationId}`, {
    name: "Gabtoli Main Bus Terminal",
    aliases: ["Gabtoli Main", "Gabtoli Terminal"],
  });
  assert.equal(updated.status, 200, updated.text);
  assert.equal(updated.json.data.name, "Gabtoli Main Bus Terminal");
  assert.equal(updated.json.data.normalizedName, "gabtoli main bus terminal");

  const publicSearch = await http(null, "GET", "/api/locations?q=Gabtoli");
  assert.equal(publicSearch.status, 200);
  assert.ok(publicSearch.json.data.items.some((item: any) => item.id === dhakaLocationId));

  const districtFilter = await http(null, "GET", "/api/locations?district=Feni&type=BUS_TERMINAL");
  assert.equal(districtFilter.status, 200);
  assert.ok(districtFilter.json.data.items.every((item: any) => item.district === "Feni"));

  const inactive = await http(admin!.client, "POST", `/api/admin/locations/${inactiveLocationId}/deactivate`);
  assert.equal(inactive.status, 200, inactive.text);
  assert.equal(inactive.json.data.status, "INACTIVE");

  const publicAfterDeactivate = await http(null, "GET", "/api/locations?q=Unused");
  assert.equal(publicAfterDeactivate.status, 200);
  assert.equal(publicAfterDeactivate.json.data.pagination.total, 0);

  const reactivate = await http(admin!.client, "PATCH", `/api/admin/locations/${inactiveLocationId}`, { status: "ACTIVE" });
  assert.equal(reactivate.status, 200);
  assert.equal(reactivate.json.data.status, "ACTIVE");

  const repeatedInactive = await http(admin!.client, "POST", `/api/admin/locations/${inactiveLocationId}/deactivate`);
  assert.equal(repeatedInactive.status, 200);
  const repeatedDeactivate = await http(admin!.client, "POST", `/api/admin/locations/${inactiveLocationId}/deactivate`);
  assert.equal(repeatedDeactivate.status, 409);
});

test("route reads require active operator membership and respect per-action permissions", { skip: !RUN }, async () => {
  const anonymous = await http(null, "GET", `/api/operators/${ownerOperatorId}/routes`);
  assert.equal(anonymous.status, 401);

  const nonMember = await createUser("route-no-membership");
  const forbidden = await http(nonMember.client, "GET", `/api/operators/${ownerOperatorId}/routes`);
  assert.equal(forbidden.status, 403);

  const crossCompany = await http(owner!.client, "GET", `/api/operators/${otherOperatorId}/routes`);
  assert.equal(crossCompany.status, 403);

  const counterCreate = await http(counter!.client, "POST", `/api/operators/${ownerOperatorId}/routes`, routePayload(dhakaLocationId, feniLocationId, chattogramLocationId));
  assert.equal(counterCreate.status, 403);
});

test("manager can create routes and the API derives origin/destination from ordered stops", { skip: !RUN }, async () => {
  const created = await http(manager!.client, "POST", `/api/operators/${ownerOperatorId}/routes`, routePayload(dhakaLocationId, feniLocationId, chattogramLocationId));
  assert.equal(created.status, 201, created.text);
  routeId = created.json.data.id;
  assert.equal(created.json.data.operatorId, ownerOperatorId);
  assert.equal(created.json.data.originLocationId, dhakaLocationId);
  assert.equal(created.json.data.destinationLocationId, chattogramLocationId);
  assert.equal(created.json.data.origin.name, "Gabtoli Main Bus Terminal");
  assert.equal(created.json.data.destination.name, "AK Khan Terminal");
  assert.deepEqual(created.json.data.stops.map((stop: any) => stop.sequence), [1, 2, 3]);
  assert.equal(created.json.data.createdBy, manager!.userId);

  const ownerList = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/routes?originLocationId=${dhakaLocationId}`);
  assert.equal(ownerList.status, 200);
  assert.equal(ownerList.json.data.pagination.total, 1);
  assert.equal(ownerList.json.data.items[0].id, routeId);

  const counterList = await http(counter!.client, "GET", `/api/operators/${ownerOperatorId}/routes`);
  assert.equal(counterList.status, 200);
  assert.equal(counterList.json.data.pagination.total, 1);

  const crossOperatorList = await http(otherOwner!.client, "GET", `/api/operators/${otherOperatorId}/routes`);
  assert.equal(crossOperatorList.status, 200);
  assert.equal(crossOperatorList.json.data.pagination.total, 0);
});

test("route creation rejects inactive or unknown locations and invalid stop sequences", { skip: !RUN }, async () => {
  const inactiveReference = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/routes`, routePayload(dhakaLocationId, inactiveLocationId, chattogramLocationId));
  assert.equal(inactiveReference.status, 422);

  const unknownId = "f".repeat(24);
  const missingReference = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/routes`, routePayload(dhakaLocationId, unknownId, chattogramLocationId));
  assert.equal(missingReference.status, 422);

  const invalidSequence = routePayload(dhakaLocationId, feniLocationId, chattogramLocationId);
  invalidSequence.stops[1]!.sequence = 4;
  const malformed = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/routes`, invalidSequence);
  assert.equal(malformed.status, 400);

  const badDuration = routePayload(dhakaLocationId, feniLocationId, chattogramLocationId);
  badDuration.estimatedDurationMinutes = 300;
  const shortTrip = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/routes`, badDuration);
  assert.equal(shortTrip.status, 400);

  const reactivate = await http(admin!.client, "PATCH", `/api/admin/locations/${inactiveLocationId}`, { status: "ACTIVE" });
  assert.equal(reactivate.status, 200);
});

test("route details are operator-scoped and updates preserve timing/stop integrity", { skip: !RUN }, async () => {
  const own = await http(counter!.client, "GET", `/api/operators/${ownerOperatorId}/routes/${routeId}`);
  assert.equal(own.status, 200);

  const wrongCompany = await http(otherOwner!.client, "GET", `/api/operators/${otherOperatorId}/routes/${routeId}`);
  assert.equal(wrongCompany.status, 404);

  const invalidId = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/routes/not-an-object-id`);
  assert.equal(invalidId.status, 400);

  const renamed = await http(manager!.client, "PATCH", `/api/operators/${ownerOperatorId}/routes/${routeId}`, { name: "Dhaka to Chattogram Express" });
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal(renamed.json.data.name, "Dhaka to Chattogram Express");

  const shortDuration = await http(owner!.client, "PATCH", `/api/operators/${ownerOperatorId}/routes/${routeId}`, { estimatedDurationMinutes: 300 });
  assert.equal(shortDuration.status, 400);

  const invalidStatus = await http(owner!.client, "PATCH", `/api/operators/${ownerOperatorId}/routes/${routeId}`, { status: "INACTIVE" });
  assert.equal(invalidStatus.status, 400);

  const emptyPatch = await http(owner!.client, "PATCH", `/api/operators/${ownerOperatorId}/routes/${routeId}`, {});
  assert.equal(emptyPatch.status, 400);
});

test("locations referenced by active routes cannot be deactivated", { skip: !RUN }, async () => {
  const inUse = await http(admin!.client, "POST", `/api/admin/locations/${feniLocationId}/deactivate`);
  assert.equal(inUse.status, 409);
  assert.match(inUse.json.message, /active route/i);
});

test("route deactivation is soft; historical route remains readable; location can then be deactivated", { skip: !RUN }, async () => {
  const deactivated = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/routes/${routeId}/deactivate`);
  assert.equal(deactivated.status, 200, deactivated.text);
  assert.equal(deactivated.json.data.status, "INACTIVE");

  const repeated = await http(owner!.client, "POST", `/api/operators/${ownerOperatorId}/routes/${routeId}/deactivate`);
  assert.equal(repeated.status, 409);

  const inactiveList = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/routes?status=INACTIVE`);
  assert.equal(inactiveList.status, 200);
  assert.ok(inactiveList.json.data.items.some((item: any) => item.id === routeId));

  const inactiveDetail = await http(counter!.client, "GET", `/api/operators/${ownerOperatorId}/routes/${routeId}`);
  assert.equal(inactiveDetail.status, 200);
  assert.equal(inactiveDetail.json.data.stops[1].location.name, "Feni Central Stop");

  const locationDeactivated = await http(admin!.client, "POST", `/api/admin/locations/${feniLocationId}/deactivate`);
  assert.equal(locationDeactivated.status, 200, locationDeactivated.text);
  assert.equal(locationDeactivated.json.data.status, "INACTIVE");

  const publicLookup = await http(null, "GET", "/api/locations?q=Feni");
  assert.equal(publicLookup.status, 200);
  assert.equal(publicLookup.json.data.pagination.total, 0);

  const detailAfterLocationInactive = await http(owner!.client, "GET", `/api/operators/${ownerOperatorId}/routes/${routeId}`);
  assert.equal(detailAfterLocationInactive.status, 200);
  assert.equal(detailAfterLocationInactive.json.data.stops[1].location.name, "Feni Central Stop");
});

test("inactive route can be reactivated only when all referenced locations are active", { skip: !RUN }, async () => {
  const blocked = await http(owner!.client, "PATCH", `/api/operators/${ownerOperatorId}/routes/${routeId}`, { status: "ACTIVE" });
  assert.equal(blocked.status, 422);

  const locationReactivated = await http(admin!.client, "PATCH", `/api/admin/locations/${feniLocationId}`, { status: "ACTIVE" });
  assert.equal(locationReactivated.status, 200);

  const routeReactivated = await http(manager!.client, "PATCH", `/api/operators/${ownerOperatorId}/routes/${routeId}`, { status: "ACTIVE" });
  assert.equal(routeReactivated.status, 200, routeReactivated.text);
  assert.equal(routeReactivated.json.data.status, "ACTIVE");
});
