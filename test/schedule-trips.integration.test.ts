/**
 * Database-backed integration tests for Stage 5.4 schedule templates and dated trips.
 * Gated behind TRANSITFLOW_DB_TESTS=1 and isolated in a dedicated database.
 */

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Db } from "mongodb";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

const TEST_DB = "transitflow_schedules_trips_test";
const PROD_DB = "transitflow";
const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassw0rd!123";
const RUN = process.env.TRANSITFLOW_DB_TESTS === "1";
const stamp = Date.now().toString();

type Role = "PASSENGER" | "PLATFORM_ADMIN";
type ObjectIdClass = typeof import("mongodb").ObjectId;
type MongoClientClass = typeof import("mongodb").MongoClient;

interface Client { jar: Map<string, string> }
interface TestUser { client: Client; email: string; userId: string }

let db: Db | undefined;
let server: Server | undefined;
let baseUrl = "";
let disconnect: (() => Promise<void>) | undefined;
let ObjectId: ObjectIdClass | undefined;
let MongoClient: MongoClientClass | undefined;
let baselineProd: Record<string, number> | undefined;

let owner: TestUser | undefined;
let ownerOperatorId = "";
let manager: TestUser | undefined;
let counterAgent: TestUser | undefined;
let outsider: TestUser | undefined;
let outsiderOperatorId = "";
let serial = 0;

let locationIds: string[] = [];
let ownerBusId = "";
let outsiderBusId = "";
let ownerRouteId = "";
let outsiderRouteId = "";
let templateId = "";
let generatedTripIds: string[] = [];
let manualTripId = "";

function newClient(): Client { return { jar: new Map() }; }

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
  return [...client.jar.entries()].map(([name, value]) => name + "=" + value).join("; ");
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
  const response = await fetch(baseUrl + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (client) storeCookies(client, response);
  const text = await response.text();
  let json: any = text;
  try { json = text ? JSON.parse(text) : null; } catch { /* keep response text */ }
  return { status: response.status, json, text };
}

async function createUser(label: string, role: Role = "PASSENGER"): Promise<TestUser> {
  const client = newClient();
  const email = (label + "-" + stamp + "-" + serial++ + "@example.com").toLowerCase();
  const signup = await http(client, "POST", "/api/auth/sign-up/email", {
    name: label,
    email,
    password: PASSWORD,
  });
  assert.equal(signup.status, 200, "signup failed: " + signup.text);
  const userId: string = signup.json.user.id;
  if (role !== "PASSENGER") await db!.collection("user").updateOne({ email }, { $set: { role } });
  return { client, email, userId };
}

