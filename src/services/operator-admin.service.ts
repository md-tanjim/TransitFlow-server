import { ObjectId } from "mongodb";
import type { Document, Filter } from "mongodb";

import { getClient, getDatabase } from "../config/db.js";
import {
  OPERATORS_COLLECTION,
  type OperatorDocument,
  type OperatorStatus,
  type SerializedOperator,
} from "../types/operator.js";
import {
  OPERATOR_MEMBERSHIPS_COLLECTION,
  type OperatorMembershipDocument,
} from "../types/operator-membership.js";
import { betterAuthUserFilter, isObjectIdString } from "../utils/identifiers.js";
import { serializeOperator } from "./operator.service.js";

/**
 * Better Auth's Mongo adapter stores users in the `user` collection and maps
 * the logical `id` to `_id`, converting 24-hex ids to ObjectId on create
 * (`mapKeysTransformInput: { id: "_id" }` + `customTransformInput`).
 */
const BETTER_AUTH_USER_COLLECTION = "user";

// ---------------------------------------------------------------------------
// Domain errors (HTTP mapping is the controller's responsibility)
// ---------------------------------------------------------------------------

export class InvalidOperatorIdError extends Error {
  constructor(message = "Invalid operator id") {
    super(message);
    this.name = "InvalidOperatorIdError";
  }
}

export class OperatorApplicationNotFoundError extends Error {
  constructor(message = "Operator application not found") {
    super(message);
    this.name = "OperatorApplicationNotFoundError";
  }
}

export class OperatorApplicationNotPendingError extends Error {
  constructor(message = "Operator application is not pending") {
    super(message);
    this.name = "OperatorApplicationNotPendingError";
  }
}

