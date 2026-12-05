import { ObjectId } from "mongodb";
import type { NextFunction, Request, Response } from "express";

import { getDatabase } from "../config/db.js";
import {
  OPERATOR_MEMBERSHIPS_COLLECTION,
  type OperatorMembershipRole,
} from "../types/operator-membership.js";
import { isObjectIdString } from "../utils/identifiers.js";

/**
 * Authorizes a request inside one explicit company context.
 *
 * The operator id comes from the mounted route (e.g. /api/operators/:operatorId/staff),
 * while the user id comes exclusively from the Better Auth session. Global user.role
 * and user.operatorId are deliberately not consulted.
 */
export function requireOperatorMembership(...allowedRoles: OperatorMembershipRole[]) {
  if (allowedRoles.length === 0) {
    throw new Error("requireOperatorMembership requires at least one membership role.");
  }

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth) {
        res.status(401).json({ success: false, message: "Authentication required" });
        return;
      }

      const operatorId = req.params.operatorId;
      const userId = req.auth.user.id;

      if (!isObjectIdString(operatorId)) {
        res.status(400).json({ success: false, message: "Invalid operator id" });
        return;
      }
      if (!isObjectIdString(userId)) {
        res.status(403).json({
          success: false,
          message: "You do not have access to this operator",
        });
        return;
      }

      const membership = await getDatabase()
        .collection(OPERATOR_MEMBERSHIPS_COLLECTION)
        .findOne({
          operatorId: new ObjectId(operatorId),
          userId: new ObjectId(userId),
          status: "ACTIVE",
        });

      if (!membership || !allowedRoles.includes(membership.role as OperatorMembershipRole)) {
        res.status(403).json({
          success: false,
          message: "You do not have permission to access this operator",
        });
        return;
      }

      req.operatorContext = {
        userId,
        operatorId,
        role: membership.role as OperatorMembershipRole,
      };

      next();
    } catch (error) {
      next(error);
    }
  };
}
