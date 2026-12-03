import { Router } from "express";

import type { Auth } from "../config/auth.js";
import {
  createOperatorInvitation,
  getOperatorInvitation,
  listOperatorInvitations,
  revokeOperatorInvitation,
} from "../controllers/operator-invitation.controller.js";
import { requireAuth } from "../middlewares/auth.middleware.js";
import { allowRoles } from "../middlewares/role.middleware.js";
import {
  validateBody,
  validateParams,
  validateQuery,
} from "../middlewares/validate.middleware.js";
import {
  createOperatorInvitationSchema,
  listOperatorInvitationsQuerySchema,
  operatorInvitationIdParamsSchema,
} from "../validations/operator-invitation.validation.js";

export function createOperatorInvitationRouter(auth: Auth): Router {
  const router = Router();

  // Only operator owners manage their staff invitations.
  router.use(requireAuth(auth), allowRoles("OPERATOR_OWNER"));

  router.post(
    "/",
    validateBody(createOperatorInvitationSchema),
    createOperatorInvitation,
  );

  router.get(
    "/",
    validateQuery(listOperatorInvitationsQuerySchema),
    listOperatorInvitations,
  );

  router.get(
    "/:id",
    validateParams(operatorInvitationIdParamsSchema),
    getOperatorInvitation,
  );

  router.post(
    "/:id/revoke",
    validateParams(operatorInvitationIdParamsSchema),
    revokeOperatorInvitation,
  );

  return router;
}
