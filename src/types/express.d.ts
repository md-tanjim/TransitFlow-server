import type { Auth } from "../config/auth.js";
import type { OperatorRequestContext } from "../utils/operator-context.js";

/**
 * The session payload produced by Better Auth's `getSession`.
 * Derived from the actual auth instance so the global account role stays
 * correctly typed without redefining Better Auth's interfaces.
 */
export type AuthSession = Auth["$Infer"]["Session"];

declare global {
  namespace Express {
    interface Request {
      /**
       * Populated by `requireAuth` for authenticated requests.
       * Optional because public routes never attach it.
       */
      auth?: AuthSession;

      /** Company-scoped membership verified by requireOperatorMembership. */
      operatorContext?: OperatorRequestContext;

      /**
       * Populated by `validateQuery` with the parsed query string.
       * Express 5 exposes `req.query` as a read-only getter, so validated data
       * is stored here instead of mutating `req.query`.
       */
      validatedQuery?: unknown;

      /**
       * Populated by `validateParams` with the parsed route parameters.
       * Stored separately so Express's request params are never mutated.
       */
      validatedParams?: unknown;
    }
  }
}
