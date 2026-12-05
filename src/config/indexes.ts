import { getDatabase } from "./db.js";
import {
  ACTIVE_OPERATOR_STATUSES,
  OPERATORS_COLLECTION,
  type OperatorDocument,
} from "../types/operator.js";
import {
  OPERATOR_INVITATIONS_COLLECTION,
  type OperatorInvitationDocument,
} from "../types/operator-invitation.js";
import {
  OPERATOR_MEMBERSHIPS_COLLECTION,
  type OperatorMembershipDocument,
} from "../types/operator-membership.js";

const activeStatuses = [...ACTIVE_OPERATOR_STATUSES] as string[];
const activeRegistrationFilter = { status: { $in: activeStatuses } };

/**
 * Creates the indexes required by TransitFlow.
 *
 * MongoDB createIndexes is idempotent for matching definitions, so this can
 * safely run on every application startup.
 */
export async function initializeIndexes(): Promise<void> {
  const database = getDatabase();
  const operators = database.collection<OperatorDocument>(OPERATORS_COLLECTION);

  await operators.createIndexes([
    // At most one PENDING application per applicant.
    {
      key: { applicantUserId: 1 },
      name: "uniq_pending_applicant",
      unique: true,
      partialFilterExpression: { status: "PENDING" },
    },
    // At most one active (PENDING/APPROVED/SUSPENDED) operator per registration number.
    {
      key: { registrationNumber: 1 },
      name: "uniq_active_registration",
      unique: true,
      partialFilterExpression: activeRegistrationFilter,
    },
    // Admin application listing.
    { key: { status: 1, createdAt: -1 }, name: "status_createdAt" },
    // Applicant application history.
    { key: { applicantUserId: 1, createdAt: -1 }, name: "applicant_createdAt" },
  ]);

  await initializeInvitationIndexes(database);
  await initializeOperatorMembershipIndexes(database);
}

/** Creates the indexes required by operator invitations. */
async function initializeInvitationIndexes(database: import("mongodb").Db): Promise<void> {
  const invitations = database.collection<OperatorInvitationDocument>(
    OPERATOR_INVITATIONS_COLLECTION,
  );

  await invitations.createIndexes([
    // Token lookup + single-use guarantee (raw tokens are never stored).
    { key: { tokenHash: 1 }, name: "uniq_invitation_token_hash", unique: true },
    // At most one PENDING invitation per operator + email.
    {
      key: { operatorId: 1, email: 1 },
      name: "uniq_pending_invitation_operator_email",
      unique: true,
      partialFilterExpression: { status: "PENDING" },
    },
    // Owner invitation listing.
    { key: { operatorId: 1, createdAt: -1 }, name: "invitation_operator_createdAt" },
    // Cross-operator email lookups / invitee history.
    { key: { email: 1, status: 1, createdAt: -1 }, name: "invitation_email_status_createdAt" },
    // Lazy expiry sweep.
    { key: { status: 1, expiresAt: 1 }, name: "invitation_status_expiresAt" },
  ]);
}

/**
 * Creates the indexes required by operator memberships.
 *
 * The unique pair index is intentionally not partial: even REMOVED memberships
 * retain the pair's identity, so rejoining reactivates the same record instead
 * of creating duplicate membership history.
 */
async function initializeOperatorMembershipIndexes(
  database: import("mongodb").Db,
): Promise<void> {
  const memberships = database.collection<OperatorMembershipDocument>(
    OPERATOR_MEMBERSHIPS_COLLECTION,
  );

  await memberships.createIndexes([
    {
      key: { operatorId: 1, userId: 1 },
      name: "uniq_operator_membership",
      unique: true,
    },
    {
      key: { userId: 1, status: 1, createdAt: -1 },
      name: "membership_user_status_createdAt",
    },
    {
      key: { operatorId: 1, status: 1, role: 1, createdAt: -1 },
      name: "membership_operator_status_role_createdAt",
    },
  ]);
}