async function createOperatorForOwner(userId: string, label: string): Promise<string> {
  const operatorId = new ObjectId!();
  const now = new Date();
  await db!.collection("operators").insertOne({
    _id: operatorId,
    companyName: label + " Coach",
    registrationNumber: (label + "-REG-" + stamp).toUpperCase(),
    contactEmail: label + "-ops@example.com",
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

async function addMembership(userId: string, operatorId: string, role: "OPERATOR_MANAGER" | "COUNTER_AGENT"): Promise<void> {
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
    displayName: "Intercity Coach",
    vehicleType: "COACH",
    serviceType: "AC",
    amenities: ["WIFI"],
    seatLayout: {
      seats: [
        { id: "A1", label: "A1", category: "STANDARD", position: { x: 80, y: 100, width: 80, height: 80 } },
        { id: "A2", label: "A2", category: "PREMIUM", position: { x: 180, y: 100, width: 80, height: 80 } },
      ],
    },
  };
}

function routePayload(name: string) {
  return {
    name,
    estimatedDurationMinutes: 300,
    distanceKm: 245,
    stops: [
      { locationId: locationIds[0], sequence: 1, arrivalOffsetMinutes: 0, departureOffsetMinutes: 0, boardingAllowed: true, droppingAllowed: false },
      { locationId: locationIds[1], sequence: 2, arrivalOffsetMinutes: 90, departureOffsetMinutes: 95, boardingAllowed: true, droppingAllowed: true },
      { locationId: locationIds[2], sequence: 3, arrivalOffsetMinutes: 290, departureOffsetMinutes: 290, boardingAllowed: false, droppingAllowed: true },
    ],
  };
}

function templatePayload() {
  return {
    name: "Dhaka-Chattogram Evening",
    routeId: ownerRouteId,
    busId: ownerBusId,
    weekdays: [1, 3, 5],
    departureTime: "22:30",
    effectiveFrom: "2027-01-01",
    effectiveUntil: "2027-01-31",
  };
}

async function prodCounts(): Promise<Record<string, number>> {
  const client = new MongoClient!(process.env.MONGODB_URI as string);
  try {
    await client.connect();
    const production = client.db(PROD_DB);
    const names = ["user", "operators", "operator_memberships", "locations", "buses", "routes", "schedule_templates", "trips"];
    const counts: Record<string, number> = {};
    for (const name of names) counts[name] = await production.collection(name).countDocuments();
    return counts;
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
    throw new Error("SAFETY ABORT: connected database is not the dedicated Stage 5.4 test database.");
  }
  db = connected;
  await db.dropDatabase();
  await indexesModule.initializeIndexes();

  server = await new Promise<Server>((resolve) => {
    const instance = appModule.createApp(authModule.createAuth()).listen(0, () => resolve(instance));
  });
  const address = server.address() as AddressInfo;
  baseUrl = "http://127.0.0.1:" + address.port;
  baselineProd = await prodCounts();

  owner = await createUser("schedule-owner");
  ownerOperatorId = await createOperatorForOwner(owner.userId, "SchedulePrimary");
  manager = await createUser("schedule-manager");
  await addMembership(manager.userId, ownerOperatorId, "OPERATOR_MANAGER");
  counterAgent = await createUser("schedule-counter");
  await addMembership(counterAgent.userId, ownerOperatorId, "COUNTER_AGENT");

  outsider = await createUser("schedule-outsider");
  outsiderOperatorId = await createOperatorForOwner(outsider.userId, "ScheduleOther");

  const now = new Date();
  const names = [
    ["dhaka-terminal-" + stamp, "Gabtoli Terminal", "Dhaka"],
    ["feni-stop-" + stamp, "Feni Central Stop", "Feni"],
    ["ctg-terminal-" + stamp, "AK Khan Terminal", "Chattogram"],
  ];
  locationIds = names.map(() => new ObjectId!().toHexString());
  await db.collection("locations").insertMany(names.map((item, index) => ({
    _id: new ObjectId!(locationIds[index]),
    slug: item[0],
    name: item[1],
    normalizedName: item[1].toLowerCase(),
    aliases: [],
    type: index === 1 ? "BUS_STOP" : "BUS_TERMINAL",
    city: item[2],
    district: item[2],
    division: index === 0 ? "Dhaka" : "Chattogram",
    status: "ACTIVE",
    createdAt: now,
    updatedAt: now,
  })));

  const ownerBus = await http(owner.client, "POST", "/api/operators/" + ownerOperatorId + "/buses", busPayload("TF-" + stamp + "-A"));
  assert.equal(ownerBus.status, 201, ownerBus.text);
  ownerBusId = ownerBus.json.data.id;

  const outsiderBus = await http(outsider.client, "POST", "/api/operators/" + outsiderOperatorId + "/buses", busPayload("TF-" + stamp + "-B"));
  assert.equal(outsiderBus.status, 201, outsiderBus.text);
  outsiderBusId = outsiderBus.json.data.id;

  const ownerRoute = await http(owner.client, "POST", "/api/operators/" + ownerOperatorId + "/routes", routePayload("Dhaka to Chattogram"));
  assert.equal(ownerRoute.status, 201, ownerRoute.text);
  ownerRouteId = ownerRoute.json.data.id;

  const outsiderRoute = await http(outsider.client, "POST", "/api/operators/" + outsiderOperatorId + "/routes", routePayload("Other operator route"));
  assert.equal(outsiderRoute.status, 201, outsiderRoute.text);
  outsiderRouteId = outsiderRoute.json.data.id;
});

after(async () => {
  if (!RUN) return;
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  if (db) {
    if (db.databaseName !== TEST_DB) throw new Error("SAFETY ABORT: refusing to drop a non-test database.");
    await db.dropDatabase();
  }
  if (disconnect) await disconnect();
  if (baselineProd) assert.deepEqual(await prodCounts(), baselineProd, "production database must remain untouched");
});

test("schedule and trip routes enforce authentication, company membership and role permissions", { skip: !RUN }, async () => {
  const anonymous = await http(null, "GET", "/api/operators/" + ownerOperatorId + "/schedule-templates");
  assert.equal(anonymous.status, 401);

  const noMembership = await createUser("schedule-no-membership");
  const forbidden = await http(noMembership.client, "GET", "/api/operators/" + ownerOperatorId + "/trips");
  assert.equal(forbidden.status, 403);

  const counterCreate = await http(counterAgent!.client, "POST", "/api/operators/" + ownerOperatorId + "/schedule-templates", templatePayload());
  assert.equal(counterCreate.status, 403);

  const crossCompany = await http(outsider!.client, "GET", "/api/operators/" + ownerOperatorId + "/schedule-templates");
  assert.equal(crossCompany.status, 403);
});

test("owner and manager can create templates; list and detail are operator-scoped", { skip: !RUN }, async () => {
  const created = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/schedule-templates", templatePayload());
  assert.equal(created.status, 201, created.text);
  templateId = created.json.data.id;
  assert.equal(created.json.data.operatorId, ownerOperatorId);
  assert.equal(created.json.data.timezone, "Asia/Dhaka");
  assert.equal(created.json.data.status, "ACTIVE");
  assert.equal(created.json.data.createdBy, owner!.userId);

  const list = await http(counterAgent!.client, "GET", "/api/operators/" + ownerOperatorId + "/schedule-templates?status=ACTIVE");
  assert.equal(list.status, 200);
  assert.equal(list.json.data.pagination.total, 1);
  assert.equal(list.json.data.items[0].id, templateId);

  const detail = await http(counterAgent!.client, "GET", "/api/operators/" + ownerOperatorId + "/schedule-templates/" + templateId);
  assert.equal(detail.status, 200);
  assert.equal(detail.json.data.name, "Dhaka-Chattogram Evening");

  const otherList = await http(outsider!.client, "GET", "/api/operators/" + outsiderOperatorId + "/schedule-templates");
  assert.equal(otherList.status, 200);
  assert.equal(otherList.json.data.pagination.total, 0);

  const invalidBody = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/schedule-templates", {
    ...templatePayload(), operatorId: outsiderOperatorId,
  });
  assert.equal(invalidBody.status, 400);
});

