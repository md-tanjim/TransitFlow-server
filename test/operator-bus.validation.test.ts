import assert from "node:assert/strict";
import test from "node:test";

import {
  createOperatorBusSchema,
  listOperatorBusesQuerySchema,
  operatorBusParamsSchema,
  updateOperatorBusSchema,
} from "../src/validations/operator-bus.validation.js";

const validSeat = {
  id: "A1",
  label: "A1",
  category: "STANDARD",
  position: { x: 100, y: 100, width: 80, height: 80 },
};

const validBus = {
  registrationNumber: "  dhaka-metro-ba-11-1234  ",
  vehicleType: "COACH",
  serviceType: "AC",
  seatLayout: { seats: [validSeat] },
};

test("create bus normalizes registration and defaults amenities", () => {
  const result = createOperatorBusSchema.safeParse(validBus);
  assert.equal(result.success, true);
  if (!result.success) return;
  assert.equal(result.data.registrationNumber, "DHAKA-METRO-BA-11-1234");
  assert.deepEqual(result.data.amenities, []);
});

test("create bus accepts seat positions on the fixed 1000x1000 canvas", () => {
  const result = createOperatorBusSchema.safeParse({
    ...validBus,
    seatLayout: {
      seats: [
        validSeat,
        {
          id: "B1", label: "B1", category: "PREMIUM",
          position: { x: 900, y: 900, width: 100, height: 100, rotation: 90, level: 2 },
        },
      ],
    },
  });
  assert.equal(result.success, true);
});

test("create bus rejects seat positions outside the canvas", () => {
  const result = createOperatorBusSchema.safeParse({
    ...validBus,
    seatLayout: { seats: [{ ...validSeat, position: { x: 950, y: 100, width: 80, height: 80 } }] },
  });
  assert.equal(result.success, false);
});

test("create bus rejects duplicate seat IDs and labels case-insensitively", () => {
  const duplicateId = createOperatorBusSchema.safeParse({
    ...validBus,
    seatLayout: { seats: [validSeat, { ...validSeat, label: "A2" }] },
  });
  assert.equal(duplicateId.success, false);

  const duplicateLabel = createOperatorBusSchema.safeParse({
    ...validBus,
    seatLayout: { seats: [validSeat, { ...validSeat, id: "A2", label: "a1" }] },
  });
  assert.equal(duplicateLabel.success, false);
});

test("create and update schemas reject server-managed or unknown fields", () => {
  assert.equal(createOperatorBusSchema.safeParse({ ...validBus, operatorId: "a".repeat(24) }).success, false);
  assert.equal(createOperatorBusSchema.safeParse({ ...validBus, status: "INACTIVE" }).success, false);
  assert.equal(updateOperatorBusSchema.safeParse({ capacity: 40 }).success, false);
  assert.equal(updateOperatorBusSchema.safeParse({ status: "INACTIVE" }).success, false);
});

test("update bus requires at least one permitted field", () => {
  assert.equal(updateOperatorBusSchema.safeParse({}).success, false);
  assert.equal(updateOperatorBusSchema.safeParse({ status: "MAINTENANCE" }).success, true);
  assert.equal(updateOperatorBusSchema.safeParse({ status: "ACTIVE" }).success, true);
});

test("amenities cannot contain duplicate labels", () => {
  const result = createOperatorBusSchema.safeParse({ ...validBus, amenities: ["WIFI", "wifi"] });
  assert.equal(result.success, false);
});

test("bus list query applies defaults and accepts filters", () => {
  const result = listOperatorBusesQuerySchema.safeParse({ page: "2", limit: "10", status: "ACTIVE", vehicleType: "COACH", q: "Dhaka" });
  assert.equal(result.success, true);
  if (!result.success) return;
  assert.equal(result.data.page, 2);
  assert.equal(result.data.limit, 10);

  const defaults = listOperatorBusesQuerySchema.safeParse({});
  assert.equal(defaults.success, true);
  if (defaults.success) assert.deepEqual([defaults.data.page, defaults.data.limit], [1, 20]);
});

test("bus list query rejects invalid bounds and unknown filters", () => {
  assert.equal(listOperatorBusesQuerySchema.safeParse({ page: "0" }).success, false);
  assert.equal(listOperatorBusesQuerySchema.safeParse({ limit: "101" }).success, false);
  assert.equal(listOperatorBusesQuerySchema.safeParse({ extra: "1" }).success, false);
});

test("bus route params require strict ObjectId values", () => {
  assert.equal(operatorBusParamsSchema.safeParse({ operatorId: "a".repeat(24), busId: "b".repeat(24) }).success, true);
  assert.equal(operatorBusParamsSchema.safeParse({ operatorId: "bad", busId: "b".repeat(24) }).success, false);
  assert.equal(operatorBusParamsSchema.safeParse({ operatorId: "a".repeat(24), busId: "b".repeat(24), extra: "1" }).success, false);
});
