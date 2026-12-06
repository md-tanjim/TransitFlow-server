import assert from "node:assert/strict";
import test from "node:test";

import { createLocationSchema, listLocationsQuerySchema, locationParamsSchema, updateLocationSchema } from "../src/validations/location.validation.js";

const validLocation = {
  slug: "Dhaka-Gabtoli Terminal",
  name: "Gabtoli Bus Terminal",
  nameBangla: "গাবতলী বাস টার্মিনাল",
  aliases: ["Gabtoli", "Gabtoli Bus Stand"],
  type: "BUS_TERMINAL",
  city: "Dhaka",
  district: "Dhaka",
  division: "Dhaka",
  coordinates: { longitude: 90.345, latitude: 23.785 },
};

test("location create normalizes the slug", () => {
  const result = createLocationSchema.safeParse(validLocation);
  assert.equal(result.success, true);
  if (result.success) assert.equal(result.data.slug, "dhaka-gabtoli-terminal");
});

test("location create accepts optional Bangla name, aliases and coordinates", () => {
  const result = createLocationSchema.safeParse({ ...validLocation, nameBangla: undefined, aliases: [], coordinates: undefined });
  assert.equal(result.success, true);
});

test("location create rejects invalid coordinates and duplicate aliases", () => {
  assert.equal(createLocationSchema.safeParse({ ...validLocation, coordinates: { longitude: 181, latitude: 23 } }).success, false);
  assert.equal(createLocationSchema.safeParse({ ...validLocation, aliases: ["Gabtoli", "gabtoli"] }).success, false);
});

test("location create and update reject server-managed fields", () => {
  assert.equal(createLocationSchema.safeParse({ ...validLocation, status: "INACTIVE" }).success, false);
  assert.equal(createLocationSchema.safeParse({ ...validLocation, normalizedName: "forged" }).success, false);
  assert.equal(updateLocationSchema.safeParse({ status: "INACTIVE" }).success, false);
  assert.equal(updateLocationSchema.safeParse({}).success, false);
  assert.equal(updateLocationSchema.safeParse({ status: "ACTIVE" }).success, true);
});

test("location list query defaults and filters", () => {
  const result = listLocationsQuerySchema.safeParse({ q: "Gabtoli", district: "Dhaka", type: "BUS_TERMINAL", page: "2", limit: "10" });
  assert.equal(result.success, true);
  if (result.success) assert.deepEqual([result.data.page, result.data.limit], [2, 10]);
  const defaults = listLocationsQuerySchema.safeParse({});
  assert.equal(defaults.success, true);
  if (defaults.success) assert.deepEqual([defaults.data.page, defaults.data.limit], [1, 20]);
});

test("location list query rejects invalid pagination and unknown keys", () => {
  assert.equal(listLocationsQuerySchema.safeParse({ page: "0" }).success, false);
  assert.equal(listLocationsQuerySchema.safeParse({ limit: "101" }).success, false);
  assert.equal(listLocationsQuerySchema.safeParse({ extra: "1" }).success, false);
});

test("location route parameter requires a strict ObjectId", () => {
  assert.equal(locationParamsSchema.safeParse({ locationId: "a".repeat(24) }).success, true);
  assert.equal(locationParamsSchema.safeParse({ locationId: "invalid" }).success, false);
});
