import { Router } from "express";

import type { Auth } from "../config/auth.js";
import {
  cancelOperatorTrip,
  createOperatorTrip,
  getOperatorTrip,
  listOperatorTrips,
  updateOperatorTrip,
} from "../controllers/operator-trip.controller.js";
import { requireAuth } from "../middlewares/auth.middleware.js";
import { requireOperatorMembership } from "../middlewares/operator-membership.middleware.js";
import { requireOperatorPermission } from "../middlewares/operator-permission.middleware.js";
import { validateBody, validateParams, validateQuery } from "../middlewares/validate.middleware.js";
import { operatorIdParamsSchema } from "../validations/operator-membership.validation.js";
import {
  cancelOperatorTripSchema,
  createOperatorTripSchema,
  listOperatorTripsQuerySchema,
  operatorTripParamsSchema,
  updateOperatorTripSchema,
} from "../validations/operator-trip.validation.js";

const OPERATOR_ROLES = ["OPERATOR_OWNER", "OPERATOR_MANAGER", "COUNTER_AGENT"] as const;

export function createOperatorTripRouter(auth: Auth): Router {
  const router = Router({ mergeParams: true });

  router.use(
    requireAuth(auth),
    requireOperatorMembership(...OPERATOR_ROLES),
    validateParams(operatorIdParamsSchema),
  );

  router.get(
    "/",
    requireOperatorPermission("trip:read"),
    validateQuery(listOperatorTripsQuerySchema),
    listOperatorTrips,
  );

  router.post(
    "/",
    requireOperatorPermission("trip:create"),
    validateBody(createOperatorTripSchema),
    createOperatorTrip,
  );

  router.get(
    "/:tripId",
    requireOperatorPermission("trip:read"),
    validateParams(operatorTripParamsSchema),
    getOperatorTrip,
  );

  router.patch(
    "/:tripId",
    requireOperatorPermission("trip:update"),
    validateParams(operatorTripParamsSchema),
    validateBody(updateOperatorTripSchema),
    updateOperatorTrip,
  );

  router.post(
    "/:tripId/cancel",
    requireOperatorPermission("trip:cancel"),
    validateParams(operatorTripParamsSchema),
    validateBody(cancelOperatorTripSchema),
    cancelOperatorTrip,
  );

  return router;
}
