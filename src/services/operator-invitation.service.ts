import { MongoServerError, ObjectId } from "mongodb";
import type { Document, Filter } from "mongodb";

import { getClient, getDatabase } from "../config/db.js";
import {
  OPERATORS_COLLECTION,
  type OperatorDocument,
} from "../types/operator.js";
import {
  OPERATOR_INVITATION_ROLES,
  OPERATOR_INVITATIONS_COLLECTION,
  type OperatorInvitationDocument,
  type OperatorInvitationRole,
  type OperatorInvitationStatus,
  type SerializedOperatorInvitation,
} from "../types/operator-invitation.js";
import {
  OPERATOR_MEMBERSHIP_ROLES,
  OPERATOR_MEMBERSHIPS_COLLECTION,
  type OperatorMembershipDocument,
  type OperatorMembershipRole,
} from "../types/operator-membership.js";
import {
  calculateInvitationExpiry,
  getEffectiveInvitationStatus,
} from "../utils/invitation.js";
import { betterAuthUserFilter, isObjectIdString } from "../utils/identifiers.js";
import { generateInvitationToken, hashInvitationToken } from "../utils/token.js";
import type {
  CreateOperatorInvitationInput,
  ListOperatorInvitationsQuery,
} from "../validations/operator-invitation.validation.js";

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

export class OperatorNotFoundError extends Error {
  constructor(message = "Operator not found") {
    super(message);
    this.name = "OperatorNotFoundError";
  }
}

export class OperatorNotApprovedError extends Error {
  constructor(message = "Operator is not approved") {
    super(message);
    this.name = "OperatorNotApprovedError";
  }
}

export class OwnerOperatorMismatchError extends Error {
  constructor(message = "You do not have access to this operator") {
    super(message);
    this.name = "OwnerOperatorMismatchError";
  }
}

export class InvalidInvitationRoleError extends Error {
  constructor(message = "Invalid invitation role") {
    super(message);
    this.name = "InvalidInvitationRoleError";
  }
}

export class InviteOwnEmailError extends Error {
  constructor(message = "You cannot invite your own email address") {
    super(message);
    this.name = "InviteOwnEmailError";
  }
}

export class UserAlreadyAssignedToOperatorError extends Error {
  constructor(message = "This user already belongs to this operator") {
    super(message);
    this.name = "UserAlreadyAssignedToOperatorError";
  }
}

export class UserRoleIncompatibleError extends Error {
  constructor(message = "This user's role cannot be changed through an invitation") {
    super(message);
    this.name = "UserRoleIncompatibleError";
  }
}

export class DuplicatePendingInvitationError extends Error {
  constructor(message = "A pending invitation already exists for this email") {
    super(message);
    this.name = "DuplicatePendingInvitationError";
  }
}

export class InvitationNotFoundError extends Error {
  constructor(message = "Invitation not found") {
    super(message);
    this.name = "InvitationNotFoundError";
  }
}

export class InvitationNotPendingError extends Error {
  constructor(message = "Invitation is no longer pending") {
    super(message);
    this.name = "InvitationNotPendingError";
  }
}

export class InvitationExpiredError extends Error {
  constructor(message = "Invitation has expired") {
    super(message);
    this.name = "InvitationExpiredError";
  }
}

export class InvalidInvitationTokenError extends Error {
  constructor(message = "Invitation not found") {
    super(message);
    this.name = "InvalidInvitationTokenError";
  }
}

// ---------------------------------------------------------------------------
// Acceptance domain errors (Stage 3)
// ---------------------------------------------------------------------------

export class InvitationEmailMismatchError extends Error {
  constructor(message = "This invitation was issued to a different email address") {
    super(message);
    this.name = "InvitationEmailMismatchError";
  }
}

export class InvitationEmailNotVerifiedError extends Error {
  constructor(message = "You must verify your email address before accepting an invitation") {
    super(message);
    this.name = "InvitationEmailNotVerifiedError";
  }
}

export class InvitationUserNotFoundError extends Error {
  constructor(message = "User not found") {
    super(message);
    this.name = "InvitationUserNotFoundError";
  }
}

export class InvitationUserAlreadyAssignedError extends Error {
  constructor(message = "You already belong to this operator") {
    super(message);
    this.name = "InvitationUserAlreadyAssignedError";
  }
}

