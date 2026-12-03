import { ObjectId } from "mongodb";
import type { Document, Filter } from "mongodb";

import { getClient, getDatabase } from "../config/db.js";
import {
  OPERATORS_COLLECTION,
  type OperatorDocument,
  type OperatorStatus,
  type SerializedOperator,
} from "../types/operator.js";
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
 * Approves a PENDING application and promotes its applicant atomically.
 *
 * Both writes run in one transaction with majority write concern:
 * - `operators`: PENDING -> APPROVED (+ review/owner metadata)
 * - `user`: PASSENGER -> OPERATOR_OWNER (+ operatorId = operator hex id)
 *
 * If the applicant cannot be promoted, the callback throws, the transaction
 * aborts, and the operator remains PENDING. The conditional status filter
 * prevents duplicate approvals (a concurrent change yields a retry or
 * OperatorApplicationNotPendingError).
 */
export async function approveOperatorApplication(
  id: string,
  adminUserId: string,
): Promise<SerializedOperator> {
  const operatorId = parseOperatorId(id);
  const database = getDatabase();
  const operators = database.collection<OperatorDocument>(OPERATORS_COLLECTION);
  const users = database.collection<Document>(BETTER_AUTH_USER_COLLECTION);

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

        const userUpdate = await users.updateOne(
          { ...betterAuthUserFilter(application.applicantUserId), role: "PASSENGER" },
          {
            $set: {
              role: "OPERATOR_OWNER",
              operatorId: application._id.toHexString(),
              updatedAt: now,
            },
          },
          { session },
        );

        // Exactly one PASSENGER user must be promoted; otherwise abort so the
        // operator stays PENDING.
        if (userUpdate.matchedCount !== 1) {
          throw new OperatorApplicantNotPromotableError();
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
