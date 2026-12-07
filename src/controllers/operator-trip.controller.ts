import type { NextFunction, Request, Response } from "express";

import {
  cancelOperatorTrip as cancelOperatorTripService,
  createOperatorTrip as createOperatorTripService,
  getOperatorTrip as getOperatorTripService,
  listOperatorTrips as listOperatorTripsService,
  OperatorTripNotFoundError,
  OperatorTripStatusConflictError,
  TripBusScheduleConflictError,
  TripReferenceUnavailableError,
  TripServiceDateMismatchError,
  updateOperatorTrip as updateOperatorTripService,
} from "../services/operator-trip.service.js";
import { getOperatorContext } from "../utils/operator-context.js";
import type {
  CancelOperatorTripInput,
  CreateOperatorTripInput,
  ListOperatorTripsQuery,
  UpdateOperatorTripInput,
} from "../validations/operator-trip.validation.js";

function handleTripError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof OperatorTripNotFoundError) {
    res.status(404).json({ success: false, message: error.message });
    return;
  }
  if (error instanceof OperatorTripStatusConflictError || error instanceof TripBusScheduleConflictError) {
    res.status(409).json({ success: false, message: error.message });
    return;
  }
  if (error instanceof TripReferenceUnavailableError) {
    res.status(422).json({ success: false, message: error.message });
    return;
  }
  if (error instanceof TripServiceDateMismatchError) {
    res.status(400).json({ success: false, message: error.message });
    return;
  }
  next(error);
}

export async function listOperatorTrips(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;
    const query = req.validatedQuery as ListOperatorTripsQuery;
    const result = await listOperatorTripsService(context.operatorId, query);
    res.status(200).json({ success: true, data: result });
  } catch (error) {
    handleTripError(error, res, next);
  }
}

export async function createOperatorTrip(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;
    const result = await createOperatorTripService(
      context.operatorId,
      context.userId,
      req.body as CreateOperatorTripInput,
    );
    res.status(201).json({ success: true, message: "Trip created", data: result });
  } catch (error) {
    handleTripError(error, res, next);
  }
}

export async function getOperatorTrip(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;
    const { tripId } = req.validatedParams as { operatorId: string; tripId: string };
    const result = await getOperatorTripService(context.operatorId, tripId);
    res.status(200).json({ success: true, data: result });
  } catch (error) {
    handleTripError(error, res, next);
  }
}

export async function updateOperatorTrip(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;
    const { tripId } = req.validatedParams as { operatorId: string; tripId: string };
    const result = await updateOperatorTripService(
      context.operatorId,
      tripId,
      req.body as UpdateOperatorTripInput,
    );
    res.status(200).json({ success: true, message: "Trip marked as completed", data: result });
  } catch (error) {
    handleTripError(error, res, next);
  }
}

export async function cancelOperatorTrip(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;
    const { tripId } = req.validatedParams as { operatorId: string; tripId: string };
    const result = await cancelOperatorTripService(
      context.operatorId,
      tripId,
      req.body as CancelOperatorTripInput,
    );
    res.status(200).json({ success: true, message: "Trip cancelled", data: result });
  } catch (error) {
    handleTripError(error, res, next);
  }
}