export class OperatorApplicantNotPromotableError extends Error {
  constructor(message = "The applicant cannot be promoted to operator owner") {
    super(message);
    this.name = "OperatorApplicantNotPromotableError";
  }
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ListOperatorApplicationsParams {
  status?: OperatorStatus | undefined;
  page: number;
  limit: number;
}

export interface OperatorApplicationPagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ListOperatorApplicationsResult {
  items: SerializedOperator[];
  pagination: OperatorApplicationPagination;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Strictly parses a 24-hex ObjectId string.
 *
 * `ObjectId.isValid()` also accepts 12-character strings (treated as raw
 * bytes), so a regex is used to avoid accepting malformed ids.
 */
function parseOperatorId(id: string): ObjectId {
  if (!isObjectIdString(id)) {
    throw new InvalidOperatorIdError();
  }
  return new ObjectId(id);
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

/** Paginated, newest-first listing with an optional status filter. */
export async function listOperatorApplications({
  status,
  page,
  limit,
}: ListOperatorApplicationsParams): Promise<ListOperatorApplicationsResult> {
  const operators = getDatabase().collection<OperatorDocument>(OPERATORS_COLLECTION);
  const filter: Filter<OperatorDocument> = status ? { status } : {};

  const [documents, total] = await Promise.all([
    operators
      .find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .toArray(),
    operators.countDocuments(filter),
  ]);

  return {
    items: documents.map(serializeOperator),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

/** Returns one application or throws OperatorApplicationNotFoundError. */
export async function getOperatorApplicationById(id: string): Promise<SerializedOperator> {
  const operators = getDatabase().collection<OperatorDocument>(OPERATORS_COLLECTION);
  const document = await operators.findOne({ _id: parseOperatorId(id) });

  if (!document) {
    throw new OperatorApplicationNotFoundError();
  }

  return serializeOperator(document);
}

/**
 * Approves a PENDING application and creates its owner membership atomically.
 *
 * All writes run in one transaction with majority write concern:
 * - `operators`: PENDING -> APPROVED (+ review/owner metadata)
 * - `operator_memberships`: create/reactivate OPERATOR_OWNER membership
 * - `user`: temporarily keep the legacy role/operatorId mirror so existing
 *   Phase 4C endpoints continue to work until membership-based authorization
 *   replaces them in a later migration stage.
 *
 * The membership is the new company-relationship record. The legacy user
 * fields remain active for current authorization and are maintained as a
 * compatibility mirror until dependent routes and middleware are migrated.
 * After that cutover, membership will become the sole source of company roles.
 *
 * If any required write cannot complete, the callback throws, the transaction
 * aborts, and neither the operator approval nor membership is partially saved.
 */
export async function approveOperatorApplication(
  id: string,
  adminUserId: string,
): Promise<SerializedOperator> {
  const operatorId = parseOperatorId(id);
  const database = getDatabase();
  const operators = database.collection<OperatorDocument>(OPERATORS_COLLECTION);
  const users = database.collection<Document>(BETTER_AUTH_USER_COLLECTION);
  const memberships = database.collection<OperatorMembershipDocument>(
    OPERATOR_MEMBERSHIPS_COLLECTION,
  );

  const session = getClient().startSession();
  try {
    const approved = await session.withTransaction(
      async () => {
        const now = new Date();

        const application = await operators.findOne({ _id: operatorId }, { session });
        if (!application) {
          throw new OperatorApplicationNotFoundError();
        }
        if (application.status !== "PENDING") {
          throw new OperatorApplicationNotPendingError();
        }

        // Conditional update: only a PENDING application can be approved.
        const updatedOperator = await operators.findOneAndUpdate(
          { _id: operatorId, status: "PENDING" },
          {
            $set: {
              status: "APPROVED",
              ownerUserId: application.applicantUserId,
              reviewedBy: adminUserId,
              reviewedAt: now,
              updatedAt: now,
            },
          },
          { returnDocument: "after", session },
        );

        if (!updatedOperator) {
          throw new OperatorApplicationNotPendingError();
        }

        // Better Auth's configured Mongo adapter uses ObjectId-backed user IDs.
        // A membership requires an ObjectId reference, so fail closed if the
        // applicant ID does not match that storage contract.
        if (!isObjectIdString(application.applicantUserId)) {
          throw new OperatorApplicantNotPromotableError();
        }
        const applicantObjectId = new ObjectId(application.applicantUserId);

        const userUpdate = await users.updateOne(
          { ...betterAuthUserFilter(application.applicantUserId), role: "PASSENGER" },
          {
            $set: {
              // Transitional mirror for legacy Phase 4C endpoints. Membership-
              // based authorization will replace these global fields later.
              role: "OPERATOR_OWNER",
              operatorId: application._id.toHexString(),
              updatedAt: now,
            },
          },
          { session },
        );

        if (userUpdate.matchedCount !== 1) {
          throw new OperatorApplicantNotPromotableError();
        }

        // Create the company-scoped owner relationship in the SAME transaction.
        // A removed historical membership can be reactivated; an existing
        // ACTIVE or SUSPENDED membership cannot be silently upgraded to owner.
        const existingMembership = await memberships.findOne(
          { operatorId, userId: applicantObjectId },
          { session },
        );

        if (existingMembership && existingMembership.status !== "REMOVED") {
          throw new OperatorApplicantNotPromotableError();
        }

        if (existingMembership) {
          const reactivated = await memberships.updateOne(
            { _id: existingMembership._id, status: "REMOVED" },
            {
              $set: {
                role: "OPERATOR_OWNER",
                status: "ACTIVE",
                updatedAt: now,
              },
              $unset: {
                removedAt: "",
                suspendedAt: "",
              },
            },
            { session },
          );

          if (reactivated.matchedCount !== 1) {
            throw new OperatorApplicantNotPromotableError();
          }
        } else {
          await memberships.insertOne(
            {
              _id: new ObjectId(),
              userId: applicantObjectId,
              operatorId,
              role: "OPERATOR_OWNER",
              status: "ACTIVE",
              createdAt: now,
              updatedAt: now,
            },
            { session },
          );
        }

        return updatedOperator;
      },
      { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } },
    );

    return serializeOperator(approved);
  } finally {
    await session.endSession();
  }
}

/**
 * Rejects a PENDING application atomically. Does not touch the user document.
 * Distinguishes a missing application from one that is no longer pending.
 */
export async function rejectOperatorApplication(id: string,adminUserId: string,rejectionReason: string,): Promise<SerializedOperator> {
  const operatorId = parseOperatorId(id);
  const operators = getDatabase().collection<OperatorDocument>(OPERATORS_COLLECTION);

  const application = await operators.findOne({ _id: operatorId });
  if (!application) {
    throw new OperatorApplicationNotFoundError();
  }
  if (application.status !== "PENDING") {
    throw new OperatorApplicationNotPendingError();
  }

  const now = new Date();
  const rejected = await operators.findOneAndUpdate(
    { _id: operatorId, status: "PENDING" },
    {
      $set: {
        status: "REJECTED",
        rejectionReason,
        reviewedBy: adminUserId,
        reviewedAt: now,
        updatedAt: now,
      },
    },
    { returnDocument: "after" },
  );

  if (!rejected) {
    // A concurrent operation changed the status between the read and the update.
    throw new OperatorApplicationNotPendingError();
  }

  return serializeOperator(rejected);
}
