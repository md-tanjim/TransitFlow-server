import assert from "node:assert/strict";
import test from "node:test";

import {
  createScheduleTemplateSchema,
  generateTemplateTripsSchema,
  listScheduleTemplatesQuerySchema,
  scheduleTemplateParamsSchema,
  updateScheduleTemplateSchema,
} from "../src/validations/operator-schedule.validation.js";

const routeId = "a".repeat(24);
const busId = "b".repeat(24);
const validTemplate = {
  name: "Dhaka-Chattogram Morning",
  routeId,
  busId,
  weekdays: [1, 3, 5],
  departureTime: "22:30",
  effectiveFrom: "2027-01-01",
  effectiveUntil: "2027-03-31",
};

test("schedule template accepts valid weekly rules and local time", () => {
  const result = createScheduleTemplateSchema.safeParse(validTemplate);
  assert.equal(result.success, true);
  if (result.success) assert.deepEqual(result.data.weekdays, [1, 3, 5]);
});

test("schedule template rejects duplicate or out-of-range ISO weekdays", () => {
  assert.equal(createScheduleTemplateSchema.safeParse({ ...validTemplate, weekdays: [1, 1] }).success, false);
  assert.equal(createScheduleTemplateSchema.safeParse({ ...validTemplate, weekdays: [0] }).success, false);
  assert.equal(createScheduleTemplateSchema.safeParse({ ...validTemplate, weekdays: [] }).success, false);
});

test("schedule template validates local HH:mm and calendar dates", () => {
  assert.equal(createScheduleTemplateSchema.safeParse({ ...validTemplate, departureTime: "24:00" }).success, false);
  assert.equal(createScheduleTemplateSchema.safeParse({ ...validTemplate, departureTime: "9:30" }).success, false);
  assert.equal(createScheduleTemplateSchema.safeParse({ ...validTemplate, effectiveFrom: "2027-02-30" }).success, false);
  assert.equal(createScheduleTemplateSchema.safeParse({ ...validTemplate, effectiveUntil: "2026-12-31" }).success, false);
});

test("schedule template rejects client-managed fields and requires a non-empty update", () => {
  assert.equal(createScheduleTemplateSchema.safeParse({ ...validTemplate, timezone: "UTC" }).success, false);
  assert.equal(createScheduleTemplateSchema.safeParse({ ...validTemplate, status: "PAUSED" }).success, false);
  assert.equal(updateScheduleTemplateSchema.safeParse({}).success, false);
  assert.equal(updateScheduleTemplateSchema.safeParse({ operatorId: "c".repeat(24) }).success, false);
});

test("schedule template update can clear effectiveUntil and can resume or archive", () => {
  assert.equal(updateScheduleTemplateSchema.safeParse({ effectiveUntil: null }).success, true);
  assert.equal(updateScheduleTemplateSchema.safeParse({ status: "ACTIVE" }).success, true);
  assert.equal(updateScheduleTemplateSchema.safeParse({ status: "ARCHIVED" }).success, true);
  assert.equal(updateScheduleTemplateSchema.safeParse({ status: "PAUSED" }).success, false);
});

test("schedule-template listing and params are strictly validated", () => {
  const query = listScheduleTemplatesQuerySchema.safeParse({ page: "2", limit: "10", status: "PAUSED", routeId, busId });
  assert.equal(query.success, true);
  if (query.success) assert.deepEqual([query.data.page, query.data.limit], [2, 10]);
  assert.equal(listScheduleTemplatesQuerySchema.safeParse({ unknown: "x" }).success, false);
  assert.equal(scheduleTemplateParamsSchema.safeParse({ operatorId: "c".repeat(24), templateId: "d".repeat(24) }).success, true);
  assert.equal(scheduleTemplateParamsSchema.safeParse({ operatorId: "bad", templateId: "d".repeat(24) }).success, false);
});

test("generation range is inclusive and limited to 90 calendar days", () => {
  assert.equal(generateTemplateTripsSchema.safeParse({ startDate: "2027-01-01", endDate: "2027-03-31" }).success, true);
  assert.equal(generateTemplateTripsSchema.safeParse({ startDate: "2027-03-02", endDate: "2027-01-01" }).success, false);
  assert.equal(generateTemplateTripsSchema.safeParse({ startDate: "2027-01-01", endDate: "2027-04-01" }).success, false);
  assert.equal(generateTemplateTripsSchema.safeParse({ startDate: "2027-02-30", endDate: "2027-03-01" }).success, false);
});
