import type { NextFunction, Request, Response } from "express";

import {
  createOperatorInvitation as createOperatorInvitationService,
  DuplicatePendingInvitationError,
  getInvitationByToken,
  getOperatorInvitationById as getOperatorInvitationByIdService,
  InvalidInvitationRoleError,
  InvalidInvitationTokenError,
  InvalidOperatorIdError,
  InvitationExpiredError,
  InvitationNotFoundError,
  InvitationNotPendingError,
  InviteOwnEmailError,
  listOperatorInvitations as listOperatorInvitationsService,
  OperatorNotApprovedError,
  OperatorNotFoundError,
  OwnerOperatorMismatchError,
  revokeOperatorInvitation as revokeOperatorInvitationService,
  UserAlreadyAssignedToOperatorError,
  UserRoleIncompatibleError,
} from "../services/operator-invitation.service.js";
import type {
  CreateOperatorInvitationInput,
  InvitationTokenParams,
  ListOperatorInvitationsQuery,
  OperatorInvitationIdParams,
} from "../validations/operator-invitation.validation.js";

/**
 * Resolves the authenticated owner's user id and operator id exclusively from
 * the session. Controllers never read either from the body, query or params.
 */
function getOwnerContext(
  req: Request,
  res: Response,
): { ownerUserId: string; operatorId: string } | null {
  if (!req.auth) {
    res.status(401).json({ success: false, message: "Authentication required" });
    return null;
  }

  const operatorId = req.auth.user.operatorId;
  if (typeof operatorId !== "string" || operatorId === "") {
    res.status(403).json({
      success: false,
      message: "You do not have access to this operator",
    });
    return null;
  }

  return { ownerUserId: req.auth.user.id, operatorId };
}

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
    res.status(409).json({ success: false, message: "This user already belongs to an operator" });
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

  if (error instanceof InvitationNotPendingError) {
    res.status(409).json({ success: false, message: "Invitation is no longer pending" });
    return;
  }

  next(error);
}

/** POST /api/operator/invitations */
export async function createOperatorInvitation(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const context = getOwnerContext(req, res);
    if (!context) return;

    const result = await createOperatorInvitationService(
      context.ownerUserId,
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

/** GET /api/operator/invitations */
export async function listOperatorInvitations(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const context = getOwnerContext(req, res);
    if (!context) return;

    const query = req.validatedQuery as ListOperatorInvitationsQuery;
    const result = await listOperatorInvitationsService(
      context.ownerUserId,
      context.operatorId,
      query,
    );

    res.status(200).json({ success: true, data: result });
  } catch (error) {
    handleInvitationError(error, res, next);
  }
}

/** GET /api/operator/invitations/:id */
export async function getOperatorInvitation(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const context = getOwnerContext(req, res);
    if (!context) return;

    const { id } = req.validatedParams as OperatorInvitationIdParams;
    const invitation = await getOperatorInvitationByIdService(
      context.ownerUserId,
      context.operatorId,
      id,
    );

    res.status(200).json({ success: true, data: invitation });
  } catch (error) {
    handleInvitationError(error, res, next);
  }
}

/** POST /api/operator/invitations/:id/revoke */
export async function revokeOperatorInvitation(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const context = getOwnerContext(req, res);
    if (!context) return;

    const { id } = req.validatedParams as OperatorInvitationIdParams;
    const invitation = await revokeOperatorInvitationService(
      context.ownerUserId,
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
