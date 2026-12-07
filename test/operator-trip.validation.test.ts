import assert from "node:assert/strict";
import test from "node:test";

import {
  cancelOperatorTripSchema,
  createOperatorTripSchema,
  listOperatorTripsQuerySchema,
  operatorTripParamsSchema,
  updateOperatorTripSchema,
} from "../src/validations/operator-trip.validation.js";

const validTrip = {
  routeId: "a".repeat(24),
  busId: "b".repeat(24),
  serviceDate: "2027-01-01",
  departureAt: "2027-01-01T22:30:00+06:00",
};

test("manual trip requires an explicit-offset ISO date-time", () => {
  assert.equal(createOperatorTripSchema.safeParse(validTrip).success, true);
  assert.equal(createOperatorTripSchema.safeParse({ ...validTrip, departureAt: "2027-01-01T22:30:00" }).success, false);
  assert.equal(createOperatorTripSchema.safeParse({ ...validTrip, departureAt: "2027-01-01T16:30:00Z" }).success, true);
  assert.equal(createOperatorTripSchema.safeParse({ ...validTrip, departureAt: "not-a-date" }).success, false);
  assert.equal(createOperatorTripSchema.safeParse({ ...validTrip, serviceDate: "2027-02-30" }).success, false);
});

test("trip creation rejects server-managed snapshots and unknown fields", () => {
  assert.equal(createOperatorTripSchema.safeParse({ ...validTrip, operatorId: "c".repeat(24) }).success, false);
  assert.equal(createOperatorTripSchema.safeParse({ ...validTrip, seatLayoutSnapshot: {} }).success, false);
});

test("trip updates can only mark a scheduled trip completed", () => {
  assert.equal(updateOperatorTripSchema.safeParse({ status: "COMPLETED" }).success, true);
  assert.equal(updateOperatorTripSchema.safeParse({ status: "CANCELLED" }).success, false);
  assert.equal(updateOperatorTripSchema.safeParse({ departureAt: "2027-01-01T22:30:00+06:00" }).success, false);
  assert.equal(updateOperatorTripSchema.safeParse({}).success, false);
});

test("trip cancellation requires a meaningful reason", () => {
  assert.equal(cancelOperatorTripSchema.safeParse({ reason: "Bus breakdown" }).success, true);
  assert.equal(cancelOperatorTripSchema.safeParse({ reason: "  " }).success, false);
  assert.equal(cancelOperatorTripSchema.safeParse({ reason: "No", extra: true }).success, false);
});

test("trip list filters apply pagination and validate date ranges", () => {
  const parsed = listOperatorTripsQuerySchema.safeParse({
    page: "2", limit: "10", status: "SCHEDULED", fromDate: "2027-01-01", toDate: "2027-01-31",
    routeId: validTrip.routeId, busId: validTrip.busId,
  });
  assert.equal(parsed.success, true);
  if (parsed.success) assert.deepEqual([parsed.data.page, parsed.data.limit], [2, 10]);

  assert.equal(listOperatorTripsQuerySchema.safeParse({ fromDate: "2027-02-01", toDate: "2027-01-01" }).success, false);
  assert.equal(listOperatorTripsQuerySchema.safeParse({ unknown: "x" }).success, false);
});

test("trip route params require strict ObjectIds", () => {
  assert.equal(operatorTripParamsSchema.safeParse({ operatorId: "c".repeat(24), tripId: "d".repeat(24) }).success, true);
  assert.equal(operatorTripParamsSchema.safeParse({ operatorId: "invalid", tripId: "d".repeat(24) }).success, false);
});
