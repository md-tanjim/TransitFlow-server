import { z } from "zod";

import { OPERATOR_STATUSES } from "../types/operator.js";

/**
 * Validation for admin operator-application review endpoints.
 *
 * Objects are strict so unexpected query/body/param keys are rejected rather
 * than silently ignored.
 */

/** GET /api/admin/operators — pagination + status filter. */
export const listOperatorApplicationsQuerySchema = z
  .object({
    status: z.enum(OPERATOR_STATUSES).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

export type ListOperatorApplicationsQuery = z.infer<
  typeof listOperatorApplicationsQuerySchema
>;

/** POST /api/admin/operators/:id/reject — required rejection reason. */
export const rejectOperatorApplicationSchema = z
  .object({
    rejectionReason: z.string().trim().min(1).max(500),
  })
  .strict();

export type RejectOperatorApplicationInput = z.infer<
  typeof rejectOperatorApplicationSchema
>;

const OBJECT_ID_PATTERN = /^[a-fA-F0-9]{24}$/;

/** Route param for admin endpoints targeting a single application. */
export const operatorIdParamsSchema = z
  .object({
    id: z
      .string()
      .regex(OBJECT_ID_PATTERN, "must be a 24-character hexadecimal MongoDB ObjectId"),
  })
  .strict();

export type OperatorIdParams = z.infer<typeof operatorIdParamsSchema>;
