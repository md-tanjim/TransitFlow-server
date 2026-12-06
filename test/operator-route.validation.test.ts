import assert from "node:assert/strict";
import test from "node:test";

import { createOperatorRouteSchema, listOperatorRoutesQuerySchema, operatorRouteParamsSchema, updateOperatorRouteSchema } from "../src/validations/operator-route.validation.js";

const ids = ["a", "b", "c"].map((value) => value.repeat(24));
const validRoute = {
  name: "Dhaka to Chattogram",
  estimatedDurationMinutes: 360,
  distanceKm: 250,
  stops: [
    { locationId: ids[0], sequence: 1, arrivalOffsetMinutes: 0, departureOffsetMinutes: 0, boardingAllowed: true, droppingAllowed: false },
    { locationId: ids[1], sequence: 2, arrivalOffsetMinutes: 120, departureOffsetMinutes: 125, boardingAllowed: true, droppingAllowed: true },
    { locationId: ids[2], sequence: 3, arrivalOffsetMinutes: 350, departureOffsetMinutes: 350, boardingAllowed: false, droppingAllowed: true },
  ],
};

test("route create accepts ordered stops with valid timing", () => {
  assert.equal(createOperatorRouteSchema.safeParse(validRoute).success, true);
});

test("route requires origin boarding and destination drop-off", () => {
  assert.equal(createOperatorRouteSchema.safeParse({ ...validRoute, stops: validRoute.stops.map((stop, index) => index === 0 ? { ...stop, boardingAllowed: false } : stop) }).success, false);
  assert.equal(createOperatorRouteSchema.safeParse({ ...validRoute, stops: validRoute.stops.map((stop, index) => index === 2 ? { ...stop, droppingAllowed: false } : stop) }).success, false);
});

test("route rejects duplicated locations and non-contiguous stop sequence", () => {
  assert.equal(createOperatorRouteSchema.safeParse({ ...validRoute, stops: [validRoute.stops[0], { ...validRoute.stops[1], locationId: ids[0] }] }).success, false);
  assert.equal(createOperatorRouteSchema.safeParse({ ...validRoute, stops: validRoute.stops.map((stop, index) => index === 1 ? { ...stop, sequence: 3 } : stop) }).success, false);
});

test("route rejects invalid timing and duration shorter than destination arrival", () => {
  assert.equal(createOperatorRouteSchema.safeParse({ ...validRoute, stops: validRoute.stops.map((stop, index) => index === 0 ? { ...stop, departureOffsetMinutes: 10 } : index === 1 ? { ...stop, arrivalOffsetMinutes: 5, departureOffsetMinutes: 200 } : stop) }).success, false);
  assert.equal(createOperatorRouteSchema.safeParse({ ...validRoute, estimatedDurationMinutes: 300 }).success, false);
});

test("route update requires fields and cannot set INACTIVE directly", () => {
  assert.equal(updateOperatorRouteSchema.safeParse({}).success, false);
  assert.equal(updateOperatorRouteSchema.safeParse({ status: "INACTIVE" }).success, false);
  assert.equal(updateOperatorRouteSchema.safeParse({ status: "ACTIVE" }).success, true);
  assert.equal(updateOperatorRouteSchema.safeParse({ name: "New route" }).success, true);
});

test("route list filters and params are strictly validated", () => {
  assert.equal(listOperatorRoutesQuerySchema.safeParse({ page: "2", limit: "10", status: "ACTIVE", originLocationId: ids[0] }).success, true);
  assert.equal(listOperatorRoutesQuerySchema.safeParse({ unknown: "x" }).success, false);
  assert.equal(operatorRouteParamsSchema.safeParse({ operatorId: ids[0], routeId: ids[1] }).success, true);
  assert.equal(operatorRouteParamsSchema.safeParse({ operatorId: "bad", routeId: ids[1] }).success, false);
});
