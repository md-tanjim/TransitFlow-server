import type { OperatorMembershipRole } from "../types/operator-membership.js";
import {
  OPERATOR_PERMISSION_MATRIX,
  type OperatorPermission,
} from "../types/operator-permission.js";

/** Returns whether a company membership role may perform one Phase 5 action. */
export function hasOperatorPermission(
  role: OperatorMembershipRole,
  permission: OperatorPermission,
): boolean {
  return OPERATOR_PERMISSION_MATRIX[role].includes(permission);
}
