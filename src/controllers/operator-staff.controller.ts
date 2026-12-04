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
import { getOwnerContext } from "../utils/owner-context.js";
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

  // 404 for unknown operators and for staff belonging to another operator —
  // never disclose that another operator's user exists.
  if (
    error instanceof OperatorStaffOperatorNotFoundError ||
    error instanceof OperatorStaffMemberNotFoundError
  ) {
    res.status(404).json({ success: false, message: error.message });
    return;
  }

  // Owner removal / ineligible role / concurrent removal all mean "cannot".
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

/** GET /api/operator/staff */
export async function listOperatorStaff(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const context = getOwnerContext(req, res);
    if (!context) return;

    const query = req.validatedQuery as ListOperatorStaffQuery;
    const result = await listOperatorStaffService(context.ownerUserId, context.operatorId, query);

    res.status(200).json({ success: true, data: result });
  } catch (error) {
    handleStaffError(error, res, next);
  }
}

/** DELETE /api/operator/staff/:userId */
export async function removeOperatorStaff(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const context = getOwnerContext(req, res);
    if (!context) return;

    const { userId } = req.validatedParams as { userId: string };
    const removed = await removeOperatorStaffService(
      context.ownerUserId,
      context.operatorId,
      userId,
    );

    res.status(200).json({
      success: true,
      message: "Staff member removed",
      data: removed,
    });
  } catch (error) {
    handleStaffError(error, res, next);
  }
}
