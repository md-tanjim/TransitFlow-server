import { Router } from "express";

import type { Auth } from "../config/auth.js";
import {
  approveOperatorApplication,
  getOperatorApplication,
  listOperatorApplications,
  rejectOperatorApplication,
} from "../controllers/admin.operator.controller.js";
import { requireAuth } from "../middlewares/auth.middleware.js";
import { allowRoles } from "../middlewares/role.middleware.js";
import {
  validateBody,
  validateParams,
  validateQuery,
} from "../middlewares/validate.middleware.js";
import {
  listOperatorApplicationsQuerySchema,
  operatorIdParamsSchema,
  rejectOperatorApplicationSchema,
} from "../validations/admin.operator.validation.js";

export function createAdminOperatorRouter(auth: Auth): Router {
  const router = Router();

  // Only platform administrators may review operator applications.
  router.use(requireAuth(auth), allowRoles("PLATFORM_ADMIN"));

  router.get(
    "/",
    validateQuery(listOperatorApplicationsQuerySchema),
    listOperatorApplications,
  );

  router.get(
    "/:id",
    validateParams(operatorIdParamsSchema),
    getOperatorApplication,
  );

  router.post(
    "/:id/approve",
    validateParams(operatorIdParamsSchema),
    approveOperatorApplication,
  );

  router.post(
    "/:id/reject",
    validateParams(operatorIdParamsSchema),
    validateBody(rejectOperatorApplicationSchema),
    rejectOperatorApplication,
  );

  return router;
}
