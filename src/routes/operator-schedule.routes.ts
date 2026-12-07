import { Router } from "express";

import type { Auth } from "../config/auth.js";
import {
  createScheduleTemplate,
  generateScheduleTemplateTrips,
  getScheduleTemplate,
  listScheduleTemplates,
  pauseScheduleTemplate,
  updateScheduleTemplate,
} from "../controllers/operator-schedule.controller.js";
import { requireAuth } from "../middlewares/auth.middleware.js";
import { requireOperatorMembership } from "../middlewares/operator-membership.middleware.js";
import { requireOperatorPermission } from "../middlewares/operator-permission.middleware.js";
import { validateBody, validateParams, validateQuery } from "../middlewares/validate.middleware.js";
import { operatorIdParamsSchema } from "../validations/operator-membership.validation.js";
import {
  createScheduleTemplateSchema,
  generateTemplateTripsSchema,
  listScheduleTemplatesQuerySchema,
  scheduleTemplateParamsSchema,
  updateScheduleTemplateSchema,
} from "../validations/operator-schedule.validation.js";

const OPERATOR_ROLES = ["OPERATOR_OWNER", "OPERATOR_MANAGER", "COUNTER_AGENT"] as const;

export function createOperatorScheduleRouter(auth: Auth): Router {
  const router = Router({ mergeParams: true });

  router.use(
    requireAuth(auth),
    requireOperatorMembership(...OPERATOR_ROLES),
    validateParams(operatorIdParamsSchema),
  );

  router.get(
    "/",
    requireOperatorPermission("schedule:read"),
    validateQuery(listScheduleTemplatesQuerySchema),
    listScheduleTemplates,
  );

  router.post(
    "/",
    requireOperatorPermission("schedule:create"),
    validateBody(createScheduleTemplateSchema),
    createScheduleTemplate,
  );

  router.get(
    "/:templateId",
    requireOperatorPermission("schedule:read"),
    validateParams(scheduleTemplateParamsSchema),
    getScheduleTemplate,
  );

  router.patch(
    "/:templateId",
    requireOperatorPermission("schedule:update"),
    validateParams(scheduleTemplateParamsSchema),
    validateBody(updateScheduleTemplateSchema),
    updateScheduleTemplate,
  );

  router.post(
    "/:templateId/pause",
    requireOperatorPermission("schedule:pause"),
    validateParams(scheduleTemplateParamsSchema),
    pauseScheduleTemplate,
  );

  router.post(
    "/:templateId/generate",
    requireOperatorPermission("schedule:generate"),
    validateParams(scheduleTemplateParamsSchema),
    validateBody(generateTemplateTripsSchema),
    generateScheduleTemplateTrips,
  );

  return router;
}
