import { z } from "zod";

import { LOCATION_TYPES } from "../types/location.js";

const slugSchema = z
  .string()
  .trim()
  .min(2)
  .max(80)
  .transform((value) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""))
  .refine((value) => value.length >= 2, "Slug must contain at least two letters or numbers");

const coordinatesSchema = z
  .object({
    longitude: z.number().min(-180).max(180),
    latitude: z.number().min(-90).max(90),
  })
  .strict();

const aliasesSchema = z
  .array(z.string().trim().min(1).max(80))
  .max(20)
  .refine((values) => new Set(values.map((value) => value.toLocaleLowerCase())).size === values.length,
    "Aliases must not contain duplicates");

export const createLocationSchema = z
  .object({
    slug: slugSchema,
    name: z.string().trim().min(2).max(100),
    nameBangla: z.string().trim().min(1).max(100).optional(),
    aliases: aliasesSchema.default([]),
    type: z.enum(LOCATION_TYPES),
    city: z.string().trim().min(2).max(80),
    district: z.string().trim().min(2).max(80),
    division: z.string().trim().min(2).max(80),
    address: z.string().trim().min(1).max(250).optional(),
    coordinates: coordinatesSchema.optional(),
  })
  .strict();

export const updateLocationSchema = z
  .object({
    slug: slugSchema.optional(),
    name: z.string().trim().min(2).max(100).optional(),
    nameBangla: z.string().trim().min(1).max(100).optional(),
    aliases: aliasesSchema.optional(),
    type: z.enum(LOCATION_TYPES).optional(),
    city: z.string().trim().min(2).max(80).optional(),
    district: z.string().trim().min(2).max(80).optional(),
    division: z.string().trim().min(2).max(80).optional(),
    address: z.string().trim().min(1).max(250).optional(),
    coordinates: coordinatesSchema.optional(),
    status: z.literal("ACTIVE").optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "At least one field must be provided");

export const listLocationsQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(100).optional(),
    city: z.string().trim().min(1).max(80).optional(),
    district: z.string().trim().min(1).max(80).optional(),
    division: z.string().trim().min(1).max(80).optional(),
    type: z.enum(LOCATION_TYPES).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

export const locationParamsSchema = z
  .object({ locationId: z.string().regex(/^[a-fA-F0-9]{24}$/) })
  .strict();

export type CreateLocationInput = z.infer<typeof createLocationSchema>;
export type UpdateLocationInput = z.infer<typeof updateLocationSchema>;
export type ListLocationsQuery = z.infer<typeof listLocationsQuerySchema>;
