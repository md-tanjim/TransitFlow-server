import { z } from "zod";

import { SCHEDULE_TEMPLATE_STATUSES } from "../types/schedule-template.js";

const objectIdSchema = z.string().regex(/^[a-fA-F0-9]{24}$/);

const dateOnlySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, "Date must be a real calendar date in YYYY-MM-DD format");

const departureTimeSchema = z.string().regex(
  /^([01]\d|2[0-3]):[0-5]\d$/,
  "Departure time must use 24-hour HH:mm format",
);

const isoWeekdaySchema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6), z.literal(7)]);

const weekdaysSchema = z.array(isoWeekdaySchema)
  .min(1).max(7)
  .refine((days) => new Set(days).size === days.length, "Weekdays must not contain duplicates");

function validateEffectiveRange(
  value: { effectiveFrom?: string | undefined; effectiveUntil?: string | null | undefined },
  context: z.RefinementCtx,
): void {
  if (value.effectiveFrom && value.effectiveUntil && value.effectiveUntil < value.effectiveFrom) {
    context.addIssue({
      code: "custom",
      path: ["effectiveUntil"],
      message: "Effective end date must not be earlier than the start date",
    });
  }
}

export const createScheduleTemplateSchema = z.object({
  name: z.string().trim().min(2).max(100),
  routeId: objectIdSchema,
  busId: objectIdSchema,
  weekdays: weekdaysSchema,
  departureTime: departureTimeSchema,
  effectiveFrom: dateOnlySchema,
  effectiveUntil: dateOnlySchema.optional(),
}).strict().superRefine(validateEffectiveRange);

export const updateScheduleTemplateSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  routeId: objectIdSchema.optional(),
  busId: objectIdSchema.optional(),
  weekdays: weekdaysSchema.optional(),
  departureTime: departureTimeSchema.optional(),
  effectiveFrom: dateOnlySchema.optional(),
  effectiveUntil: dateOnlySchema.nullable().optional(),
  // PAUSED is controlled by the dedicated /pause action.
  // ACTIVE resumes a paused template; ARCHIVED is terminal.
  status: z.enum(["ACTIVE", "ARCHIVED"]).optional(),
}).strict().superRefine((value, context) => {
  if (Object.keys(value).length === 0) {
    context.addIssue({ code: "custom", message: "At least one field must be provided" });
  }
  validateEffectiveRange(value, context);
});

export const listScheduleTemplatesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(SCHEDULE_TEMPLATE_STATUSES).optional(),
  routeId: objectIdSchema.optional(),
  busId: objectIdSchema.optional(),
  q: z.string().trim().min(1).max(100).optional(),
}).strict();

export const scheduleTemplateParamsSchema = z.object({
  operatorId: objectIdSchema,
  templateId: objectIdSchema,
}).strict();

export const generateTemplateTripsSchema = z.object({
  startDate: dateOnlySchema,
  endDate: dateOnlySchema,
}).strict().superRefine((value, context) => {
  if (value.endDate < value.startDate) {
    context.addIssue({ code: "custom", path: ["endDate"], message: "End date must not be earlier than start date" });
    return;
  }
  const start = new Date(value.startDate + "T00:00:00.000Z").getTime();
  const end = new Date(value.endDate + "T00:00:00.000Z").getTime();
  const days = Math.floor((end - start) / 86_400_000) + 1;
  if (days > 90) {
    context.addIssue({ code: "custom", path: ["endDate"], message: "A generation request cannot exceed 90 calendar days" });
  }
});

export type CreateScheduleTemplateInput = z.infer<typeof createScheduleTemplateSchema>;
export type UpdateScheduleTemplateInput = z.infer<typeof updateScheduleTemplateSchema>;
export type ListScheduleTemplatesQuery = z.infer<typeof listScheduleTemplatesQuerySchema>;
export type GenerateTemplateTripsInput = z.infer<typeof generateTemplateTripsSchema>;
