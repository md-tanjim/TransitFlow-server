import type { NextFunction, Request, Response } from "express";

import {
  InvalidStaffUserIdError,
  listOperatorStaff as listOperatorStaffService,
  OperatorStaffMemberNotFoundError,
  OperatorStaffNotRemovableError,
  OperatorStaffOperatorNotFoundError,
  OperatorStaffOwnerMismatchError,
  OperatorStaffOwnerRemovalError,
  OperatorStaffRemovalConflictError,
  removeOperatorStaff as removeOperatorStaffService,
} from "../services/operator-staff.service.js";
import { getOperatorContext } from "../utils/operator-context.js";
import type { ListOperatorStaffQuery } from "../validations/operator-staff.validation.js";

/** Maps staff domain errors to HTTP responses; forwards everything else. */
export function handleStaffError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof InvalidStaffUserIdError) {
    res.status(400).json({ success: false, message: "Invalid staff user id" });
    return;
  }

  if (error instanceof OperatorStaffOwnerMismatchError) {
    res.status(403).json({ success: false, message: "You do not have access to this operator" });
    return;
  }

  if (
    error instanceof OperatorStaffOperatorNotFoundError ||
    error instanceof OperatorStaffMemberNotFoundError
  ) {
    res.status(404).json({ success: false, message: error.message });
    return;
  }

  if (
    error instanceof OperatorStaffOwnerRemovalError ||
    error instanceof OperatorStaffNotRemovableError ||
    error instanceof OperatorStaffRemovalConflictError
  ) {
    res.status(409).json({ success: false, message: error.message });
    return;
  }

  next(error);
}

/** GET /api/operators/:operatorId/staff */
export async function listOperatorStaff(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;

    const query = req.validatedQuery as ListOperatorStaffQuery;
    const result = await listOperatorStaffService(context.userId, context.operatorId, query);

    res.status(200).json({ success: true, data: result });
  } catch (error) {
    handleStaffError(error, res, next);
  }
}

/** DELETE /api/operators/:operatorId/staff/:userId */
export async function removeOperatorStaff(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;

    const { userId } = req.validatedParams as { userId: string };
    const removed = await removeOperatorStaffService(
      context.userId,
      context.operatorId,
      userId,
    );

    res.status(200).json({
      success: true,
      message: "Staff membership removed",
      data: removed,
    });
  } catch (error) {
    handleStaffError(error, res, next);
  }
}
