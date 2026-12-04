import { Router } from "express";

import type { Auth } from "../config/auth.js";
import {
  listOperatorStaff,
  removeOperatorStaff,
} from "../controllers/operator-staff.controller.js";
import { requireAuth } from "../middlewares/auth.middleware.js";
import { allowRoles } from "../middlewares/role.middleware.js";
import { validateParams, validateQuery } from "../middlewares/validate.middleware.js";
import { staffUserIdParamsSchema } from "../validations/operator-invitation.validation.js";
import { listOperatorStaffQuerySchema } from "../validations/operator-staff.validation.js";

export function createOperatorStaffRouter(auth: Auth): Router {
  const router = Router();

  // Only operator owners manage their staff; operator scope is read from the
  // session inside the controller, never from request parameters.
  router.use(requireAuth(auth), allowRoles("OPERATOR_OWNER"));

  router.get("/", validateQuery(listOperatorStaffQuerySchema), listOperatorStaff);

  router.delete(
    "/:userId",
    validateParams(staffUserIdParamsSchema),
    removeOperatorStaff,
  );

  return router;
}