test("template references must be active and belong to the same operator", { skip: !RUN }, async () => {
  const foreignBus = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/schedule-templates", {
    ...templatePayload(), busId: outsiderBusId,
  });
  assert.equal(foreignBus.status, 422);

  const foreignRoute = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/schedule-templates", {
    ...templatePayload(), routeId: outsiderRouteId,
  });
  assert.equal(foreignRoute.status, 422);

  const inactiveBus = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/buses", busPayload("TF-" + stamp + "-INACTIVE"));
  assert.equal(inactiveBus.status, 201);
  await db!.collection("buses").updateOne({ _id: new ObjectId!(inactiveBus.json.data.id) }, { $set: { status: "MAINTENANCE" } });
  const rejected = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/schedule-templates", {
    ...templatePayload(), busId: inactiveBus.json.data.id,
  });
  assert.equal(rejected.status, 422);
});

test("template can be updated, paused and resumed; archived templates stay closed", { skip: !RUN }, async () => {
  const updated = await http(manager!.client, "PATCH", "/api/operators/" + ownerOperatorId + "/schedule-templates/" + templateId, {
    name: "Dhaka-Chattogram Updated",
    departureTime: "23:00",
    effectiveUntil: null,
  });
  assert.equal(updated.status, 200, updated.text);
  assert.equal(updated.json.data.departureTime, "23:00");
  assert.ok(!("effectiveUntil" in updated.json.data));

  const emptyPatch = await http(owner!.client, "PATCH", "/api/operators/" + ownerOperatorId + "/schedule-templates/" + templateId, {});
  assert.equal(emptyPatch.status, 400);

  const paused = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/schedule-templates/" + templateId + "/pause");
  assert.equal(paused.status, 200);
  assert.equal(paused.json.data.status, "PAUSED");

  const repeatedPause = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/schedule-templates/" + templateId + "/pause");
  assert.equal(repeatedPause.status, 409);

  const resumed = await http(owner!.client, "PATCH", "/api/operators/" + ownerOperatorId + "/schedule-templates/" + templateId, { status: "ACTIVE" });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.json.data.status, "ACTIVE");

  const archive = await http(owner!.client, "PATCH", "/api/operators/" + ownerOperatorId + "/schedule-templates/" + templateId, { status: "ARCHIVED" });
  assert.equal(archive.status, 200);
  assert.equal(archive.json.data.status, "ARCHIVED");

  const reopen = await http(owner!.client, "PATCH", "/api/operators/" + ownerOperatorId + "/schedule-templates/" + templateId, { status: "ACTIVE" });
  assert.equal(reopen.status, 409);
});

