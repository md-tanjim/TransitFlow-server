import { z } from "zod";

import {
  BUS_SERVICE_TYPES,
  BUS_STATUSES,
  BUS_VEHICLE_TYPES,
  SEAT_CATEGORIES,
} from "../types/bus.js";

const registrationNumberSchema = z
  .string()
  .trim()
  .min(3)
  .max(32)
  .regex(/^[A-Za-z0-9][A-Za-z0-9 .-]*$/, "Registration number contains unsupported characters")
  .transform((value) => value.replace(/\s+/g, " ").toUpperCase());

const seatPositionSchema = z
  .object({
    x: z.number().int().min(0).max(999),
    y: z.number().int().min(0).max(999),
    width: z.number().int().min(1).max(1000),
    height: z.number().int().min(1).max(1000),
    rotation: z.number().int().min(0).max(359).optional(),
    level: z.union([z.literal(1), z.literal(2)]).optional(),
  })
  .strict()
  .superRefine((position, context) => {
    if (position.x + position.width > 1000) {
      context.addIssue({ code: "custom", path: ["width"], message: "Seat must fit within the layout width" });
    }
    if (position.y + position.height > 1000) {
      context.addIssue({ code: "custom", path: ["height"], message: "Seat must fit within the layout height" });
    }
  });

const seatSchema = z
  .object({
    id: z.string().trim().min(1).max(32).regex(/^[A-Za-z0-9_-]+$/),
    label: z.string().trim().min(1).max(12),
    category: z.enum(SEAT_CATEGORIES),
    position: seatPositionSchema,
  })
  .strict();

const seatLayoutInputSchema = z
  .object({
    seats: z.array(seatSchema).min(1).max(120),
  })
  .strict()
  .superRefine((layout, context) => {
    const ids = new Set<string>();
    const labels = new Set<string>();

    layout.seats.forEach((seat, index) => {
      const normalizedId = seat.id.toLowerCase();
      const normalizedLabel = seat.label.toLowerCase();

      if (ids.has(normalizedId)) {
        context.addIssue({ code: "custom", path: ["seats", index, "id"], message: "Seat IDs must be unique" });
      }
      if (labels.has(normalizedLabel)) {
        context.addIssue({ code: "custom", path: ["seats", index, "label"], message: "Seat labels must be unique" });
      }
      ids.add(normalizedId);
      labels.add(normalizedLabel);
    });
  });

const amenitiesSchema = z
  .array(z.string().trim().min(2).max(40))
  .max(20)
  .refine(
    (items) => new Set(items.map((item) => item.toLowerCase())).size === items.length,
    "Amenities must not contain duplicates",
  );

const mutableBusStatusSchema = z.enum(["ACTIVE", "MAINTENANCE"]);

export const createOperatorBusSchema = z
  .object({
    registrationNumber: registrationNumberSchema,
    displayName: z.string().trim().min(1).max(80).optional(),
    vehicleType: z.enum(BUS_VEHICLE_TYPES),
    serviceType: z.enum(BUS_SERVICE_TYPES),
    amenities: amenitiesSchema.default([]),
    seatLayout: seatLayoutInputSchema,
    notes: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

export const updateOperatorBusSchema = z
  .object({
    registrationNumber: registrationNumberSchema.optional(),
    displayName: z.string().trim().min(1).max(80).optional(),
    vehicleType: z.enum(BUS_VEHICLE_TYPES).optional(),
    serviceType: z.enum(BUS_SERVICE_TYPES).optional(),
    amenities: amenitiesSchema.optional(),
    seatLayout: seatLayoutInputSchema.optional(),
    status: mutableBusStatusSchema.optional(),
    notes: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "At least one field must be provided");

export const listOperatorBusesQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    status: z.enum(BUS_STATUSES).optional(),
    vehicleType: z.enum(BUS_VEHICLE_TYPES).optional(),
    serviceType: z.enum(BUS_SERVICE_TYPES).optional(),
    q: z.string().trim().min(1).max(80).optional(),
  })
  .strict();

export const operatorBusParamsSchema = z
  .object({
    operatorId: z.string().regex(/^[a-fA-F0-9]{24}$/),
    busId: z.string().regex(/^[a-fA-F0-9]{24}$/),
  })
  .strict();

export type CreateOperatorBusInput = z.infer<typeof createOperatorBusSchema>;
export type UpdateOperatorBusInput = z.infer<typeof updateOperatorBusSchema>;
export type ListOperatorBusesQuery = z.infer<typeof listOperatorBusesQuerySchema>;
