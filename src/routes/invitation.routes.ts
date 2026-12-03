import { Router } from "express";

import { getPublicInvitation } from "../controllers/operator-invitation.controller.js";
import { validateParams } from "../middlewares/validate.middleware.js";
import { invitationTokenParamsSchema } from "../validations/operator-invitation.validation.js";

/**
 * Public invitation endpoints. No authentication: the token itself is the
 * capability, and only non-sensitive metadata is returned.
 */
export function createInvitationRouter(): Router {
  const router = Router();

  router.get(
    "/:token",
    validateParams(invitationTokenParamsSchema),
    getPublicInvitation,
  );

  return router;
}