test("generation rejects archived template", { skip: !RUN }, async () => {
  const response = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/schedule-templates/" + templateId + "/generate", {
    startDate: "2027-01-04", endDate: "2027-01-10",
  });
  assert.equal(response.status, 409);
});

test("active template generation creates one UTC trip for each matching Bangladesh weekday", { skip: !RUN }, async () => {
  const recreated = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/schedule-templates", {
    ...templatePayload(), name: "Generation Template",
  });
  assert.equal(recreated.status, 201, recreated.text);
  const generationTemplateId = recreated.json.data.id;

  const generated = await http(manager!.client, "POST", "/api/operators/" + ownerOperatorId + "/schedule-templates/" + generationTemplateId + "/generate", {
    startDate: "2027-01-04", endDate: "2027-01-10",
  });
  assert.equal(generated.status, 200, generated.text);
  assert.deepEqual(generated.json.data.created.map((item: any) => item.serviceDate), ["2027-01-04", "2027-01-06", "2027-01-08"]);
  assert.equal(generated.json.data.summary.created, 3);
  assert.equal(generated.json.data.summary.skipped, 4);
  assert.equal(generated.json.data.created[0].serviceDate, "2027-01-04");

  generatedTripIds = generated.json.data.created.map((item: any) => item.tripId);
  const first = await http(owner!.client, "GET", "/api/operators/" + ownerOperatorId + "/trips/" + generatedTripIds[0]);
  assert.equal(first.status, 200);
  assert.equal(first.json.data.departureAt, "2027-01-04T16:30:00.000Z");
  assert.equal(first.json.data.arrivalAt, "2027-01-04T21:30:00.000Z");
  assert.equal(first.json.data.stops[1].arrivalAt, "2027-01-04T18:00:00.000Z");
  assert.equal(first.json.data.routeNameSnapshot, "Dhaka to Chattogram");
  assert.equal(first.json.data.busRegistrationSnapshot, "TF-" + stamp + "-A");
  assert.equal(first.json.data.seatLayoutSnapshot.seats.length, 2);
  assert.equal(first.json.data.scheduleTemplateId, generationTemplateId);
  assert.equal(first.json.data.status, "SCHEDULED");

  const repeat = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/schedule-templates/" + generationTemplateId + "/generate", {
    startDate: "2027-01-04", endDate: "2027-01-10",
  });
  assert.equal(repeat.status, 200, repeat.text);
  assert.equal(repeat.json.data.summary.created, 0);
  assert.equal(repeat.json.data.summary.skipped, 7);
  assert.ok(repeat.json.data.skipped.every((item: any) => item.reason === "ALREADY_EXISTS" || item.reason === "WEEKDAY_NOT_SCHEDULED"));
});

