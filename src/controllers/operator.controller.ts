import type { NextFunction, Request, Response } from "express";

import {
  DuplicateApplicationError,
  getMyApplication,
  registerOperator,
} from "../services/operator.service.js";
import type { RegisterOperatorInput } from "../validations/operator.validation.js";

/**
 * POST /api/operators/apply
 * The applicantUserId is read from the authenticated session only.
 */
export async function submitOperatorApplication(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    // Defensive: the route is guarded by requireAuth, but never trust that.
    if (!req.auth) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }

    const application = await registerOperator(
      req.body as RegisterOperatorInput,
      req.auth.user.id,
    );

    res.status(201).json({
      success: true,
      message: "Operator application submitted successfully",
      data: application,
    });
  } catch (error) {
    if (error instanceof DuplicateApplicationError) {
      // The error message differentiates an applicant-level conflict from an
      // already-used registration number, without exposing another user's data.
      res.status(409).json({
        success: false,
        message: error.message,
      });
      return;
    }
    next(error);
  }
}

/**
 * GET /api/operators/my-application
 * Returns the authenticated user's most recent application, or null.
 */
export async function getMyOperatorApplication(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    if (!req.auth) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }

    const application = await getMyApplication(req.auth.user.id);

    res.status(200).json({
      success: true,
      data: application,
    });
  } catch (error) {
    next(error);
  }
}
