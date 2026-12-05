import type { NextFunction, Request, Response } from "express";

import {
  acceptOperatorInvitation as acceptOperatorInvitationService,
  createOperatorInvitation as createOperatorInvitationService,
  DuplicatePendingInvitationError,
  getInvitationByToken,
  getOperatorInvitationById as getOperatorInvitationByIdService,
  InvalidInvitationRoleError,
  InvalidInvitationTokenError,
  InvalidOperatorIdError,
  InvitationAcceptanceConflictError,
  InvitationEmailMismatchError,
  InvitationEmailNotVerifiedError,
  InvitationExpiredError,
  InvitationNotFoundError,
  InvitationNotPendingError,
  InvitationOperatorNotApprovedError,
  InvitationUserAlreadyAssignedError,
  InvitationUserNotFoundError,
  InvitationUserRoleConflictError,
  InviteOwnEmailError,
  listOperatorInvitations as listOperatorInvitationsService,
  OperatorNotApprovedError,
  OperatorNotFoundError,
  OwnerOperatorMismatchError,
  revokeOperatorInvitation as revokeOperatorInvitationService,
  UserAlreadyAssignedToOperatorError,
  UserRoleIncompatibleError,
} from "../services/operator-invitation.service.js";
import { getOperatorContext } from "../utils/operator-context.js";
import type {
  AcceptOperatorInvitationInput,
  CreateOperatorInvitationInput,
  InvitationTokenParams,
  ListOperatorInvitationsQuery,
  OperatorInvitationIdParams,
} from "../validations/operator-invitation.validation.js";

/** Maps invitation domain errors to HTTP responses; forwards everything else. */
export function handleInvitationError(
  error: unknown,
  res: Response,
  next: NextFunction,
): void {
  if (error instanceof InvalidOperatorIdError || error instanceof InvalidInvitationRoleError) {
    res.status(400).json({ success: false, message: "Invalid invitation request" });
    return;
  }

  if (error instanceof OperatorNotFoundError) {
    res.status(404).json({ success: false, message: "Operator not found" });
    return;
  }

  if (error instanceof OperatorNotApprovedError) {
    res.status(409).json({ success: false, message: "Operator is not approved" });
    return;
  }

  if (error instanceof OwnerOperatorMismatchError) {
    res.status(403).json({ success: false, message: "You do not have access to this operator" });
    return;
  }

  if (error instanceof InviteOwnEmailError) {
    res.status(400).json({ success: false, message: "You cannot invite your own email address" });
    return;
  }

  if (error instanceof UserAlreadyAssignedToOperatorError) {
    res.status(409).json({ success: false, message: "This user already belongs to this operator" });
    return;
  }

  if (error instanceof UserRoleIncompatibleError) {
    res.status(409).json({
      success: false,
      message: "This user's role cannot be changed through an invitation",
    });
    return;
  }

  if (error instanceof DuplicatePendingInvitationError) {
    res.status(409).json({
      success: false,
      message: "A pending invitation already exists for this email",
    });
    return;
  }

  if (error instanceof InvitationNotFoundError || error instanceof InvalidInvitationTokenError) {
    res.status(404).json({ success: false, message: "Invitation not found" });
    return;
  }

  if (error instanceof InvitationExpiredError) {
    res.status(410).json({ success: false, message: "Invitation has expired" });
    return;
  }

  // --- Acceptance-specific mappings ---
  if (error instanceof InvitationEmailMismatchError) {
    res.status(403).json({
      success: false,
      message: "This invitation was issued to a different email address",
    });
    return;
  }

  if (error instanceof InvitationEmailNotVerifiedError) {
    res.status(403).json({
      success: false,
      message: "You must verify your email address before accepting an invitation",
    });
    return;
  }

  if (error instanceof InvitationUserNotFoundError) {
    res.status(404).json({ success: false, message: "User not found" });
    return;
  }

  if (error instanceof InvitationUserAlreadyAssignedError) {
    res.status(409).json({ success: false, message: "You already belong to this operator" });
    return;
  }

  if (error instanceof InvitationUserRoleConflictError) {
    res.status(409).json({
      success: false,
      message: "Your account role cannot accept this invitation",
    });
    return;
  }

  if (
    error instanceof InvitationOperatorNotApprovedError ||
    error instanceof InvitationAcceptanceConflictError
  ) {
    res.status(409).json({ success: false, message: error.message });
    return;
  }

  if (error instanceof InvitationNotPendingError) {
    res.status(409).json({ success: false, message: "Invitation is no longer pending" });
    return;
  }

  next(error);
}

/** POST /api/operators/:operatorId/invitations */
export async function createOperatorInvitation(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;

    const result = await createOperatorInvitationService(
      context.userId,
      context.operatorId,
      req.body as CreateOperatorInvitationInput,
    );

    res.status(201).json({
      success: true,
      message: "Invitation created successfully",
      data: { ...result.invitation, token: result.token },
    });
  } catch (error) {
    handleInvitationError(error, res, next);
  }
}

/** GET /api/operators/:operatorId/invitations */
export async function listOperatorInvitations(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;

    const query = req.validatedQuery as ListOperatorInvitationsQuery;
    const result = await listOperatorInvitationsService(
      context.userId,
      context.operatorId,
      query,
    );

    res.status(200).json({ success: true, data: result });
  } catch (error) {
    handleInvitationError(error, res, next);
  }
}

/** GET /api/operators/:operatorId/invitations/:id */
export async function getOperatorInvitation(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;

    const { id } = req.validatedParams as OperatorInvitationIdParams;
    const invitation = await getOperatorInvitationByIdService(
      context.userId,
      context.operatorId,
      id,
    );

    res.status(200).json({ success: true, data: invitation });
  } catch (error) {
    handleInvitationError(error, res, next);
  }
}

/** POST /api/operators/:operatorId/invitations/:id/revoke */
export async function revokeOperatorInvitation(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;

    const { id } = req.validatedParams as OperatorInvitationIdParams;
    const invitation = await revokeOperatorInvitationService(
      context.userId,
      context.operatorId,
      id,
    );

    res.status(200).json({
      success: true,
      message: "Invitation revoked",
      data: invitation,
    });
  } catch (error) {
    handleInvitationError(error, res, next);
  }
}

/** GET /api/invitations/:token (public, no authentication). */
export async function getPublicInvitation(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const { token } = req.validatedParams as InvitationTokenParams;
    const metadata = await getInvitationByToken(token);

    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({ success: true, data: metadata });
  } catch (error) {
    if (error instanceof InvalidInvitationTokenError) {
      res.setHeader("Cache-Control", "no-store");
    }
    handleInvitationError(error, res, next);
  }
}

/**
 * POST /api/invitations/accept (authenticated).
 * The accepting user id comes exclusively from the session; the body carries
 * only the token.
 */
export async function acceptOperatorInvitation(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  res.setHeader("Cache-Control", "no-store");

  try {
    if (!req.auth) {
      res.status(401).json({ success: false, message: "Authentication required" });
      return;
    }

    const { token } = req.body as AcceptOperatorInvitationInput;
    const result = await acceptOperatorInvitationService(req.auth.user.id, token);

    res.status(200).json({
      success: true,
      message: "Invitation accepted",
      data: result,
    });
  } catch (error) {
    handleInvitationError(error, res, next);
  }
}