export class InvitationUserRoleConflictError extends Error {
  constructor(message = "Your account role cannot accept this invitation") {
    super(message);
    this.name = "InvitationUserRoleConflictError";
  }
}

export class InvitationOperatorNotApprovedError extends Error {
  constructor(message = "This operator is not approved") {
    super(message);
    this.name = "InvitationOperatorNotApprovedError";
  }
}

export class InvitationAcceptanceConflictError extends Error {
  constructor(message = "The invitation could not be accepted") {
    super(message);
    this.name = "InvitationAcceptanceConflictError";
  }
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface CreatedOperatorInvitation {
  invitation: SerializedOperatorInvitation;
  /** Raw token, returned exactly once at creation. Never stored or logged. */
  token: string;
}

export interface OperatorInvitationPagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ListOperatorInvitationsResult {
  items: SerializedOperatorInvitation[];
  pagination: OperatorInvitationPagination;
}

export interface PublicInvitationMetadata {
  email: string;
  role: OperatorInvitationRole;
  status: OperatorInvitationStatus;
  expiresAt: string;
  companyName: string;
}

export interface AcceptedOperatorInvitation {
  invitation: SerializedOperatorInvitation;
  role: OperatorInvitationRole;
  operatorId: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function parseOperatorIdOrThrow(operatorId: string): ObjectId {
  if (!isObjectIdString(operatorId)) {
    throw new InvalidOperatorIdError();
  }
  return new ObjectId(operatorId);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function serializeInvitation(
  doc: OperatorInvitationDocument,
  status: OperatorInvitationStatus = doc.status,
): SerializedOperatorInvitation {
  const serialized: SerializedOperatorInvitation = {
    id: doc._id.toHexString(),
    operatorId: doc.operatorId.toHexString(),
    email: doc.email,
    role: doc.role,
    status,
    invitedBy: doc.invitedBy,
    expiresAt: doc.expiresAt.toISOString(),
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };

  if (doc.acceptedAt !== undefined) serialized.acceptedAt = doc.acceptedAt.toISOString();
  if (doc.acceptedBy !== undefined) serialized.acceptedBy = doc.acceptedBy;
  if (doc.revokedAt !== undefined) serialized.revokedAt = doc.revokedAt.toISOString();
  if (doc.revokedBy !== undefined) serialized.revokedBy = doc.revokedBy;
  if (doc.revokeReason !== undefined) serialized.revokeReason = doc.revokeReason;

  return serialized;
}

/**
 * Persists EXPIRED on pending invitations past their expiry for a filter.
 * This frees the pending-uniqueness slot so a re-invitation is possible.
 */
async function expireStalePendingInvitations(
  filter: Filter<OperatorInvitationDocument>,
  now: Date,
): Promise<number> {
  const invitations = getDatabase().collection<OperatorInvitationDocument>(
    OPERATOR_INVITATIONS_COLLECTION,
  );

  const result = await invitations.updateMany(
    { ...filter, status: "PENDING", expiresAt: { $lte: now } },
    { $set: { status: "EXPIRED", updatedAt: now } },
  );
  return result.modifiedCount;
}

async function loadOperator(operatorId: ObjectId): Promise<OperatorDocument> {
  const operator = await getDatabase()
    .collection<OperatorDocument>(OPERATORS_COLLECTION)
    .findOne({ _id: operatorId });

  if (!operator) {
    throw new OperatorNotFoundError();
  }
  return operator;
}

/** Asserts the operator is APPROVED and owned by the authenticated owner. */
function assertOwnerOperator(operator: OperatorDocument, ownerUserId: string): void {
  if (operator.ownerUserId !== ownerUserId) {
    throw new OwnerOperatorMismatchError();
  }
  if (operator.status !== "APPROVED") {
    throw new OperatorNotApprovedError();
  }
}

function isDuplicatePendingInvitationError(error: MongoServerError): boolean {
  const keyPattern = (error as { keyPattern?: Record<string, unknown> }).keyPattern;
  if (keyPattern && "operatorId" in keyPattern && "email" in keyPattern) {
    return true;
  }
  const message = error.message ?? "";
  return message.includes("uniq_pending_invitation_operator_email");
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

/**
 * Creates a PENDING invitation for the owner's operator.
 *
 * The operator is resolved by id but ownership is re-verified server-side.
 * Only the SHA-256 token hash is stored — the raw token is returned once.
 */
export async function createOperatorInvitation(
  ownerUserId: string,
  operatorId: string,
  input: CreateOperatorInvitationInput,
): Promise<CreatedOperatorInvitation> {
  const parsedOperatorId = parseOperatorIdOrThrow(operatorId);
  const operator = await loadOperator(parsedOperatorId);
  assertOwnerOperator(operator, ownerUserId);

  const database = getDatabase();
  const invitations = database.collection<OperatorInvitationDocument>(
    OPERATOR_INVITATIONS_COLLECTION,
  );
  const users = database.collection<Document>(BETTER_AUTH_USER_COLLECTION);

  const email = input.email.trim().toLowerCase();

  // Service-level defense in depth on top of the Zod enum.
  if (!OPERATOR_INVITATION_ROLES.includes(input.role)) {
    throw new InvalidInvitationRoleError();
  }

  const owner = await users.findOne(betterAuthUserFilter(ownerUserId));
  const ownerEmail =
    typeof owner?.email === "string" ? owner.email.trim().toLowerCase() : null;
  if (ownerEmail !== null && ownerEmail === email) {
    throw new InviteOwnEmailError();
  }

  // Case-insensitive lookup: Better Auth may not normalize stored emails.
  const existingUser = await users.findOne({
    email: { $regex: `^${escapeRegex(email)}$`, $options: "i" },
  });
  if (existingUser) {
    await assertUserCanBeInvitedToOperator(existingUser, parsedOperatorId);
  }

  const now = new Date();

  // Free the pending-uniqueness slot: the unique partial index only excludes
  // non-PENDING documents, so an expired-but-still-PENDING row would otherwise
  // block a re-invitation forever.
  await expireStalePendingInvitations({ operatorId: parsedOperatorId, email }, now);

  const token = generateInvitationToken();
  const document: OperatorInvitationDocument = {
    _id: new ObjectId(),
    operatorId: parsedOperatorId,
    email,
    role: input.role,
    tokenHash: hashInvitationToken(token),
    status: "PENDING",
    invitedBy: ownerUserId,
    expiresAt: calculateInvitationExpiry(now),
    createdAt: now,
    updatedAt: now,
  };

  try {
    await invitations.insertOne(document);
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000) {
      // Only the pending operator+email index maps to a duplicate invitation;
      // any other 11000 is unexpected and rethrown.
      if (isDuplicatePendingInvitationError(error)) {
        throw new DuplicatePendingInvitationError();
      }
    }
    throw error;
  }

  return { invitation: serializeInvitation(document), token };
}

/** Paginated, newest-first listing scoped to the owner's operator. */
export async function listOperatorInvitations(
  ownerUserId: string,
  operatorId: string,
  params: ListOperatorInvitationsQuery,
): Promise<ListOperatorInvitationsResult> {
  const parsedOperatorId = parseOperatorIdOrThrow(operatorId);
  const operator = await loadOperator(parsedOperatorId);
  assertOwnerOperator(operator, ownerUserId);

  const invitations = getDatabase().collection<OperatorInvitationDocument>(
    OPERATOR_INVITATIONS_COLLECTION,
  );

  const now = new Date();
  await expireStalePendingInvitations({ operatorId: parsedOperatorId }, now);

  const filter: Filter<OperatorInvitationDocument> = {
    operatorId: parsedOperatorId,
    ...(params.status ? { status: params.status } : {}),
  };

  const [documents, total] = await Promise.all([
    invitations
      .find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((params.page - 1) * params.limit)
      .limit(params.limit)
      .toArray(),
    invitations.countDocuments(filter),
  ]);

  return {
    items: documents.map((doc) => serializeInvitation(doc)),
    pagination: {
      page: params.page,
      limit: params.limit,
      total,
      totalPages: Math.ceil(total / params.limit),
    },
  };
}

/** Returns one invitation scoped to the owner's operator, or throws 404. */
export async function getOperatorInvitationById(
  ownerUserId: string,
  operatorId: string,
  invitationId: string,
): Promise<SerializedOperatorInvitation> {
  const parsedOperatorId = parseOperatorIdOrThrow(operatorId);
  const operator = await loadOperator(parsedOperatorId);
  assertOwnerOperator(operator, ownerUserId);

  if (!isObjectIdString(invitationId)) {
    throw new InvitationNotFoundError();
  }

  const invitations = getDatabase().collection<OperatorInvitationDocument>(
    OPERATOR_INVITATIONS_COLLECTION,
  );

  const now = new Date();
  await expireStalePendingInvitations({ operatorId: parsedOperatorId }, now);

  const doc = await invitations.findOne({
    _id: new ObjectId(invitationId),
    operatorId: parsedOperatorId,
  });

  if (!doc) {
    throw new InvitationNotFoundError();
  }

  return serializeInvitation(doc, getEffectiveInvitationStatus(doc, now));
}

/**
 * Revokes a PENDING invitation belonging to the owner's operator.
 * Distinguishes a missing invitation from a non-pending/expired one.
 */
export async function revokeOperatorInvitation(
  ownerUserId: string,
  operatorId: string,
  invitationId: string,
): Promise<SerializedOperatorInvitation> {
  const parsedOperatorId = parseOperatorIdOrThrow(operatorId);
  const operator = await loadOperator(parsedOperatorId);
  assertOwnerOperator(operator, ownerUserId);

  if (!isObjectIdString(invitationId)) {
    throw new InvitationNotFoundError();
  }

  const invitations = getDatabase().collection<OperatorInvitationDocument>(
    OPERATOR_INVITATIONS_COLLECTION,
  );
  const parsedInvitationId = new ObjectId(invitationId);
  const now = new Date();

  const existing = await invitations.findOne({
    _id: parsedInvitationId,
    operatorId: parsedOperatorId,
  });
  if (!existing) {
    throw new InvitationNotFoundError();
  }
  if (existing.status === "EXPIRED") {
    throw new InvitationExpiredError();
  }
  if (existing.status !== "PENDING") {
    throw new InvitationNotPendingError();
  }
  if (existing.expiresAt.getTime() <= now.getTime()) {
    await invitations.updateOne(
      { _id: parsedInvitationId, operatorId: parsedOperatorId, status: "PENDING" },
      { $set: { status: "EXPIRED", updatedAt: now } },
    );
    throw new InvitationExpiredError();
  }

  const revoked = await invitations.findOneAndUpdate(
    {
      _id: parsedInvitationId,
      operatorId: parsedOperatorId,
      status: "PENDING",
      expiresAt: { $gt: now },
    },
    {
      $set: {
        status: "REVOKED",
        revokedAt: now,
        revokedBy: ownerUserId,
        updatedAt: now,
      },
    },
    { returnDocument: "after" },
  );

  if (!revoked) {
    // Lost a race with acceptance/revocation, or it expired in between.
    const current = await invitations.findOne({
      _id: parsedInvitationId,
      operatorId: parsedOperatorId,
    });
    if (!current) throw new InvitationNotFoundError();
    if (current.status === "EXPIRED") throw new InvitationExpiredError();
    throw new InvitationNotPendingError();
  }

  return serializeInvitation(revoked);
}

/**
 * Public metadata lookup by raw token. Returns safe fields only — never the
 * raw token or its hash. Expired pending invitations are persisted as EXPIRED.
 */
export async function getInvitationByToken(
  token: string,
): Promise<PublicInvitationMetadata> {
  const invitations = getDatabase().collection<OperatorInvitationDocument>(
    OPERATOR_INVITATIONS_COLLECTION,
  );

  const now = new Date();
  const doc = await invitations.findOne({ tokenHash: hashInvitationToken(token) });
  if (!doc) {
    throw new InvalidInvitationTokenError();
  }

  let status = doc.status;
  if (doc.status === "PENDING" && doc.expiresAt.getTime() <= now.getTime()) {
    const updated = await invitations.updateOne(
      { _id: doc._id, status: "PENDING", expiresAt: { $lte: now } },
      { $set: { status: "EXPIRED", updatedAt: now } },
    );
    if (updated.modifiedCount === 1) {
      status = "EXPIRED";
    } else {
      const refreshed = await invitations.findOne({ _id: doc._id });
      status = refreshed ? getEffectiveInvitationStatus(refreshed, now) : "EXPIRED";
    }
  }

  const operator = await getDatabase()
    .collection<OperatorDocument>(OPERATORS_COLLECTION)
    .findOne({ _id: doc.operatorId });

  return {
    email: doc.email,
    role: doc.role,
    status,
    expiresAt: doc.expiresAt.toISOString(),
    companyName: operator?.companyName ?? "",
  };
}

/**
 * Normalizes an email for comparison (trim + lowercase).
 */
function normalizeEmail(value: unknown): string | null {
  return typeof value === "string" ? value.trim().toLowerCase() : null;
}

/**
 * True when a stored operatorId is absent/null (i.e. the account has no
 * legacy company assignment). An empty string is invalid and fails closed.
 */
function isUnassignedOperatorId(value: unknown): boolean {
  return value === undefined || value === null;
}

function isOperatorMembershipRole(value: unknown): value is OperatorMembershipRole {
  return (
    typeof value === "string" &&
    (OPERATOR_MEMBERSHIP_ROLES as readonly string[]).includes(value)
  );
}

/** Resolves Better Auth's logical user id to the ObjectId stored by its adapter. */
function getStoredUserObjectId(user: Document): ObjectId | null {
  const storedId = user._id ?? user.id;
  if (storedId instanceof ObjectId) return storedId;
  if (isObjectIdString(storedId)) return new ObjectId(storedId);
  return null;
}

/**
 * Allows an existing account to be invited to another operator while keeping
 * its existing company relationship intact. Memberships already attached to
 * the target operator (except REMOVED ones) are rejected.
 */
async function assertUserCanBeInvitedToOperator(
  user: Document,
  targetOperatorId: ObjectId,
): Promise<void> {
  const userId = getStoredUserObjectId(user);
  if (!userId) {
    throw new UserRoleIncompatibleError();
  }

  const memberships = getDatabase().collection<OperatorMembershipDocument>(
    OPERATOR_MEMBERSHIPS_COLLECTION,
  );
  const existingMembership = await memberships.findOne({
    userId,
    operatorId: targetOperatorId,
  });

  if (existingMembership && existingMembership.status !== "REMOVED") {
    throw new UserAlreadyAssignedToOperatorError();
  }

  const legacyOperatorId = user.operatorId;

  if (user.role === "PASSENGER") {
    if (isUnassignedOperatorId(legacyOperatorId)) return;

    if (
      existingMembership?.status === "REMOVED" &&
      isObjectIdString(legacyOperatorId) &&
      new ObjectId(legacyOperatorId).equals(targetOperatorId)
    ) {
      return;
    }

    if (
      isObjectIdString(legacyOperatorId) &&
      new ObjectId(legacyOperatorId).equals(targetOperatorId)
    ) {
      throw new UserAlreadyAssignedToOperatorError();
    }

    throw new UserRoleIncompatibleError();
  }

  if (!isOperatorMembershipRole(user.role) || !isObjectIdString(legacyOperatorId)) {
    throw new UserRoleIncompatibleError();
  }

  const assignedOperatorId = new ObjectId(legacyOperatorId);
  if (assignedOperatorId.equals(targetOperatorId)) {
    if (existingMembership?.status === "REMOVED") return;
    throw new UserAlreadyAssignedToOperatorError();
  }

  // During migration, an operator-specific global role plus operatorId is
  // accepted as evidence of an existing legacy membership in another company.
  const legacyOperator = await getDatabase()
    .collection<OperatorDocument>(OPERATORS_COLLECTION)
    .findOne({ _id: assignedOperatorId });

  if (!legacyOperator) {
    throw new UserRoleIncompatibleError();
  }
}

/**
 * Accepts an invitation for the authenticated user.
 *
 * Runs in one transaction that:
 * - creates or reactivates the user's membership in the invited operator;
 * - preserves an existing legacy company assignment when the user already
 *   belongs to a different operator;
 * - marks this invitation ACCEPTED without revoking other operators'
 *   invitations.
 *
 * Any failure aborts all transaction writes. Expiry is committed as EXPIRED
 * outside the transaction so that state is not rolled back.
 *
 * Fails closed on `emailVerified !== true` — the value is read from MongoDB
 * inside the transaction, never from the client or cached session.
 */
export async function acceptOperatorInvitation(
  acceptingUserId: string,
  token: string,
): Promise<AcceptedOperatorInvitation> {
  const database = getDatabase();
  const invitations = database.collection<OperatorInvitationDocument>(
    OPERATOR_INVITATIONS_COLLECTION,
  );
  const operators = database.collection<OperatorDocument>(OPERATORS_COLLECTION);
  const users = database.collection<Document>(BETTER_AUTH_USER_COLLECTION);
  const memberships = database.collection<OperatorMembershipDocument>(
    OPERATOR_MEMBERSHIPS_COLLECTION,
  );

  const tokenHash = hashInvitationToken(token);
  const now = new Date();

  //its a mongoDB session not the betterauth user session
  const session = getClient().startSession();
  try {
    const outcome = await session.withTransaction(
      async () => {
        const invitation = await invitations.findOne({ tokenHash }, { session });
        if (!invitation) {
          throw new InvalidInvitationTokenError();
        }

        // Non-usable states are rejected before any write.
        if (invitation.status === "EXPIRED") {
          throw new InvitationExpiredError();
        }
        if (invitation.status !== "PENDING") {
          throw new InvitationNotPendingError();
        }

        // Expired-but-still-PENDING: report back so we can commit EXPIRED outside
        // the transaction (throwing here would roll the expiration back).
        if (invitation.expiresAt.getTime() <= now.getTime()) {
          return { kind: "expired" as const, invitationId: invitation._id };
        }

        // Defense in depth: the schema already restricts these roles.
        if (!OPERATOR_INVITATION_ROLES.includes(invitation.role)) {
          throw new InvitationAcceptanceConflictError();
        }

        const operator = await operators.findOne({ _id: invitation.operatorId }, { session });
        if (!operator) {
          throw new InvitationAcceptanceConflictError();
        }
        if (operator.status !== "APPROVED") {
          throw new InvitationOperatorNotApprovedError();
        }

        const user = await users.findOne(betterAuthUserFilter(acceptingUserId), { session });
        if (!user) {
          throw new InvitationUserNotFoundError();
        }

        // Mandatory: fail closed unless the stored account is verified.
        if (user.emailVerified !== true) {
          throw new InvitationEmailNotVerifiedError();
        }

        const invitationEmail = normalizeEmail(invitation.email);
        const userEmail = normalizeEmail(user.email);
        if (invitationEmail === null || userEmail === null || invitationEmail !== userEmail) {
          throw new InvitationEmailMismatchError();
        }

        const operatorIdHex = invitation.operatorId.toHexString();
        const acceptingUserObjectId = getStoredUserObjectId(user);
        if (!acceptingUserObjectId) {
          throw new InvitationUserRoleConflictError();
        }

        const existingMembership = await memberships.findOne(
          { userId: acceptingUserObjectId, operatorId: invitation.operatorId },
          { session },
        );
        if (existingMembership && existingMembership.status !== "REMOVED") {
          throw new InvitationUserAlreadyAssignedError();
        }

        const legacyOperatorId = user.operatorId;
        let preserveLegacyCompanyAssignment = false;

        if (user.role === "PASSENGER") {
          if (!isUnassignedOperatorId(legacyOperatorId)) {
            const isRejoiningSameLegacyOperator =
              existingMembership?.status === "REMOVED" &&
              isObjectIdString(legacyOperatorId) &&
              new ObjectId(legacyOperatorId).equals(invitation.operatorId);

            if (!isRejoiningSameLegacyOperator) {
              throw new InvitationUserRoleConflictError();
            }
          }
        } else if (isOperatorMembershipRole(user.role)) {
          if (!isObjectIdString(legacyOperatorId)) {
            throw new InvitationUserRoleConflictError();
          }

          const legacyOperatorObjectId = new ObjectId(legacyOperatorId);
          const legacyOperator = await operators.findOne(
            { _id: legacyOperatorObjectId },
            { session },
          );
          if (!legacyOperator) {
            throw new InvitationUserRoleConflictError();
          }

          if (legacyOperatorObjectId.equals(invitation.operatorId)) {
            if (!existingMembership || existingMembership.status !== "REMOVED") {
              throw new InvitationUserAlreadyAssignedError();
            }
          } else {
            // This account already has a legacy company assignment. Preserve it
            // so existing endpoints for that company keep working during migration.
            preserveLegacyCompanyAssignment = true;
          }
        } else {
          // PLATFORM_ADMIN and any unknown global roles cannot join as staff.
          throw new InvitationUserRoleConflictError();
        }

        // Conditional write guards against account changes racing acceptance.
        // For a user who already belongs to another operator, we update only
        // updatedAt and deliberately preserve the legacy role/operatorId mirror.
        const commonUserFilter = {
          role: user.role,
          emailVerified: true,
          email: { $regex: `^${escapeRegex(userEmail)}$`, $options: "i" },
          ...(preserveLegacyCompanyAssignment
            ? { operatorId: legacyOperatorId }
            : {
                $or: [
                  { operatorId: { $exists: false } },
                  { operatorId: null },
                  ...(existingMembership?.status === "REMOVED" &&
                  isObjectIdString(legacyOperatorId) &&
                  new ObjectId(legacyOperatorId).equals(invitation.operatorId)
                    ? [{ operatorId: legacyOperatorId }]
                    : []),
                ],
              }),
        };

        const userUpdate = await users.updateOne(
          {
            $and: [betterAuthUserFilter(acceptingUserId), commonUserFilter],
          },
          {
            $set: preserveLegacyCompanyAssignment
              ? { updatedAt: now }
              : {
                  role: invitation.role,
                  operatorId: operatorIdHex,
                  updatedAt: now,
                },
          },
          { session },
        );
        if (userUpdate.matchedCount !== 1) {
          throw new InvitationAcceptanceConflictError();
        }

        // Create or reactivate the target-company membership. Other company
        // memberships are not modified.
        if (existingMembership) {
          const reactivated = await memberships.updateOne(
            { _id: existingMembership._id, status: "REMOVED" },
            {
              $set: {
                role: invitation.role,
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
            throw new InvitationAcceptanceConflictError();
          }
        } else {
          await memberships.insertOne(
            {
              _id: new ObjectId(),
              userId: acceptingUserObjectId,
              operatorId: invitation.operatorId,
              role: invitation.role,
              status: "ACTIVE",
              createdAt: now,
              updatedAt: now,
            },
            { session },
          );
        }

        // (B) Mark the invitation accepted — conditional on PENDING + unexpired.
        const invitationUpdate = await invitations.updateOne(
          {
            _id: invitation._id,
            tokenHash,
            status: "PENDING",
            expiresAt: { $gt: now },
          },
          {
            $set: {
              status: "ACCEPTED",
              acceptedAt: now,
              acceptedBy: acceptingUserId,
              updatedAt: now,
            },
          },
          { session },
        );
        if (invitationUpdate.matchedCount !== 1) {
          throw new InvitationAcceptanceConflictError();
        }

        // Do not revoke invitations from other operators. Memberships are
        // company-scoped, so one accepted invitation must not invalidate a
        // separate company's invitation for the same user.
        const acceptedDoc: OperatorInvitationDocument = {
          ...invitation,
          status: "ACCEPTED",
          acceptedAt: now,
          acceptedBy: acceptingUserId,
          updatedAt: now,
        };

        return {
          kind: "accepted" as const,
          result: {
            invitation: serializeInvitation(acceptedDoc),
            role: invitation.role,
            operatorId: operatorIdHex,
          },
        };
      },
      { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } },
    );

    if (outcome.kind === "expired") {
      // Commit the EXPIRED state outside the transaction, then signal 410.
      // The filter is fully conditional so it can never overwrite a concurrent
      // ACCEPTED or REVOKED transition.
      const expiryUpdate = await invitations.updateOne(
        {
          _id: outcome.invitationId,
          tokenHash,
          status: "PENDING",
          expiresAt: { $lte: now },
        },
        { $set: { status: "EXPIRED", updatedAt: now } },
      );

      if (expiryUpdate.matchedCount === 1) {
        throw new InvitationExpiredError();
      }
      // Lost the race: re-read and classify instead of assuming expiry held.
      const current = await invitations.findOne({ tokenHash });
      if (!current) {
        throw new InvalidInvitationTokenError();
      }
      if (current.status === "PENDING") {
        // Expiry was pushed out concurrently; it is no longer expired.
        throw new InvitationAcceptanceConflictError();
      }
      if (current.status === "EXPIRED") {
        throw new InvitationExpiredError();
      }
      if (current.status === "ACCEPTED" && current.acceptedBy === acceptingUserId) {
        // Already accepted by this same user — report success rather than a
        // spurious conflict.
        return {
          invitation: serializeInvitation(current),
          role: current.role,
          operatorId: current.operatorId.toHexString(),
        };
      }
      // REVOKED, or accepted by someone else.
      throw new InvitationNotPendingError();
    }

    return outcome.result;
  } finally {
    await session.endSession();
  }
}
