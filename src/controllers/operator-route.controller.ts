import type { NextFunction, Request, Response } from "express";

import {
  createOperatorRoute as createOperatorRouteService,
  deactivateOperatorRoute as deactivateOperatorRouteService,
  getOperatorRoute as getOperatorRouteService,
  listOperatorRoutes as listOperatorRoutesService,
  OperatorRouteLocationInactiveError,
  OperatorRouteLocationNotFoundError,
  OperatorRouteNotFoundError,
  OperatorRouteStatusConflictError,
  OperatorRouteTimingError,
  updateOperatorRoute as updateOperatorRouteService,
} from "../services/operator-route.service.js";
import { getOperatorContext } from "../utils/operator-context.js";
import type { CreateOperatorRouteInput, ListOperatorRoutesQuery, UpdateOperatorRouteInput } from "../validations/operator-route.validation.js";

function handleOperatorRouteError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof OperatorRouteNotFoundError) {
    res.status(404).json({ success: false, message: error.message });
    return;
  }
  if (error instanceof OperatorRouteStatusConflictError) {
    res.status(409).json({ success: false, message: error.message });
    return;
  }
  if (error instanceof OperatorRouteLocationNotFoundError || error instanceof OperatorRouteLocationInactiveError) {
    res.status(422).json({ success: false, message: error.message });
    return;
  }
  if (error instanceof OperatorRouteTimingError) {
    res.status(400).json({ success: false, message: error.message });
    return;
  }
  next(error);
}

/** GET /api/operators/:operatorId/routes */
export async function listOperatorRoutes(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;
    const query = req.validatedQuery as ListOperatorRoutesQuery;
    const routes = await listOperatorRoutesService(context.operatorId, query);
    res.status(200).json({ success: true, data: routes });
  } catch (error) {
    handleOperatorRouteError(error, res, next);
  }
}

/** POST /api/operators/:operatorId/routes */
export async function createOperatorRoute(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;
    const route = await createOperatorRouteService(context.operatorId, context.userId, req.body as CreateOperatorRouteInput);
    res.status(201).json({ success: true, message: "Route created", data: route });
  } catch (error) {
    handleOperatorRouteError(error, res, next);
  }
}

/** GET /api/operators/:operatorId/routes/:routeId */
export async function getOperatorRoute(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;
    const { routeId } = req.validatedParams as { operatorId: string; routeId: string };
    const route = await getOperatorRouteService(context.operatorId, routeId);
    res.status(200).json({ success: true, data: route });
  } catch (error) {
    handleOperatorRouteError(error, res, next);
  }
}

/** PATCH /api/operators/:operatorId/routes/:routeId */
export async function updateOperatorRoute(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;
    const { routeId } = req.validatedParams as { operatorId: string; routeId: string };
    const route = await updateOperatorRouteService(context.operatorId, routeId, req.body as UpdateOperatorRouteInput);
    res.status(200).json({ success: true, message: "Route updated", data: route });
  } catch (error) {
    handleOperatorRouteError(error, res, next);
  }
}

/** POST /api/operators/:operatorId/routes/:routeId/deactivate */
export async function deactivateOperatorRoute(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;
    const { routeId } = req.validatedParams as { operatorId: string; routeId: string };
    const route = await deactivateOperatorRouteService(context.operatorId, routeId);
    res.status(200).json({ success: true, message: "Route deactivated", data: route });
  } catch (error) {
    handleOperatorRouteError(error, res, next);
  }
}
