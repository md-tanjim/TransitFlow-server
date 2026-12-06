import { Router } from "express";

import type { Auth } from "../config/auth.js";
import {
  createOperatorBus,
  deactivateOperatorBus,
  getOperatorBus,
  listOperatorBuses,
  updateOperatorBus,
} from "../controllers/operator-bus.controller.js";
import { requireAuth } from "../middlewares/auth.middleware.js";
import { requireOperatorMembership } from "../middlewares/operator-membership.middleware.js";
import { requireOperatorPermission } from "../middlewares/operator-permission.middleware.js";
import { validateBody, validateParams, validateQuery } from "../middlewares/validate.middleware.js";
import {
  createOperatorBusSchema,
  listOperatorBusesQuerySchema,
  operatorBusParamsSchema,
  updateOperatorBusSchema,
} from "../validations/operator-bus.validation.js";
import { operatorIdParamsSchema } from "../validations/operator-membership.validation.js";

const OPERATOR_ROLES = ["OPERATOR_OWNER", "OPERATOR_MANAGER", "COUNTER_AGENT"] as const;

export function createOperatorBusRouter(auth: Auth): Router {
  const router = Router({ mergeParams: true });

  router.use(
    requireAuth(auth),
    requireOperatorMembership(...OPERATOR_ROLES),
    validateParams(operatorIdParamsSchema),
  );

  router.get(
    "/",
    requireOperatorPermission("bus:read"),
    validateQuery(listOperatorBusesQuerySchema),
    listOperatorBuses,
  );

  router.post(
    "/",
    requireOperatorPermission("bus:create"),
    validateBody(createOperatorBusSchema),
    createOperatorBus,
  );

  router.get(
    "/:busId",
    requireOperatorPermission("bus:read"),
    validateParams(operatorBusParamsSchema),
    getOperatorBus,
  );

  router.patch(
    "/:busId",
    requireOperatorPermission("bus:update"),
    validateParams(operatorBusParamsSchema),
    validateBody(updateOperatorBusSchema),
    updateOperatorBus,
  );

  router.post(
    "/:busId/deactivate",
    requireOperatorPermission("bus:deactivate"),
    validateParams(operatorBusParamsSchema),
    deactivateOperatorBus,
  );

  return router;
}
