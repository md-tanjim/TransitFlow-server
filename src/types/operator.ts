import type { ObjectId } from "mongodb";

/** All operator statuses, usable as a runtime enum for validation. */
export const OPERATOR_STATUSES = ["PENDING", "APPROVED", "REJECTED", "SUSPENDED"] as const;

export type OperatorStatus = (typeof OPERATOR_STATUSES)[number];

/**
 * Statuses that reserve an operator's application slot and registration number.
 * REJECTED is intentionally excluded so a rejected applicant can reapply.
 */
export const ACTIVE_OPERATOR_STATUSES = ["PENDING", "APPROVED", "SUSPENDED"] as const;

export type ActiveOperatorStatus = (typeof ACTIVE_OPERATOR_STATUSES)[number];

export interface OperatorAddress {
  city: string;
  area: string;
  streetAddress?: string | undefined;
}

/**
 * Operator document stored in the `operators` collection.
 *
 * The collection both holds the application record and tracks the operator's
 * lifecycle via `status`. Better Auth user IDs are exposed as strings;
 * the operator `_id` is a MongoDB ObjectId. Approval creates an owner
 * membership. During migration, the user's legacy string `operatorId` field
 * is also maintained temporarily for endpoints not yet using memberships.
 */
export interface OperatorDocument {
  _id: ObjectId;
  companyName: string;
  registrationNumber: string;
  contactEmail: string;
  contactPhone: string;
  address: OperatorAddress;
  status: OperatorStatus;
  applicantUserId: string;
  createdAt: Date;
  updatedAt: Date;

  // Review / lifecycle fields. Never populated at submission time.
  ownerUserId?: string;
  reviewedBy?: string;
  reviewedAt?: Date;
  rejectionReason?: string;
}

/** Frontend-friendly serialized shape (no ObjectId / raw Date objects). */
export interface SerializedOperator {
  id: string;
  companyName: string;
  registrationNumber: string;
  contactEmail: string;
  contactPhone: string;
  address: OperatorAddress;
  status: OperatorStatus;
  applicantUserId: string;
  createdAt: string;
  updatedAt: string;
  reviewedBy?: string;
  reviewedAt?: string;
  rejectionReason?: string;
}

export const OPERATORS_COLLECTION = "operators";
