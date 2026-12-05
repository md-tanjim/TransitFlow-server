import { z } from "zod";

import {
  OPERATOR_INVITATION_ROLES,
  OPERATOR_INVITATION_STATUSES,
} from "../types/operator-invitation.js";
import { INVITATION_TOKEN_LENGTH } from "../utils/token.js";
import { OBJECT_ID_PATTERN } from "../utils/identifiers.js";

/**
 * Validation for operator staff invitations.
 *
 * Objects are strict so unexpected query/body/param keys are rejected rather
 * than silently ignored.
 */

/** POST /api/operators/:operatorId/invitations — create an invitation. */
export const createOperatorInvitationSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254),
    role: z.enum(OPERATOR_INVITATION_ROLES),
  })
  .strict();

export type CreateOperatorInvitationInput = z.infer<
  typeof createOperatorInvitationSchema
>;

/** GET /api/operators/:operatorId/invitations — pagination + status filter. */
export const listOperatorInvitationsQuerySchema = z
  .object({
    status: z.enum(OPERATOR_INVITATION_STATUSES).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

export type ListOperatorInvitationsQuery = z.infer<
  typeof listOperatorInvitationsQuerySchema
>;

/** Route param for owner endpoints targeting a single invitation. */
export const operatorInvitationIdParamsSchema = z
  .object({
    id: z
      .string()
      .regex(OBJECT_ID_PATTERN, "must be a 24-character hexadecimal MongoDB ObjectId"),
  })
  .strict();

export type OperatorInvitationIdParams = z.infer<
  typeof operatorInvitationIdParamsSchema
>;

/** Route param for staff endpoints targeting a user. */
export const staffUserIdParamsSchema = z
  .object({
    userId: z
      .string()
      .regex(OBJECT_ID_PATTERN, "must be a 24-character hexadecimal MongoDB ObjectId"),
  })
  .strict();

export type StaffUserIdParams = z.infer<typeof staffUserIdParamsSchema>;

/**
 * Route param for the public token endpoints.
 * A 32-byte token is always exactly 43 base64url characters.
 */
export const invitationTokenParamsSchema = z
  .object({
    token: z
      .string()
      .length(INVITATION_TOKEN_LENGTH, `must be a ${INVITATION_TOKEN_LENGTH}-character base64url token`)
      .regex(/^[A-Za-z0-9_-]+$/, "must be base64url-encoded"),
  })
  .strict();

export type InvitationTokenParams = z.infer<typeof invitationTokenParamsSchema>;

/**
 * POST /api/invitations/accept.
 *
 * Only the token is accepted — user id, email, role and operatorId are always
 * derived server-side from the authenticated session and the stored invitation.
 */
export const acceptOperatorInvitationSchema = z
  .object({
    token: z
      .string()
      .length(INVITATION_TOKEN_LENGTH, `must be a ${INVITATION_TOKEN_LENGTH}-character base64url token`)
      .regex(/^[A-Za-z0-9_-]+$/, "must be base64url-encoded"),
  })
  .strict();

export type AcceptOperatorInvitationInput = z.infer<
  typeof acceptOperatorInvitationSchema
>;
