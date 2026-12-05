import { ObjectId } from "mongodb";
import type { Document, Filter } from "mongodb";

import { getDatabase } from "../config/db.js";
import { OPERATORS_COLLECTION, type OperatorDocument } from "../types/operator.js";
import {
  OPERATOR_MEMBERSHIPS_COLLECTION,
  type OperatorMembershipDocument,
  type OperatorMembershipRole,
} from "../types/operator-membership.js";
import { OPERATOR_INVITATION_ROLES } from "../types/operator-invitation.js";
import { betterAuthUserFilter, isObjectIdString } from "../utils/identifiers.js";

const BETTER_AUTH_USER_COLLECTION = "user";
const STAFF_ROLES: readonly OperatorMembershipRole[] = [...OPERATOR_INVITATION_ROLES];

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

export interface OperatorStaffMember {
  id: string;
  name: string;
  email: string;
  role: OperatorMembershipRole;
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
  role: OperatorMembershipRole;
  status: "REMOVED";
  removedAt: string;
}

export interface ListOperatorStaffParams {
  page: number;
  limit: number;
}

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

function serializeStaffMember(
  document: Document,
  membership: OperatorMembershipDocument,
): OperatorStaffMember {
  return {
    id: documentIdHex(document),
    name: stringField(document.name),
    email: stringField(document.email),
    role: membership.role,
    createdAt: dateField(membership.createdAt),
  };
}

/**
 * Confirms this actor is an ACTIVE owner of the requested operator.
 * No global user role or company pointer is used for authorization.
 * A suspended operator can still be offboarded.
 */
async function resolveOwnedOperatorAsync(
  operatorId: string,
  actorUserId: string,
): Promise<OperatorDocument> {
  if (!isObjectIdString(operatorId)) {
    throw new OperatorStaffOperatorNotFoundError();
  }
  if (!isObjectIdString(actorUserId)) {
    throw new OperatorStaffOwnerMismatchError();
  }

  const database = getDatabase();
  const operator = await database
    .collection<OperatorDocument>(OPERATORS_COLLECTION)
    .findOne({ _id: new ObjectId(operatorId) });

  if (!operator) throw new OperatorStaffOperatorNotFoundError();

  const membership = await database
    .collection<OperatorMembershipDocument>(OPERATOR_MEMBERSHIPS_COLLECTION)
    .findOne({
      operatorId: operator._id,
      userId: new ObjectId(actorUserId),
      role: "OPERATOR_OWNER",
      status: "ACTIVE",
    });

  if (!membership) throw new OperatorStaffOwnerMismatchError();
  return operator;
}

/** Paginated staff listing based on ACTIVE company memberships. */
export async function listOperatorStaff(
  actorUserId: string,
  operatorId: string,
  params: ListOperatorStaffParams,
): Promise<ListOperatorStaffResult> {
  const operator = await resolveOwnedOperatorAsync(operatorId, actorUserId);
  const memberships = getDatabase().collection<OperatorMembershipDocument>(
    OPERATOR_MEMBERSHIPS_COLLECTION,
  );
  const users = getDatabase().collection<Document>(BETTER_AUTH_USER_COLLECTION);
  const filter: Filter<OperatorMembershipDocument> = {
    operatorId: operator._id,
    status: "ACTIVE",
    role: { $in: [...STAFF_ROLES] },
  };

  const [membershipDocs, total] = await Promise.all([
    memberships
      .find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((params.page - 1) * params.limit)
      .limit(params.limit)
      .toArray(),
    memberships.countDocuments(filter),
  ]);

  const userIds = membershipDocs.map((membership) => membership.userId);
  const userDocs = userIds.length > 0
    ? await users.find({ _id: { $in: userIds } }).toArray()
    : [];
  const usersById = new Map(
    userDocs.map((user) => [documentIdHex(user), user]),
  );

  const items = membershipDocs.flatMap((membership) => {
    const user = usersById.get(membership.userId.toHexString());
    return user ? [serializeStaffMember(user, membership)] : [];
  });

  return {
    items,
    pagination: {
      page: params.page,
      limit: params.limit,
      total,
      totalPages: Math.ceil(total / params.limit),
    },
  };
}

/**
 * Removes only this company relationship. The global Better Auth user, its
 * account role, other company memberships, credentials and sessions are intact.
 */
export async function removeOperatorStaff(
  actorUserId: string,
  operatorId: string,
  staffUserId: string,
): Promise<RemovedOperatorStaffMember> {
  const operator = await resolveOwnedOperatorAsync(operatorId, actorUserId);

  if (!isObjectIdString(staffUserId)) {
    throw new InvalidStaffUserIdError();
  }

  const database = getDatabase();
  const memberships = database.collection<OperatorMembershipDocument>(
    OPERATOR_MEMBERSHIPS_COLLECTION,
  );
  const users = database.collection<Document>(BETTER_AUTH_USER_COLLECTION);
  const parsedUserId = new ObjectId(staffUserId);

  const targetMembership = await memberships.findOne({
    operatorId: operator._id,
    userId: parsedUserId,
  });

  if (!targetMembership || targetMembership.status === "REMOVED") {
    throw new OperatorStaffMemberNotFoundError();
  }
  if (targetMembership.role === "OPERATOR_OWNER") {
    throw new OperatorStaffOwnerRemovalError();
  }
  if (!STAFF_ROLES.includes(targetMembership.role)) {
    throw new OperatorStaffNotRemovableError();
  }

  const targetUser = await users.findOne(betterAuthUserFilter(staffUserId));
  if (!targetUser) {
    throw new OperatorStaffMemberNotFoundError();
  }

  const now = new Date();
  const removal = await memberships.updateOne(
    {
      _id: targetMembership._id,
      operatorId: operator._id,
      userId: parsedUserId,
      status: { $in: ["ACTIVE", "SUSPENDED"] },
      role: { $in: [...STAFF_ROLES] },
    },
    {
      $set: {
        status: "REMOVED",
        removedAt: now,
        updatedAt: now,
      },
      $unset: { suspendedAt: "" },
    },
  );

  if (removal.matchedCount !== 1) {
    throw new OperatorStaffRemovalConflictError();
  }

  return {
    id: documentIdHex(targetUser),
    name: stringField(targetUser.name),
    email: stringField(targetUser.email),
    role: targetMembership.role,
    status: "REMOVED",
    removedAt: now.toISOString(),
  };
}