test("generated trips retain bus and route snapshots after source records change", { skip: !RUN }, async () => {
  const originalTrip = await http(owner!.client, "GET", "/api/operators/" + ownerOperatorId + "/trips/" + generatedTripIds[0]);
  assert.equal(originalTrip.status, 200);

  const busUpdate = await http(owner!.client, "PATCH", "/api/operators/" + ownerOperatorId + "/buses/" + ownerBusId, {
    registrationNumber: "TF-" + stamp + "-A-UPDATED",
    seatLayout: {
      seats: [
        { id: "A1", label: "A1", category: "STANDARD", position: { x: 80, y: 100, width: 80, height: 80 } },
      ],
    },
  });
  assert.equal(busUpdate.status, 200, busUpdate.text);

  const routeUpdate = await http(owner!.client, "PATCH", "/api/operators/" + ownerOperatorId + "/routes/" + ownerRouteId, {
    name: "Renamed future route",
  });
  assert.equal(routeUpdate.status, 200, routeUpdate.text);

  const unchangedTrip = await http(owner!.client, "GET", "/api/operators/" + ownerOperatorId + "/trips/" + generatedTripIds[0]);
  assert.equal(unchangedTrip.status, 200);
  assert.equal(unchangedTrip.json.data.busRegistrationSnapshot, "TF-" + stamp + "-A");
  assert.equal(unchangedTrip.json.data.routeNameSnapshot, "Dhaka to Chattogram");
  assert.equal(unchangedTrip.json.data.seatLayoutSnapshot.seats.length, 2);
});

test("paused templates cannot generate; resuming permits idempotent generation again", { skip: !RUN }, async () => {
  const activeTemplate = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/schedule-templates", {
    ...templatePayload(), name: "Pause Generation Template",
  });
  assert.equal(activeTemplate.status, 201);
  const id = activeTemplate.json.data.id;

  const paused = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/schedule-templates/" + id + "/pause");
  assert.equal(paused.status, 200);
  const blocked = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/schedule-templates/" + id + "/generate", {
    startDate: "2027-01-25", endDate: "2027-01-25",
  });
  assert.equal(blocked.status, 409);

  const resumed = await http(owner!.client, "PATCH", "/api/operators/" + ownerOperatorId + "/schedule-templates/" + id, { status: "ACTIVE" });
  assert.equal(resumed.status, 200);
  const generated = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/schedule-templates/" + id + "/generate", {
    startDate: "2027-01-25", endDate: "2027-01-25",
  });
  assert.equal(generated.status, 200);
  assert.equal(generated.json.data.summary.created, 1);
});

test("manual trip validates Bangladesh-local service date and snapshots active resources", { skip: !RUN }, async () => {
  const mismatchedDate = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/trips", {
    routeId: ownerRouteId,
    busId: ownerBusId,
    serviceDate: "2027-01-12",
    departureAt: "2027-01-11T17:30:00Z",
  });
  assert.equal(mismatchedDate.status, 400);

  const created = await http(manager!.client, "POST", "/api/operators/" + ownerOperatorId + "/trips", {
    routeId: ownerRouteId,
    busId: ownerBusId,
    serviceDate: "2027-01-12",
    departureAt: "2027-01-12T01:15:00+06:00",
  });
  assert.equal(created.status, 201, created.text);
  manualTripId = created.json.data.id;
  assert.equal(created.json.data.departureAt, "2027-01-11T19:15:00.000Z");
  assert.equal(created.json.data.routeNameSnapshot, "Renamed future route");
  assert.equal(created.json.data.busRegistrationSnapshot, "TF-" + stamp + "-A-UPDATED");
  assert.equal(created.json.data.seatLayoutSnapshot.seats.length, 1);
  assert.ok(!("scheduleTemplateId" in created.json.data));
});

