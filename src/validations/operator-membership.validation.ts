import { z } from "zod";

import { OBJECT_ID_PATTERN } from "../utils/identifiers.js";

const objectIdSchema = z.string().regex(
  OBJECT_ID_PATTERN,
  "must be a 24-character hexadecimal MongoDB ObjectId",
);

export const operatorIdParamsSchema = z.object({
  operatorId: objectIdSchema,
}).strict();

export const operatorStaffParamsSchema = z.object({
  operatorId: objectIdSchema,
  userId: objectIdSchema,
}).strict();

export const operatorInvitationParamsSchema = z.object({
  operatorId: objectIdSchema,
  id: objectIdSchema,
}).strict();

export type OperatorIdParams = z.infer<typeof operatorIdParamsSchema>;
export type OperatorStaffParams = z.infer<typeof operatorStaffParamsSchema>;
export type OperatorInvitationParams = z.infer<typeof operatorInvitationParamsSchema>;
