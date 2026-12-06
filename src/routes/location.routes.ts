import { Router } from "express";

import type { Auth } from "../config/auth.js";
import { createLocation, deactivateLocation, listLocations, updateLocation } from "../controllers/location.controller.js";
import { requireAuth } from "../middlewares/auth.middleware.js";
import { allowRoles } from "../middlewares/role.middleware.js";
import { validateBody, validateParams, validateQuery } from "../middlewares/validate.middleware.js";
import { createLocationSchema, listLocationsQuerySchema, locationParamsSchema, updateLocationSchema } from "../validations/location.validation.js";

export function createLocationRouter(auth: Auth): Router {
  const router = Router();

  router.get("/locations", validateQuery(listLocationsQuerySchema), listLocations);

  const adminRouter = Router();
  adminRouter.use(requireAuth(auth), allowRoles("PLATFORM_ADMIN"));
  adminRouter.post("/", validateBody(createLocationSchema), createLocation);
  adminRouter.patch("/:locationId", validateParams(locationParamsSchema), validateBody(updateLocationSchema), updateLocation);
  adminRouter.post("/:locationId/deactivate", validateParams(locationParamsSchema), deactivateLocation);

  router.use("/admin/locations", adminRouter);
  return router;
}
