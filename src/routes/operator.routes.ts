import { Router } from "express";

import type { Auth } from "../config/auth.js";
import {
  getMyOperatorApplication,
  submitOperatorApplication,
} from "../controllers/operator.controller.js";
import { requireAuth } from "../middlewares/auth.middleware.js";
import { allowRoles } from "../middlewares/role.middleware.js";
import { validateBody } from "../middlewares/validate.middleware.js";
import { registerOperatorSchema } from "../validations/operator.validation.js";

export function createOperatorRouter(auth: Auth): Router {
  const router = Router();

  // Only authenticated passengers can submit an operator application.
  router.post(
    "/apply",
    requireAuth(auth),
    allowRoles("PASSENGER"),
    validateBody(registerOperatorSchema),
    submitOperatorApplication,
  );

  // Operator ownership is a company membership, not a global account role.
  router.get(
    "/my-application",
    requireAuth(auth),
    allowRoles("PASSENGER"),
    getMyOperatorApplication,
  );

  return router;
}
