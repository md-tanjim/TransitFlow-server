import { Router } from "express";

import type { Auth } from "../config/auth.js";
import { createOperatorRoute, deactivateOperatorRoute, getOperatorRoute, listOperatorRoutes, updateOperatorRoute } from "../controllers/operator-route.controller.js";
import { requireAuth } from "../middlewares/auth.middleware.js";
import { requireOperatorMembership } from "../middlewares/operator-membership.middleware.js";
import { requireOperatorPermission } from "../middlewares/operator-permission.middleware.js";
import { validateBody, validateParams, validateQuery } from "../middlewares/validate.middleware.js";
import { operatorIdParamsSchema } from "../validations/operator-membership.validation.js";
import { createOperatorRouteSchema, listOperatorRoutesQuerySchema, operatorRouteParamsSchema, updateOperatorRouteSchema } from "../validations/operator-route.validation.js";

const OPERATOR_ROLES = ["OPERATOR_OWNER", "OPERATOR_MANAGER", "COUNTER_AGENT"] as const;

export function createOperatorRouteRouter(auth: Auth): Router {
  const router = Router({ mergeParams: true });
  router.use(requireAuth(auth), requireOperatorMembership(...OPERATOR_ROLES), validateParams(operatorIdParamsSchema));

  router.get("/", requireOperatorPermission("route:read"), validateQuery(listOperatorRoutesQuerySchema), listOperatorRoutes);
  router.post("/", requireOperatorPermission("route:create"), validateBody(createOperatorRouteSchema), createOperatorRoute);
  router.get("/:routeId", requireOperatorPermission("route:read"), validateParams(operatorRouteParamsSchema), getOperatorRoute);
  router.patch("/:routeId", requireOperatorPermission("route:update"), validateParams(operatorRouteParamsSchema), validateBody(updateOperatorRouteSchema), updateOperatorRoute);
  router.post("/:routeId/deactivate", requireOperatorPermission("route:deactivate"), validateParams(operatorRouteParamsSchema), deactivateOperatorRoute);

  return router;
}
