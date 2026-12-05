import { Router } from "express";

import type { Auth } from "../config/auth.js";
import {
  createOperatorInvitation,
  getOperatorInvitation,
  listOperatorInvitations,
  revokeOperatorInvitation,
} from "../controllers/operator-invitation.controller.js";
import { requireAuth } from "../middlewares/auth.middleware.js";
import { requireOperatorMembership } from "../middlewares/operator-membership.middleware.js";
import {
  validateBody,
  validateParams,
  validateQuery,
} from "../middlewares/validate.middleware.js";
import {
  createOperatorInvitationSchema,
  listOperatorInvitationsQuerySchema,
} from "../validations/operator-invitation.validation.js";
import {
  operatorIdParamsSchema,
  operatorInvitationParamsSchema,
} from "../validations/operator-membership.validation.js";

export function createOperatorInvitationRouter(auth: Auth): Router {
  const router = Router({ mergeParams: true });

  // Only an ACTIVE OPERATOR_OWNER membership can manage company invitations.
  router.use(
    requireAuth(auth),
    requireOperatorMembership("OPERATOR_OWNER"),
  );

  router.post(
    "/",
    validateParams(operatorIdParamsSchema),
    validateBody(createOperatorInvitationSchema),
    createOperatorInvitation,
  );

  router.get(
    "/",
    validateParams(operatorIdParamsSchema),
    validateQuery(listOperatorInvitationsQuerySchema),
    listOperatorInvitations,
  );

  router.get(
    "/:id",
    validateParams(operatorInvitationParamsSchema),
    getOperatorInvitation,
  );

  router.post(
    "/:id/revoke",
    validateParams(operatorInvitationParamsSchema),
    revokeOperatorInvitation,
  );

  return router;
}
