import type { NextFunction, Request, Response } from "express";

import {
  approveOperatorApplication as approveOperatorApplicationService,
  getOperatorApplicationById,
  InvalidOperatorIdError,
  listOperatorApplications as listOperatorApplicationsService,
  OperatorApplicantNotPromotableError,
  OperatorApplicationNotFoundError,
  OperatorApplicationNotPendingError,
  rejectOperatorApplication as rejectOperatorApplicationService,
} from "../services/operator-admin.service.js";
import type {
  ListOperatorApplicationsQuery,
  OperatorIdParams,
  RejectOperatorApplicationInput,
} from "../validations/admin.operator.validation.js";

/**
 * Defensive auth check. The router already applies `requireAuth`, but never
 * trust that from inside a controller.
 */
function getAuthenticatedUserId(req: Request, res: Response): string | null {
  if (!req.auth) {
    res.status(401).json({ success: false, message: "Authentication required" });
    return null;
  }
  return req.auth.user.id;
}

/** Maps domain errors to HTTP responses; forwards everything else. */
export function handleAdminOperatorError(
  error: unknown,
  res: Response,
  next: NextFunction,
): void {
  if (error instanceof InvalidOperatorIdError) {
    res.status(400).json({ success: false, message: "Invalid operator id" });
    return;
  }

  if (error instanceof OperatorApplicationNotFoundError) {
    res.status(404).json({ success: false, message: "Operator application not found" });
    return;
  }

  if (error instanceof OperatorApplicationNotPendingError) {
    res.status(409).json({ success: false, message: "Operator application is not pending" });
    return;
  }

  if (error instanceof OperatorApplicantNotPromotableError) {
    res.status(409).json({
      success: false,
      message: "The applicant account is not eligible to own an operator",
    });
    return;
  }

  next(error);
}

/** GET /api/admin/operators */
export async function listOperatorApplications(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (getAuthenticatedUserId(req, res) === null) return;

    const query = req.validatedQuery as ListOperatorApplicationsQuery;
    const result = await listOperatorApplicationsService(query);

    res.status(200).json({ success: true, data: result });
  } catch (error) {
    handleAdminOperatorError(error, res, next);
  }
}

/** GET /api/admin/operators/:id */
export async function getOperatorApplication(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (getAuthenticatedUserId(req, res) === null) return;

    const { id } = req.validatedParams as OperatorIdParams;
    const application = await getOperatorApplicationById(id);

    res.status(200).json({ success: true, data: application });
  } catch (error) {
    handleAdminOperatorError(error, res, next);
  }
}

/** POST /api/admin/operators/:id/approve */
export async function approveOperatorApplication(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const adminUserId = getAuthenticatedUserId(req, res);
    if (adminUserId === null) return;

    const { id } = req.validatedParams as OperatorIdParams;
    const application = await approveOperatorApplicationService(id, adminUserId);

    res.status(200).json({
      success: true,
      message: "Operator application approved",
      data: application,
    });
  } catch (error) {
    handleAdminOperatorError(error, res, next);
  }
}

/** POST /api/admin/operators/:id/reject */
export async function rejectOperatorApplication(req: Request,res: Response,next: NextFunction,): Promise<void> {
  try {
    const adminUserId = getAuthenticatedUserId(req, res);
    if (adminUserId === null) return;

    const { id } = req.validatedParams as OperatorIdParams;
    const { rejectionReason } = req.body as RejectOperatorApplicationInput;
    const application = await rejectOperatorApplicationService(id,adminUserId,rejectionReason,);

    res.status(200).json({
      success: true,
      message: "Operator application rejected",
      data: application,
    });
  } catch (error) {
    handleAdminOperatorError(error, res, next);
  }
}
