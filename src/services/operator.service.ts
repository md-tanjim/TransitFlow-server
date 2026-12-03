import { MongoServerError, ObjectId } from "mongodb";

import { getDatabase } from "../config/db.js";
import type { RegisterOperatorInput } from "../validations/operator.validation.js";
import {
  ACTIVE_OPERATOR_STATUSES,
  OPERATORS_COLLECTION,
  type OperatorDocument,
  type SerializedOperator,
} from "../types/operator.js";

export type DuplicateReason = "APPLICANT" | "REGISTRATION";

export class DuplicateApplicationError extends Error {
  readonly reason: DuplicateReason;

  constructor(reason: DuplicateReason = "APPLICANT") {
    super(
      reason === "REGISTRATION"
        ? "This registration number is already in use by an active operator"
        : "An application already exists or is already pending",
    );
    this.name = "DuplicateApplicationError";
    this.reason = reason;
  }
}

function activeStatusFilter() {
  return { $in: [...ACTIVE_OPERATOR_STATUSES] };
}

// Index names defined in src/config/indexes.ts.
const REGISTRATION_INDEX_NAMES = ["uniq_active_registration", "uniq_pending_registration"];
const APPLICANT_INDEX_NAMES = ["uniq_pending_applicant"];

/**
 * Classifies a duplicate-key (11000) error.
 *
 * Returns null when the conflict cannot be confidently attributed, so callers
 * can rethrow it as an unexpected error instead of mislabeling it as APPLICANT.
 */
export function duplicateReasonFromError(error: MongoServerError): DuplicateReason | null {
  const keyPattern = (error as { keyPattern?: Record<string, unknown> }).keyPattern;
  if (keyPattern) {
    if ("registrationNumber" in keyPattern) return "REGISTRATION";
    if ("applicantUserId" in keyPattern) return "APPLICANT";
  }

  // Fallback for drivers/servers that omit keyPattern: match the known index name.
  const message = error.message ?? "";
  if (REGISTRATION_INDEX_NAMES.some((name) => message.includes(name))) {
    return "REGISTRATION";
  }
  if (APPLICANT_INDEX_NAMES.some((name) => message.includes(name))) {
    return "APPLICANT";
  }

  return null;
}

export function serializeOperator(doc: OperatorDocument): SerializedOperator {
  const serialized: SerializedOperator = {
    id: doc._id.toHexString(),
    companyName: doc.companyName,
    registrationNumber: doc.registrationNumber,
    contactEmail: doc.contactEmail,
    contactPhone: doc.contactPhone,
    address: doc.address,
    status: doc.status,
    applicantUserId: doc.applicantUserId,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };

  if (doc.reviewedBy !== undefined) serialized.reviewedBy = doc.reviewedBy;
  if (doc.reviewedAt !== undefined) serialized.reviewedAt = doc.reviewedAt.toISOString();
  if (doc.rejectionReason !== undefined) serialized.rejectionReason = doc.rejectionReason;

  return serialized;
}

/**
 * Creates a new PENDING operator application for the authenticated user.
 *
 * The applicantUserId always comes from the session, never the request body.
 * Uniqueness is enforced by the partial unique indexes; these checks give a
 * friendlier early response, but the DB is the final authority (and handles
 * concurrent submissions).
 *
 * Rules:
 * - A user with a PENDING/APPROVED/SUSPENDED application cannot submit again.
 * - A registration number held by a PENDING/APPROVED/SUSPENDED operator cannot
 *   be reused by anyone.
 * - REJECTED applications reserve nothing and are preserved.
 *
 * Intentionally does NOT modify the Better Auth user (role/operatorId).
 */
export async function registerOperator(
  input: RegisterOperatorInput,
  applicantUserId: string,
): Promise<SerializedOperator> {
  const operators = getDatabase().collection<OperatorDocument>(OPERATORS_COLLECTION);

  const blockingApplicant = await operators.findOne({
    applicantUserId,
    status: activeStatusFilter(),
  });
  if (blockingApplicant) {
    throw new DuplicateApplicationError("APPLICANT");
  }

  const registrationOwner = await operators.findOne({
    registrationNumber: input.registrationNumber,
    status: activeStatusFilter(),
  });
  if (registrationOwner) {
    throw new DuplicateApplicationError("REGISTRATION");
  }

  const now = new Date();
  const document: OperatorDocument = {
    _id: new ObjectId(),
    companyName: input.companyName,
    registrationNumber: input.registrationNumber,
    contactEmail: input.contactEmail,
    contactPhone: input.contactPhone,
    address: input.address,
    status: "PENDING",
    applicantUserId,
    createdAt: now,
    updatedAt: now,
  };

  try {
    await operators.insertOne(document);
  } catch (error) {
    // Duplicate key => concurrent pending app for the same applicant or the
    // same active registration number. Only map errors we can identify; an
    // unrecognized 11000 is rethrown for the centralized error handler.
    if (error instanceof MongoServerError && error.code === 11000) {
      const reason = duplicateReasonFromError(error);
      if (reason !== null) {
        throw new DuplicateApplicationError(reason);
      }
    }
    throw error;
  }

  return serializeOperator(document);
}

/**
 * Returns the authenticated applicant's most recent application, or null.
 * Scoped strictly to the given applicantUserId (never a client-supplied one).
 */
export async function getMyApplication(
  applicantUserId: string,
): Promise<SerializedOperator | null> {
  const operators = getDatabase().collection<OperatorDocument>(OPERATORS_COLLECTION);

  const doc = await operators.findOne(
    { applicantUserId },
    { sort: { createdAt: -1 } },
  );

  return doc ? serializeOperator(doc) : null;
}
