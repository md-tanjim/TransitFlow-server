import { Router } from "express";

import type { Auth } from "../config/auth.js";
import {
  acceptOperatorInvitation,
  getPublicInvitation,
} from "../controllers/operator-invitation.controller.js";
import { requireAuth } from "../middlewares/auth.middleware.js";
import { validateBody, validateParams } from "../middlewares/validate.middleware.js";
import {
  acceptOperatorInvitationSchema,
  invitationTokenParamsSchema,
} from "../validations/operator-invitation.validation.js";

/**
 * Public invitation endpoints.
 *
 * `GET /:token` is unauthenticated — the token itself is the capability and only
 * non-sensitive metadata is returned. `POST /accept` requires a session and is
 * therefore authenticated per-route (no router-level auth guard, which would
 * also block the metadata lookup).
 */
export function createInvitationRouter(auth: Auth): Router {
  const router = Router();

  router.get(
    "/:token",
    validateParams(invitationTokenParamsSchema),
    getPublicInvitation,
  );

  router.post(
    "/accept",
    requireAuth(auth),
    validateBody(acceptOperatorInvitationSchema),
    acceptOperatorInvitation,
  );

  return router;
}
