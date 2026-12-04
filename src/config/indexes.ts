import { MongoServerError, type Collection, type Document, type IndexDescriptionInfo } from "mongodb";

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

const OLD_PENDING_REGISTRATION_INDEX = "uniq_pending_registration";
const ACTIVE_REGISTRATION_INDEX = "uniq_active_registration";

const activeStatuses = [...ACTIVE_OPERATOR_STATUSES] as string[];
const activeRegistrationFilter = { status: { $in: activeStatuses } };

async function listExistingIndexes<T extends Document = Document>(
  collection: Collection<T>,
): Promise<IndexDescriptionInfo[]> {
  try {
    return await collection.listIndexes().toArray();
  } catch (error) {
    // NamespaceNotFound => the collection does not exist yet (fresh database).
    if (error instanceof MongoServerError && error.code === 26) {
      return [];
    }
    throw error;
  }
}

async function dropIndexIfExists(
  operators: Collection<OperatorDocument>,
  name: string,
): Promise<void> {
  try {
    await operators.dropIndex(name);
  } catch (error) {
    // IndexNotFound / NamespaceNotFound => already absent; nothing to do.
    if (error instanceof MongoServerError && (error.code === 27 || error.code === 26)) {
      return;
    }
    throw error;
  }
}

/**
 * True only when an existing index exactly enforces active registration
 * uniqueness. Extra partial-filter conditions (even alongside the expected
 * statuses) make the index insufficient and therefore invalid.
 */
function isActiveRegistrationIndex(index: IndexDescriptionInfo): boolean {
  if (index.unique !== true) {
    return false;
  }

  if (JSON.stringify(index.key) !== JSON.stringify({ registrationNumber: 1 })) {
    return false;
  }

  const partial = index.partialFilterExpression as Record<string, unknown> | undefined;
  if (!partial) {
    return false;
  }

  // Exactly one condition: { status: { $in: [...] } }.
  const partialKeys = Object.keys(partial);
  if (partialKeys.length !== 1 || partialKeys[0] !== "status") {
    return false;
  }

  const status = partial.status as Record<string, unknown> | undefined;
  if (!status || typeof status !== "object") {
    return false;
  }

  const statusKeys = Object.keys(status);
  if (statusKeys.length !== 1 || statusKeys[0] !== "$in") {
    return false;
  }

  const inValues = status.$in;
  return (
    Array.isArray(inValues) &&
    inValues.length === activeStatuses.length &&
    activeStatuses.every((statusValue) => inValues.includes(statusValue))
  );
}

/**
 * Refuses to change the registration index while conflicting data exists.
 *
 * Reports only a count, never registration numbers or applicant data.
 */
async function assertNoActiveRegistrationDuplicates(
  operators: Collection<OperatorDocument>,
): Promise<void> {
  const groups = await operators
    .aggregate<{ duplicateGroups: number }>([
      { $match: { status: { $in: activeStatuses } } },
      { $group: { _id: "$registrationNumber", count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $count: "duplicateGroups" },
    ])
    .toArray();

  const duplicates = groups[0]?.duplicateGroups ?? 0;
  if (duplicates > 0) {
    throw new Error(
      `Cannot enforce active registration-number uniqueness: ${duplicates} registration number(s) are shared by multiple PENDING/APPROVED/SUSPENDED operator records. Resolve these records manually and restart. No data was modified.`,
    );
  }
}

/**
 * Ensures the `operators` collection indexes exist.
 *
 * Idempotent and safe to call on every startup. Must run after MongoDB connects
 * and before the server accepts traffic. If it fails, startup fails so we never
 * run without the uniqueness constraints.
 *
 * Index migration: older deployments have `uniq_pending_registration`, which
 * only covers PENDING. It is replaced by `uniq_active_registration`, which
 * covers PENDING/APPROVED/SUSPENDED. Data is checked for conflicts before the
 * old index is dropped; only the registration index is touched.
 */
export async function initializeIndexes(): Promise<void> {
  const database = getDatabase();
  const operators = database.collection<OperatorDocument>(OPERATORS_COLLECTION);

  const existing = await listExistingIndexes(operators);

  const hasOldIndex = existing.some((index) => index.name === OLD_PENDING_REGISTRATION_INDEX);
  const activeIndex = existing.find((index) => index.name === ACTIVE_REGISTRATION_INDEX);
  const hasValidActiveIndex = activeIndex !== undefined && isActiveRegistrationIndex(activeIndex);

  // Whenever a valid active-registration index is not already in place (fresh
  // collection, legacy-only, missing, or defined with extra conditions), verify
  // data integrity BEFORE creating/replacing it.
  if (!hasValidActiveIndex) {
    await assertNoActiveRegistrationDuplicates(operators);

    // An existing-but-invalid index must be replaced with the exact definition.
    if (activeIndex !== undefined) {
      await dropIndexIfExists(operators, ACTIVE_REGISTRATION_INDEX);
    }
  }

  // Always remove the legacy PENDING-only registration index (its purpose is
  // fully covered by the active-registration index).
  if (hasOldIndex) {
    await dropIndexIfExists(operators, OLD_PENDING_REGISTRATION_INDEX);
  }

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
      name: ACTIVE_REGISTRATION_INDEX,
      unique: true,
      partialFilterExpression: activeRegistrationFilter,
    },
    // Admin application listing.
    { key: { status: 1, createdAt: -1 }, name: "status_createdAt" },
    // Applicant application history.
    { key: { applicantUserId: 1, createdAt: -1 }, name: "applicant_createdAt" },
  ]);

  await initializeInvitationIndexes(database);
  await initializeUserOperatorIndex(database);
  await initializeOperatorMembershipIndexes(database);
}

/**
 * Refuses to create the unique pending-invitation index while duplicates exist.
 * Reports only a count, never emails or tokens.
 */
async function assertNoPendingInvitationDuplicates(
  invitations: Collection<OperatorInvitationDocument>,
): Promise<void> {
  const groups = await invitations
    .aggregate<{ duplicateGroups: number }>([
      { $match: { status: "PENDING" } },
      { $group: { _id: { operatorId: "$operatorId", email: "$email" }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $count: "duplicateGroups" },
    ])
    .toArray();

  const duplicates = groups[0]?.duplicateGroups ?? 0;
  if (duplicates > 0) {
    throw new Error(
      `Cannot enforce one pending invitation per operator+email: ${duplicates} duplicate group(s) exist. Resolve these records manually and restart. No data was modified.`,
    );
  }
}

/** Ensures the `operatorInvitations` indexes exist (idempotent). */
async function initializeInvitationIndexes(database: import("mongodb").Db): Promise<void> {
  const invitations = database.collection<OperatorInvitationDocument>(
    OPERATOR_INVITATIONS_COLLECTION,
  );

  const existing = await listExistingIndexes(invitations);
  const hasPendingUniqueIndex = existing.some(
    (index) => index.name === "uniq_pending_invitation_operator_email",
  );

  // Only verify data before the unique partial index is first created. If
  // duplicates exist, fail loudly instead of dropping/merging records.
  if (!hasPendingUniqueIndex) {
    await assertNoPendingInvitationDuplicates(invitations);
  }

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
 * Adds a non-unique `{ operatorId: 1 }` index on Better Auth's `user`
 * collection for staff listing. Never touches Better Auth-managed indexes.
 */
async function initializeUserOperatorIndex(database: import("mongodb").Db): Promise<void> {
  const users = database.collection("user");
  await users.createIndex({ operatorId: 1 }, { name: "user_operatorId" });
}


/**
 * Ensures the operator_memberships collection indexes exist (idempotent).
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
