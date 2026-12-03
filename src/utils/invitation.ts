import type { OperatorInvitationStatus } from "../types/operator-invitation.js";

/** Invitations are valid for seven days from creation. */
export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Calculates an invitation's expiry from a supplied creation time. */
export function calculateInvitationExpiry(createdAt: Date): Date {
  return new Date(createdAt.getTime() + INVITATION_TTL_MS);
}

/**
 * Resolves an invitation's effective status at `now`.
 *
 * A stored PENDING invitation past its `expiresAt` is effectively EXPIRED.
 * Every other stored status (ACCEPTED, REVOKED, EXPIRED) is returned as-is.
 * `now` is a parameter so the result is deterministic and testable.
 */
export function getEffectiveInvitationStatus(
  invitation: { status: OperatorInvitationStatus; expiresAt: Date },
  now: Date = new Date(),
): OperatorInvitationStatus {
  if (invitation.status === "PENDING" && invitation.expiresAt.getTime() <= now.getTime()) {
    return "EXPIRED";
  }
  return invitation.status;
}

/** True when a stored PENDING invitation has passed its expiry. */
export function isInvitationExpired(
  invitation: { status: OperatorInvitationStatus; expiresAt: Date },
  now: Date = new Date(),
): boolean {
  return getEffectiveInvitationStatus(invitation, now) === "EXPIRED";
}
