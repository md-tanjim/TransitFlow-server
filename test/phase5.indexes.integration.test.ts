import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Db } from "mongodb";

const TEST_DB = "transitflow_phase5_indexes_test";
const RUN = process.env.TRANSITFLOW_DB_TESTS === "1";

let db: Db | undefined;
let disconnect: (() => Promise<void>) | undefined;

before(async () => {
  if (!RUN) return;

  process.env.DB_NAME = TEST_DB;
  const dbModule = await import("../src/config/db.js");
  const indexesModule = await import("../src/config/indexes.js");
  disconnect = dbModule.disconnectFromDatabase;

  const connected = await dbModule.connectToDatabase();
  if (connected.databaseName !== TEST_DB) {
    await dbModule.disconnectFromDatabase();
    throw new Error(`SAFETY ABORT: connected DB "${connected.databaseName}" is not "${TEST_DB}".`);
  }

  db = connected;
  await db.dropDatabase();
  await indexesModule.initializeIndexes();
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

test("Phase 5 collections and indexes are initialized", { skip: !RUN }, async () => {
  const expected: Record<string, string[]> = {
    locations: ["uniq_location_slug", "location_status_type_name", "location_coordinates_2dsphere"],
    buses: ["uniq_bus_operator_registration", "bus_operator_status_createdAt"],
    routes: ["route_operator_od_status", "route_operator_status_createdAt", "route_operator_stop_status"],
    schedule_templates: ["template_operator_status_time", "template_operator_route_status"],
    trips: [
      "uniq_template_trip_service_date",
      "trip_operator_date_status_departure",
      "trip_bus_conflict_lookup",
      "trip_operator_od_date_status_departure",
      "trip_od_date_status_departure",
      "trip_operator_route_date",
    ],
  };

  for (const [collectionName, expectedNames] of Object.entries(expected)) {
    const indexes = await db!.collection(collectionName).indexes();
    for (const name of expectedNames) {
      assert.ok(indexes.some((index) => index.name === name), `Missing ${collectionName} index ${name}`);
    }
  }
});

test("bus registration uniqueness is scoped to one operator", { skip: !RUN }, async () => {
  const collection = db!.collection("buses");
  const { ObjectId } = await import("mongodb");
  const operatorA = new ObjectId();
  const operatorB = new ObjectId();
  const bus = (operatorId: InstanceType<typeof ObjectId>) => ({
    operatorId,
    registrationNumber: "DHAKA-METRO-BA-11-1234",
    vehicleType: "COACH",
    serviceType: "AC",
    amenities: [],
    seatLayout: { version: 1, canvasWidth: 1000, canvasHeight: 1000, seats: [] },
    status: "ACTIVE",
    createdBy: "test-user",
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  await collection.insertOne(bus(operatorA));
  await collection.insertOne(bus(operatorB));
  await assert.rejects(
    () => collection.insertOne(bus(operatorA)),
    (error: unknown) => (error as { code?: number }).code === 11000,
  );
});


test("a recurring template generates at most one trip per service date", { skip: !RUN }, async () => {
  const collection = db!.collection("trips");
  const { ObjectId } = await import("mongodb");
  const templateId = new ObjectId();
  const now = new Date("2026-12-06T02:00:00.000Z");
  const trip = {
    operatorId: new ObjectId(),
    routeId: new ObjectId(),
    busId: new ObjectId(),
    scheduleTemplateId: templateId,
    serviceDate: "2026-12-06",
    departureAt: now,
    arrivalAt: new Date(now.getTime() + 4 * 60 * 60 * 1000),
    originLocationId: new ObjectId(),
    destinationLocationId: new ObjectId(),
    routeNameSnapshot: "Dhaka - Cumilla",
    busRegistrationSnapshot: "DHAKA-METRO-BA-11-1234",
    stops: [],
    seatLayoutSnapshot: { version: 1, canvasWidth: 1000, canvasHeight: 1000, seats: [] },
    status: "SCHEDULED",
    createdBy: "test-user",
    createdAt: now,
    updatedAt: now,
  };

  await collection.insertOne(trip);
  await assert.rejects(
    () => collection.insertOne({ ...trip }),
    (error: unknown) => (error as { code?: number }).code === 11000,
  );
});
