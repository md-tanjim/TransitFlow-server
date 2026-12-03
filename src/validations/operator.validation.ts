import { z } from "zod";

/**
 * Validation for public operator application submission.
 *
 * Objects are strict so protected/server-managed fields (applicantUserId,
 * status, _id, createdAt, ownerUserId, reviewedBy, reviewedAt, rejectionReason,
 * updatedAt) are rejected rather than silently ignored.
 */
export const registerOperatorSchema = z
  .object({
    companyName: z.string().trim().min(2).max(60),
    registrationNumber: z.string().trim().toUpperCase().min(3).max(64),
    contactEmail: z.string().trim().toLowerCase().email().max(254),
    contactPhone: z
      .string()
      .trim()
      .regex(/^\+?\d{10,15}$/, "Contact phone must be an optional '+' followed by 10-15 digits"),
    address: z
      .object({
        city: z.string().trim().min(2).max(80),
        area: z.string().trim().min(2).max(100),
        streetAddress: z.string().trim().max(200).optional(),
      })
      .strict(),
  })
  .strict();

export type RegisterOperatorInput = z.infer<typeof registerOperatorSchema>;
