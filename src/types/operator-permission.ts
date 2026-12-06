import type { OperatorMembershipRole } from "./operator-membership.js";

/** Explicit action keys used by Phase 5 operator resource routes. */
export const OPERATOR_PERMISSIONS = [
  "bus:read", "bus:create", "bus:update", "bus:deactivate",
  "route:read", "route:create", "route:update", "route:deactivate",
  "schedule:read", "schedule:create", "schedule:update", "schedule:pause", "schedule:generate",
  "trip:read", "trip:create", "trip:update", "trip:cancel",
] as const;

export type OperatorPermission = (typeof OPERATOR_PERMISSIONS)[number];

/**
 * Operational permissions are intentionally separate from global account roles.
 * Counter agents are read-only for Phase 5; their Phase 6 ticket-sale permissions
 * will be designed separately rather than inferred from this matrix.
 */
export const OPERATOR_PERMISSION_MATRIX: Record<OperatorMembershipRole, readonly OperatorPermission[]> = {
  OPERATOR_OWNER: OPERATOR_PERMISSIONS,
  OPERATOR_MANAGER: OPERATOR_PERMISSIONS,
  COUNTER_AGENT: [
    "bus:read", "route:read", "schedule:read", "trip:read",
  ],
};
