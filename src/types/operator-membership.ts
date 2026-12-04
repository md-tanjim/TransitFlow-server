import type { ObjectId } from "mongodb";

/** Roles scoped to a single operator membership, not the global user account. */
export const OPERATOR_MEMBERSHIP_ROLES = [
  "OPERATOR_OWNER",
  "OPERATOR_MANAGER",
  "COUNTER_AGENT",
] as const;

export type OperatorMembershipRole = (typeof OPERATOR_MEMBERSHIP_ROLES)[number];

/** Lifecycle of one user's relationship with one operator. */
export const OPERATOR_MEMBERSHIP_STATUSES = ["ACTIVE", "SUSPENDED", "REMOVED"] as const;

export type OperatorMembershipStatus = (typeof OPERATOR_MEMBERSHIP_STATUSES)[number];

/**
 * Links one Better Auth user to one operator.
 *
 * Both references are stored as MongoDB ObjectIds. A unique (operatorId, userId)
 * index guarantees one durable membership record per company/user pair. A
 * removed member can later rejoin by reactivating this record, preserving history.
 */
export interface OperatorMembershipDocument {
  _id: ObjectId;
  userId: ObjectId;
  operatorId: ObjectId;
  role: OperatorMembershipRole;
  status: OperatorMembershipStatus;
  createdAt: Date;
  updatedAt: Date;
  removedAt?: Date;
  suspendedAt?: Date;
}

/** API-safe serialized membership shape. */
export interface SerializedOperatorMembership {
  id: string;
  userId: string;
  operatorId: string;
  role: OperatorMembershipRole;
  status: OperatorMembershipStatus;
  createdAt: string;
  updatedAt: string;
  removedAt?: string;
  suspendedAt?: string;
}

export const OPERATOR_MEMBERSHIPS_COLLECTION = "operator_memberships";
