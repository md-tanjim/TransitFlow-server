import type { NextFunction, Request, Response } from "express";

import type { UserRole } from "../config/auth.js";

/**
 * Builds middleware that allows only the explicitly listed roles.
 *
 * The role is read exclusively from the authenticated session attached by
 * `requireAuth`; it is never taken from the body, query, or headers. There is
 * no role hierarchy — only the listed roles pass.
 */
export function allowRoles(...allowedRoles: UserRole[]) {
  if (allowedRoles.length === 0) {
    throw new Error("allowRoles requires at least one role.");
  }

  return (req: Request, res: Response, next: NextFunction): void => {
    // Defensive: role checks only make sense after authentication.
    if (!req.auth) {
      res.status(401).json({
        success: false,
        message: "Authentication required",
      });
      return;
    }

    if (!allowedRoles.includes(req.auth.user.role)) {
      res.status(403).json({
        success: false,
        message: "You do not have permission to perform this action",
      });
      return;
    }

    next();
  };
}