test("manual trips reject foreign resources and list filters are operator-scoped", { skip: !RUN }, async () => {
  const foreignBus = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/trips", {
    routeId: ownerRouteId,
    busId: outsiderBusId,
    serviceDate: "2027-01-13",
    departureAt: "2027-01-13T08:00:00+06:00",
  });
  assert.equal(foreignBus.status, 422);

  const list = await http(counterAgent!.client, "GET", "/api/operators/" + ownerOperatorId + "/trips?fromDate=2027-01-04&toDate=2027-01-12&status=SCHEDULED");
  assert.equal(list.status, 200);
  assert.ok(list.json.data.pagination.total >= 4);
  assert.ok(list.json.data.items.every((item: any) => item.status === "SCHEDULED"));

  const otherList = await http(outsider!.client, "GET", "/api/operators/" + outsiderOperatorId + "/trips");
  assert.equal(otherList.status, 200);
  assert.equal(otherList.json.data.pagination.total, 0);

  const wrongCompanyDetail = await http(outsider!.client, "GET", "/api/operators/" + outsiderOperatorId + "/trips/" + manualTripId);
  assert.equal(wrongCompanyDetail.status, 404);
});

test("counter agents can read but cannot create, complete or cancel trips", { skip: !RUN }, async () => {
  const createDenied = await http(counterAgent!.client, "POST", "/api/operators/" + ownerOperatorId + "/trips", {
    routeId: ownerRouteId,
    busId: ownerBusId,
    serviceDate: "2027-01-14",
    departureAt: "2027-01-14T08:00:00+06:00",
  });
  assert.equal(createDenied.status, 403);

  const completeDenied = await http(counterAgent!.client, "PATCH", "/api/operators/" + ownerOperatorId + "/trips/" + manualTripId, { status: "COMPLETED" });
  assert.equal(completeDenied.status, 403);

  const cancelDenied = await http(counterAgent!.client, "POST", "/api/operators/" + ownerOperatorId + "/trips/" + manualTripId + "/cancel", { reason: "Denied" });
  assert.equal(cancelDenied.status, 403);
});

test("trip completion and cancellation are one-way lifecycle transitions", { skip: !RUN }, async () => {
  const completed = await http(owner!.client, "PATCH", "/api/operators/" + ownerOperatorId + "/trips/" + manualTripId, { status: "COMPLETED" });
  assert.equal(completed.status, 200, completed.text);
  assert.equal(completed.json.data.status, "COMPLETED");

  const cancelCompleted = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/trips/" + manualTripId + "/cancel", { reason: "Too late" });
  assert.equal(cancelCompleted.status, 409);

  const another = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/trips", {
    routeId: ownerRouteId,
    busId: ownerBusId,
    serviceDate: "2027-01-15",
    departureAt: "2027-01-15T08:00:00+06:00",
  });
  assert.equal(another.status, 201, another.text);

  const cancelled = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/trips/" + another.json.data.id + "/cancel", {
    reason: "Bus unavailable",
  });
  assert.equal(cancelled.status, 200, cancelled.text);
  assert.equal(cancelled.json.data.status, "CANCELLED");
  assert.equal(cancelled.json.data.cancellationReason, "Bus unavailable");

  const repeatCancel = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/trips/" + another.json.data.id + "/cancel", {
    reason: "Repeated cancellation",
  });
  assert.equal(repeatCancel.status, 409);

  const completeCancelled = await http(owner!.client, "PATCH", "/api/operators/" + ownerOperatorId + "/trips/" + another.json.data.id, { status: "COMPLETED" });
  assert.equal(completeCancelled.status, 409);
});


test("same-bus trips reject overlap and gaps shorter than the configured turnaround", { skip: !RUN }, async () => {
  const first = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/trips", {
    routeId: ownerRouteId,
    busId: ownerBusId,
    serviceDate: "2027-01-16",
    departureAt: "2027-01-16T08:00:00+06:00",
  });
  assert.equal(first.status, 201, first.text);

  const overlapping = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/trips", {
    routeId: ownerRouteId,
    busId: ownerBusId,
    serviceDate: "2027-01-16",
    departureAt: "2027-01-16T12:59:00+06:00",
  });
  assert.equal(overlapping.status, 409);

  const insufficientTurnaround = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/trips", {
    routeId: ownerRouteId,
    busId: ownerBusId,
    serviceDate: "2027-01-16",
    departureAt: "2027-01-16T13:59:00+06:00",
  });
  assert.equal(insufficientTurnaround.status, 409);

  // The exact configured minimum gap is allowed (arrival at 13:00, next start 14:00).
  const boundary = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/trips", {
    routeId: ownerRouteId,
    busId: ownerBusId,
    serviceDate: "2027-01-16",
    departureAt: "2027-01-16T14:00:00+06:00",
  });
  assert.equal(boundary.status, 201, boundary.text);
});

