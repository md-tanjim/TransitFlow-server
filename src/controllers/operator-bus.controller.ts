import type { NextFunction, Request, Response } from "express";

import {
  createOperatorBus as createOperatorBusService,
  deactivateOperatorBus as deactivateOperatorBusService,
  getOperatorBus as getOperatorBusService,
  listOperatorBuses as listOperatorBusesService,
  OperatorBusNotFoundError,
  OperatorBusRegistrationConflictError,
  OperatorBusStatusConflictError,
  updateOperatorBus as updateOperatorBusService,
} from "../services/operator-bus.service.js";
import { getOperatorContext } from "../utils/operator-context.js";
import type {
  CreateOperatorBusInput,
  ListOperatorBusesQuery,
  UpdateOperatorBusInput,
} from "../validations/operator-bus.validation.js";

function handleOperatorBusError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof OperatorBusNotFoundError) {
    res.status(404).json({ success: false, message: error.message });
    return;
  }
  if (error instanceof OperatorBusRegistrationConflictError || error instanceof OperatorBusStatusConflictError) {
    res.status(409).json({ success: false, message: error.message });
    return;
  }
  next(error);
}

/** GET /api/operators/:operatorId/buses */
export async function listOperatorBuses(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;

    const query = req.validatedQuery as ListOperatorBusesQuery;
    const result = await listOperatorBusesService(context.operatorId, query);
    res.status(200).json({ success: true, data: result });
  } catch (error) {
    handleOperatorBusError(error, res, next);
  }
}

/** POST /api/operators/:operatorId/buses */
export async function createOperatorBus(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;

    const input = req.body as CreateOperatorBusInput;
    const bus = await createOperatorBusService(context.operatorId, context.userId, input);
    res.status(201).json({ success: true, message: "Bus created", data: bus });
  } catch (error) {
    handleOperatorBusError(error, res, next);
  }
}

/** GET /api/operators/:operatorId/buses/:busId */
export async function getOperatorBus(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;

    const { busId } = req.validatedParams as { operatorId: string; busId: string };
    const bus = await getOperatorBusService(context.operatorId, busId);
    res.status(200).json({ success: true, data: bus });
  } catch (error) {
    handleOperatorBusError(error, res, next);
  }
}

/** PATCH /api/operators/:operatorId/buses/:busId */
export async function updateOperatorBus(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;

    const { busId } = req.validatedParams as { operatorId: string; busId: string };
    const input = req.body as UpdateOperatorBusInput;
    const bus = await updateOperatorBusService(context.operatorId, busId, input);
    res.status(200).json({ success: true, message: "Bus updated", data: bus });
  } catch (error) {
    handleOperatorBusError(error, res, next);
  }
}

/** POST /api/operators/:operatorId/buses/:busId/deactivate */
export async function deactivateOperatorBus(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;

    const { busId } = req.validatedParams as { operatorId: string; busId: string };
    const bus = await deactivateOperatorBusService(context.operatorId, busId);
    res.status(200).json({ success: true, message: "Bus deactivated", data: bus });
  } catch (error) {
    handleOperatorBusError(error, res, next);
  }
}
