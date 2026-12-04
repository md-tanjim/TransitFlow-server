import { ObjectId } from "mongodb";
import type { Document, Filter } from "mongodb";

import type { UserRole } from "../config/auth.js";
import { getDatabase } from "../config/db.js";
import { OPERATORS_COLLECTION, type OperatorDocument } from "../types/operator.js";
import { OPERATOR_INVITATION_ROLES } from "../types/operator-invitation.js";
import { betterAuthUserFilter, isObjectIdString } from "../utils/identifiers.js";

const BETTER_AUTH_USER_COLLECTION = "user";

/**
 * Staff roles an owner may view and remove. Reuses the invitation role set so
 * staff membership and invitations can never drift apart. Note there is no
 * hierarchy: `OPERATOR_OWNER` is never part of this list.
 */
const STAFF_ROLES: readonly string[] = [...OPERATOR_INVITATION_ROLES];

// ---------------------------------------------------------------------------
// Domain errors (HTTP mapping is the controller's responsibility)
// ---------------------------------------------------------------------------

export class OperatorStaffOperatorNotFoundError extends Error {
  constructor(message = "Operator not found") {
    super(message);
    this.name = "OperatorStaffOperatorNotFoundError";
  }
}

export class OperatorStaffOwnerMismatchError extends Error {
  constructor(message = "You do not have access to this operator") {
    super(message);
    this.name = "OperatorStaffOwnerMismatchError";
  }
}

export class OperatorStaffMemberNotFoundError extends Error {
  constructor(message = "Staff member not found") {
    super(message);
    this.name = "OperatorStaffMemberNotFoundError";
  }
}

export class OperatorStaffOwnerRemovalError extends Error {
  constructor(message = "The operator owner cannot be removed") {
    super(message);
    this.name = "OperatorStaffOwnerRemovalError";
  }
}

export class OperatorStaffNotRemovableError extends Error {
  constructor(message = "This account is not an eligible staff member") {
    super(message);
    this.name = "OperatorStaffNotRemovableError";
  }
}

export class OperatorStaffRemovalConflictError extends Error {
  constructor(message = "The staff member could not be removed") {
    super(message);
    this.name = "OperatorStaffRemovalConflictError";
  }
}

export class InvalidStaffUserIdError extends Error {
  constructor(message = "Invalid staff user id") {
    super(message);
    this.name = "InvalidStaffUserIdError";
  }
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Deliberately minimal: no password hashes, accounts, sessions or tokens. */
export interface OperatorStaffMember {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  createdAt: string;
}

export interface OperatorStaffPagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ListOperatorStaffResult {
  items: OperatorStaffMember[];
  pagination: OperatorStaffPagination;
}

export interface RemovedOperatorStaffMember {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  previousRole: UserRole;
  operatorId: string | null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function stringField(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function documentIdHex(document: Document): string {
  const id = document._id;
  if (id instanceof ObjectId) return id.toHexString();
  return String(id ?? "");
}

function dateField(value: unknown): string {
  return value instanceof Date ? value.toISOString() : "";
}

/**
 * Projects a raw Better Auth user document onto the public staff DTO.
 * Only the five allowed fields are copied — everything else (credentials,
 * accounts, sessions, verification tokens) stays out of the response.
 */
function serializeStaffMember(document: Document): OperatorStaffMember {
  return {
    id: documentIdHex(document),
    name: stringField(document.name),
    email: stringField(document.email),
    role: stringField(document.role) as UserRole,
    createdAt: dateField(document.createdAt),
  };
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

export interface ListOperatorStaffParams {
  page: number;
  limit: number;
}

/** Paginated, newest-first staff listing scoped to the owner's operator. */
export async function listOperatorStaff(
  ownerUserId: string,
  operatorId: string,
  params: ListOperatorStaffParams,
): Promise<ListOperatorStaffResult> {
  const operator = await resolveOwnedOperatorAsync(operatorId, ownerUserId);

  const users = getDatabase().collection<Document>(BETTER_AUTH_USER_COLLECTION);
  const filter: Filter<Document> = {
    operatorId: operator._id.toHexString(),
    role: { $in: STAFF_ROLES },
  };

  const [documents, total] = await Promise.all([
    users
      .find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((params.page - 1) * params.limit)
      .limit(params.limit)
      .toArray(),
    users.countDocuments(filter),
  ]);

  return {
    items: documents.map(serializeStaffMember),
    pagination: {
      page: params.page,
      limit: params.limit,
      total,
      totalPages: Math.ceil(total / params.limit),
    },
  };
}

/**
 * Resolves the operator referenced by the session and asserts ownership.
 *
 * There is deliberately no `status` check: an owner must still be able to list
 * and remove staff for a suspended operator so administrative offboarding is
 * possible. The operator must exist and its `ownerUserId` must match.
 */
async function resolveOwnedOperatorAsync(
  operatorId: string,
  ownerUserId: string,
): Promise<OperatorDocument> {
  if (!isObjectIdString(operatorId)) {
    throw new OperatorStaffOperatorNotFoundError();
  }

  const operator = await getDatabase()
    .collection<OperatorDocument>(OPERATORS_COLLECTION)
    .findOne({ _id: new ObjectId(operatorId) });

  if (!operator) {
    throw new OperatorStaffOperatorNotFoundError();
  }
  if (operator.ownerUserId !== ownerUserId) {
    throw new OperatorStaffOwnerMismatchError();
  }
  return operator;
}

/**
 * Removes a staff member from the owner's operator.
 *
 * The Better Auth account is not deleted: the role is reset to PASSENGER and
 * `operatorId` is unset, so the person keeps their account, bookings and any
 * other records. The conditional filter guarantees only one concurrent removal
 * can succeed, and the owner is protected from removal.
 */
export async function removeOperatorStaff(
  ownerUserId: string,
  operatorId: string,
  staffUserId: string,
): Promise<RemovedOperatorStaffMember> {
  const operator = await resolveOwnedOperatorAsync(operatorId, ownerUserId);

  if (!isObjectIdString(staffUserId)) {
    throw new InvalidStaffUserIdError();
  }

  const users = getDatabase().collection<Document>(BETTER_AUTH_USER_COLLECTION);
  const operatorIdHex = operator._id.toHexString();

  // Scoped by both the user id and the operator id so staff belonging to
  // another operator are reported as not found (no existence disclosure).
  const target = await users.findOne({
    ...betterAuthUserFilter(staffUserId),
    operatorId: operatorIdHex,
  });
  if (!target) {
    throw new OperatorStaffMemberNotFoundError();
  }

  const currentRole = stringField(target.role);
  if (currentRole === "OPERATOR_OWNER") {
    throw new OperatorStaffOwnerRemovalError();
  }
  if (!STAFF_ROLES.includes(currentRole)) {
    throw new OperatorStaffNotRemovableError();
  }

  const now = new Date();
  const removal = await users.updateOne(
    {
      ...betterAuthUserFilter(staffUserId),
      operatorId: operatorIdHex,
      role: { $in: STAFF_ROLES },
    },
    {
      $set: { role: "PASSENGER", updatedAt: now },
      $unset: { operatorId: "" },
    },
  );

  if (removal.matchedCount !== 1) {
    // A concurrent removal already completed — never report a double transition.
    throw new OperatorStaffRemovalConflictError();
  }

  return {
    id: documentIdHex(target),
    name: stringField(target.name),
    email: stringField(target.email),
    role: "PASSENGER",
    previousRole: currentRole as UserRole,
    operatorId: null,
  };
}