test("same departure time is allowed on a different bus; cancelled trips release their slot", { skip: !RUN }, async () => {
  const secondBus = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/buses", busPayload("TF-" + stamp + "-SECOND"));
  assert.equal(secondBus.status, 201, secondBus.text);

  const otherVehicle = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/trips", {
    routeId: ownerRouteId,
    busId: secondBus.json.data.id,
    serviceDate: "2027-01-16",
    departureAt: "2027-01-16T08:00:00+06:00",
  });
  assert.equal(otherVehicle.status, 201, otherVehicle.text);

  const cancelledTrip = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/trips", {
    routeId: ownerRouteId,
    busId: ownerBusId,
    serviceDate: "2027-01-17",
    departureAt: "2027-01-17T08:00:00+06:00",
  });
  assert.equal(cancelledTrip.status, 201, cancelledTrip.text);

  const cancelled = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/trips/" + cancelledTrip.json.data.id + "/cancel", {
    reason: "Vehicle taken out of service",
  });
  assert.equal(cancelled.status, 200);

  const replacement = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/trips", {
    routeId: ownerRouteId,
    busId: ownerBusId,
    serviceDate: "2027-01-17",
    departureAt: "2027-01-17T08:00:00+06:00",
  });
  assert.equal(replacement.status, 201, replacement.text);
});

test("completed trips continue to block reuse of the same bus and time", { skip: !RUN }, async () => {
  const conflict = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/trips", {
    routeId: ownerRouteId,
    busId: ownerBusId,
    serviceDate: "2027-01-12",
    departureAt: "2027-01-12T01:15:00+06:00",
  });
  assert.equal(conflict.status, 409);
});

test("concurrent same-bus trip requests serialize; only one overlapping assignment succeeds", { skip: !RUN }, async () => {
  const request = () => http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/trips", {
    routeId: ownerRouteId,
    busId: ownerBusId,
    serviceDate: "2027-01-18",
    departureAt: "2027-01-18T08:00:00+06:00",
  });

  const results = await Promise.all([request(), request()]);
  assert.deepEqual(results.map((result) => result.status).sort(), [201, 409]);
  assert.equal(await db!.collection("trips").countDocuments({
    operatorId: new ObjectId!(ownerOperatorId),
    busId: new ObjectId!(ownerBusId),
    serviceDate: "2027-01-18",
    status: "SCHEDULED",
  }), 1);
});

test("template generation reports bus conflicts per service date without creating a conflicting trip", { skip: !RUN }, async () => {
  const manual = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/trips", {
    routeId: ownerRouteId,
    busId: ownerBusId,
    serviceDate: "2027-01-19",
    departureAt: "2027-01-19T22:30:00+06:00",
  });
  assert.equal(manual.status, 201, manual.text);

  const template = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/schedule-templates", {
    name: "Conflict generation template",
    routeId: ownerRouteId,
    busId: ownerBusId,
    weekdays: [2],
    departureTime: "22:30",
    effectiveFrom: "2027-01-19",
    effectiveUntil: "2027-01-19",
  });
  assert.equal(template.status, 201, template.text);

  const generated = await http(owner!.client, "POST", "/api/operators/" + ownerOperatorId + "/schedule-templates/" + template.json.data.id + "/generate", {
    startDate: "2027-01-19",
    endDate: "2027-01-19",
  });
  assert.equal(generated.status, 200, generated.text);
  assert.equal(generated.json.data.summary.created, 0);
  assert.equal(generated.json.data.summary.skipped, 1);
  assert.deepEqual(generated.json.data.skipped, [{ serviceDate: "2027-01-19", reason: "BUS_CONFLICT" }]);
});
