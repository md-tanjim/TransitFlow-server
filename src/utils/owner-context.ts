import type { Request, Response } from "express";

/**
 * Resolves the authenticated owner's user id and operator id exclusively from
 * the Better Auth session. Controllers never read either value from the body,
 * query or route params, which is what enforces per-operator isolation.
 *
 * Returns null after writing the appropriate response when the session is
 * missing or carries no operator assignment.
 */
export function getOwnerContext(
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
