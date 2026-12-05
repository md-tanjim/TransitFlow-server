import type { Request, Response } from "express";

import type { OperatorMembershipRole } from "../types/operator-membership.js";

export interface OperatorRequestContext {
  userId: string;
  operatorId: string;
  role: OperatorMembershipRole;
}

/**
 * Returns the company context established by requireOperatorMembership.
 * Controllers must never resolve company scope from the global user session.
 */
export function getOperatorContext(
  req: Request,
  res: Response,
): OperatorRequestContext | null {
  if (!req.auth) {
    res.status(401).json({ success: false, message: "Authentication required" });
    return null;
  }

  const context = req.operatorContext;
  if (!context || context.userId !== req.auth.user.id) {
    res.status(403).json({
      success: false,
      message: "You do not have access to this operator",
    });
    return null;
  }

  return context;
}
