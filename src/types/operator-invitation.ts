import type { ObjectId } from "mongodb";

/** All invitation statuses, usable as a runtime enum for validation. */
export const OPERATOR_INVITATION_STATUSES = [
  "PENDING",
  "ACCEPTED",
  "REVOKED",
  "EXPIRED",
] as const;

export type OperatorInvitationStatus = (typeof OPERATOR_INVITATION_STATUSES)[number];

/**
 * Roles an operator owner may invite. Owners, passengers and platform admins
 * are intentionally excluded.
 */
export const OPERATOR_INVITATION_ROLES = ["OPERATOR_MANAGER", "COUNTER_AGENT"] as const;

export type OperatorInvitationRole = (typeof OPERATOR_INVITATION_ROLES)[number];

/**
 * Invitation document stored in the `operatorInvitations` collection.
 *
 * `operatorId` references `operators._id`. The raw token is never stored — only
 * its SHA-256 hash, so a leaked database cannot be replayed.
 */
export interface OperatorInvitationDocument {
  _id: ObjectId;
  operatorId: ObjectId;
  email: string;
  role: OperatorInvitationRole;
  tokenHash: string;
  status: OperatorInvitationStatus;
  invitedBy: string;
  expiresAt: Date;
  acceptedAt?: Date;
  acceptedBy?: string;
  revokedAt?: Date;
  revokedBy?: string;
  revokeReason?: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Frontend-friendly serialized shape (no ObjectId, raw Date or token hash).
 */
export interface SerializedOperatorInvitation {
  id: string;
  operatorId: string;
  email: string;
  role: OperatorInvitationRole;
  status: OperatorInvitationStatus;
  invitedBy: string;
  expiresAt: string;
  acceptedAt?: string;
  acceptedBy?: string;
  revokedAt?: string;
  revokedBy?: string;
  revokeReason?: string;
  createdAt: string;
  updatedAt: string;
}

export const OPERATOR_INVITATIONS_COLLECTION = "operatorInvitations";
