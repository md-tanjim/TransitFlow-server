import { z } from "zod";

const objectIdSchema = z.string().regex(/^[a-fA-F0-9]{24}$/);

const routeStopSchema = z
  .object({
    locationId: objectIdSchema,
    sequence: z.number().int().min(1).max(100),
    arrivalOffsetMinutes: z.number().int().min(0).max(2880),
    departureOffsetMinutes: z.number().int().min(0).max(2880),
    boardingAllowed: z.boolean(),
    droppingAllowed: z.boolean(),
  })
  .strict()
  .refine((stop) => stop.departureOffsetMinutes >= stop.arrivalOffsetMinutes, {
    path: ["departureOffsetMinutes"],
    message: "Departure offset must not be earlier than arrival offset",
  });

const stopsSchema = z
  .array(routeStopSchema)
  .min(2)
  .max(100)
  .superRefine((stops, context) => {
    const locationIds = new Set<string>();
    stops.forEach((stop, index) => {
      const id = stop.locationId.toLowerCase();
      if (locationIds.has(id)) {
        context.addIssue({ code: "custom", path: [index, "locationId"], message: "A location can appear only once in a route" });
      }
      locationIds.add(id);
      if (stop.sequence !== index + 1) {
        context.addIssue({ code: "custom", path: [index, "sequence"], message: "Stop sequence must start at 1 and be contiguous" });
      }
    });
    if (stops.length > 0 && stops[0]?.arrivalOffsetMinutes !== 0) {
      context.addIssue({ code: "custom", path: [0, "arrivalOffsetMinutes"], message: "The first stop arrival offset must be 0" });
    }
    if (stops.length > 0 && !stops[0]?.boardingAllowed) {
      context.addIssue({ code: "custom", path: [0, "boardingAllowed"], message: "Passengers must be allowed to board at the origin" });
    }
    const destination = stops.at(-1);
    if (destination && !destination.droppingAllowed) {
      context.addIssue({ code: "custom", path: [stops.length - 1, "droppingAllowed"], message: "Passengers must be allowed to drop off at the destination" });
    }
    for (let index = 1; index < stops.length; index += 1) {
      const previous = stops[index - 1];
      const current = stops[index];
      if (previous && current && current.arrivalOffsetMinutes < previous.departureOffsetMinutes) {
        context.addIssue({ code: "custom", path: [index, "arrivalOffsetMinutes"], message: "A stop cannot arrive before the previous stop departs" });
      }
    }
  });

export const createOperatorRouteSchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    stops: stopsSchema,
    distanceKm: z.number().positive().max(5000).optional(),
    estimatedDurationMinutes: z.number().int().min(1).max(2880),
  })
  .strict()
  .refine((route) => {
    const finalStop = route.stops.at(-1);
    return Boolean(finalStop && finalStop.arrivalOffsetMinutes <= route.estimatedDurationMinutes);
  }, {
    path: ["estimatedDurationMinutes"],
    message: "Estimated duration must cover the destination arrival offset",
  });

export const updateOperatorRouteSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    stops: stopsSchema.optional(),
    distanceKm: z.number().positive().max(5000).optional(),
    estimatedDurationMinutes: z.number().int().min(1).max(2880).optional(),
    status: z.literal("ACTIVE").optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "At least one field must be provided");

export const listOperatorRoutesQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
    originLocationId: objectIdSchema.optional(),
    destinationLocationId: objectIdSchema.optional(),
    q: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

export const operatorRouteParamsSchema = z
  .object({
    operatorId: objectIdSchema,
    routeId: objectIdSchema,
  })
  .strict();

export type CreateOperatorRouteInput = z.infer<typeof createOperatorRouteSchema>;
export type UpdateOperatorRouteInput = z.infer<typeof updateOperatorRouteSchema>;
export type ListOperatorRoutesQuery = z.infer<typeof listOperatorRoutesQuerySchema>;
