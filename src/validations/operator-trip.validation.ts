import { z } from "zod";

import { TRIP_STATUSES } from "../types/trip.js";

const objectIdSchema = z.string().regex(/^[a-fA-F0-9]{24}$/);

const dateOnlySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, "Date must be a real calendar date in YYYY-MM-DD format");

// Require seconds and an explicit UTC marker or numeric offset.
const offsetDateTimeSchema = z.string().regex(
  /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/,
  "Date-time must be ISO 8601 and include a valid explicit timezone offset",
).refine((value) => {
  const parsed = new Date(value);
  const datePart = value.slice(0, 10);
  const date = new Date(datePart + "T00:00:00.000Z");
  return Number.isFinite(parsed.getTime()) &&
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === datePart;
}, "Date-time must contain a real calendar date");

export const createOperatorTripSchema = z.object({
  routeId: objectIdSchema,
  busId: objectIdSchema,
  serviceDate: dateOnlySchema,
  departureAt: offsetDateTimeSchema,
}).strict();

export const updateOperatorTripSchema = z.object({
  // A trip's route, bus, timestamps and snapshots are immutable after creation.
  // This endpoint only records completion.
  status: z.literal("COMPLETED"),
}).strict();

export const cancelOperatorTripSchema = z.object({
  reason: z.string().trim().min(3).max(500),
}).strict();

export const listOperatorTripsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(TRIP_STATUSES).optional(),
  fromDate: dateOnlySchema.optional(),
  toDate: dateOnlySchema.optional(),
  routeId: objectIdSchema.optional(),
  busId: objectIdSchema.optional(),
  originLocationId: objectIdSchema.optional(),
  destinationLocationId: objectIdSchema.optional(),
}).strict().superRefine((value, context) => {
  if (value.fromDate && value.toDate && value.toDate < value.fromDate) {
    context.addIssue({ code: "custom", path: ["toDate"], message: "End date must not be earlier than start date" });
  }
});

export const operatorTripParamsSchema = z.object({
  operatorId: objectIdSchema,
  tripId: objectIdSchema,
}).strict();

export type CreateOperatorTripInput = z.infer<typeof createOperatorTripSchema>;
export type UpdateOperatorTripInput = z.infer<typeof updateOperatorTripSchema>;
export type CancelOperatorTripInput = z.infer<typeof cancelOperatorTripSchema>;
export type ListOperatorTripsQuery = z.infer<typeof listOperatorTripsQuerySchema>;
