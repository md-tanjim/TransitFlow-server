import { Router } from "express";

import type { Auth } from "../config/auth.js";
import {
  listOperatorStaff,
  removeOperatorStaff,
} from "../controllers/operator-staff.controller.js";
import { requireAuth } from "../middlewares/auth.middleware.js";
import { requireOperatorMembership } from "../middlewares/operator-membership.middleware.js";
import { validateParams, validateQuery } from "../middlewares/validate.middleware.js";
import {
  operatorIdParamsSchema,
  operatorStaffParamsSchema,
} from "../validations/operator-membership.validation.js";
import { listOperatorStaffQuerySchema } from "../validations/operator-staff.validation.js";

export function createOperatorStaffRouter(auth: Auth): Router {
  const router = Router({ mergeParams: true });

  // The owner role is resolved from this user's ACTIVE membership in this URL's operator.
  router.use(
    requireAuth(auth),
    requireOperatorMembership("OPERATOR_OWNER"),
  );

  router.get(
    "/",
    validateParams(operatorIdParamsSchema),
    validateQuery(listOperatorStaffQuerySchema),
    listOperatorStaff,
  );

  router.delete(
    "/:userId",
    validateParams(operatorStaffParamsSchema),
    removeOperatorStaff,
  );

  return router;
}
