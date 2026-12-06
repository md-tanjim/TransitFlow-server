import type { NextFunction, Request, Response } from "express";

import {
  createLocation as createLocationService,
  deactivateLocation as deactivateLocationService,
  listLocations as listLocationsService,
  LocationInUseError,
  LocationNotFoundError,
  LocationSlugConflictError,
  LocationStatusConflictError,
  updateLocation as updateLocationService,
} from "../services/location.service.js";
import type { CreateLocationInput, ListLocationsQuery, UpdateLocationInput } from "../validations/location.validation.js";

function handleLocationError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof LocationNotFoundError) {
    res.status(404).json({ success: false, message: error.message });
    return;
  }
  if (error instanceof LocationSlugConflictError || error instanceof LocationInUseError || error instanceof LocationStatusConflictError) {
    res.status(409).json({ success: false, message: error.message });
    return;
  }
  next(error);
}

/** GET /api/locations — active shared location catalogue. */
export async function listLocations(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const query = req.validatedQuery as ListLocationsQuery;
    const result = await listLocationsService(query);
    res.status(200).json({ success: true, data: result });
  } catch (error) {
    handleLocationError(error, res, next);
  }
}

/** POST /api/admin/locations */
export async function createLocation(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const location = await createLocationService(req.body as CreateLocationInput);
    res.status(201).json({ success: true, message: "Location created", data: location });
  } catch (error) {
    handleLocationError(error, res, next);
  }
}

/** PATCH /api/admin/locations/:locationId */
export async function updateLocation(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { locationId } = req.validatedParams as { locationId: string };
    const location = await updateLocationService(locationId, req.body as UpdateLocationInput);
    res.status(200).json({ success: true, message: "Location updated", data: location });
  } catch (error) {
    handleLocationError(error, res, next);
  }
}

/** POST /api/admin/locations/:locationId/deactivate */
export async function deactivateLocation(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { locationId } = req.validatedParams as { locationId: string };
    const location = await deactivateLocationService(locationId);
    res.status(200).json({ success: true, message: "Location deactivated", data: location });
  } catch (error) {
    handleLocationError(error, res, next);
  }
}
