import type { NextFunction, Request, Response } from "express";

import type { OperatorPermission } from "../types/operator-permission.js";
import { hasOperatorPermission } from "../utils/operator-permissions.js";

/** Must run after requireOperatorMembership has established the company context. */
export function requireOperatorPermission(permission: OperatorPermission) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const context = req.operatorContext;

    if (!context || !hasOperatorPermission(context.role, permission)) {
      res.status(403).json({
        success: false,
        message: "You do not have permission to perform this action",
      });
      return;
    }

    next();
  };
}
