import { z } from "zod";

/**
 * Validation for operator staff endpoints.
 *
 * Objects are strict so unexpected query keys are rejected rather than silently
 * ignored.
 */

/** GET /api/operators/:operatorId/staff — pagination only. */
export const listOperatorStaffQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

export type ListOperatorStaffQuery = z.infer<typeof listOperatorStaffQuerySchema>;
