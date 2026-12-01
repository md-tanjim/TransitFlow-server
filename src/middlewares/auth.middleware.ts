import { fromNodeHeaders } from "better-auth/node";
import type { NextFunction, Request, Response } from "express";

import type { Auth } from "../config/auth.js";

/**
 * Builds middleware that requires a valid Better Auth session.
 *
 * The existing auth instance (created once after MongoDB connects) is injected
 * here — Better Auth is never re-instantiated and never initialized at import
 * time. Session state is read solely from the request's session cookie via
 * Better Auth; user IDs, roles, or tokens from the body/query/headers are never
 * trusted.
 */
export function requireAuth(auth: Auth) {

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  
    try {
      const session = await auth.api.getSession({
        headers: fromNodeHeaders(req.headers),
      });

      // No session, or an invalid/expired one, resolves to null.
      if (!session) {
        res.status(401).json({
          success: false,
          message: "Authentication required",
        });
        return;
      }

      req.auth = session;
      next();
    } catch (error) {
      // Infrastructure failure (e.g. database error): delegate to Express error
      // handling rather than pretending the request was authenticated.
      next(error);
    }
  };
}
