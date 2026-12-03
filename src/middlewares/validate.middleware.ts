import type { NextFunction, Request, Response } from "express";
import type { ZodType } from "zod";

interface ValidationErrorDetail {
  path: string;
  message: string;
}

function invalidRequest(res: Response, issues: { path: PropertyKey[]; message: string }[]): void {
  const errors: ValidationErrorDetail[] = issues.map((issue) => ({
    path: issue.path.join("."),
    message: issue.message,
  }));

  res.status(400).json({
    success: false,
    message: "Invalid request data",
    errors,
  });
}

/**
 * Validates `req.body` against the given Zod schema.
 *
 * On success the parsed/normalized data replaces `req.body` and the request
 * continues. On failure a 400 is returned and the controller is never reached.
 */
export function validateBody<T>(schema: ZodType<T>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body);

    if (!result.success) {
      invalidRequest(res, result.error.issues);
      return;
    }

    req.body = result.data;
    next();
  };
}

/**
 * Validates `req.query` against the given Zod schema.
 *
 * Express 5 exposes `req.query` as a read-only getter, so the parsed value is
 * stored on `req.validatedQuery` instead of mutating `req.query`. On failure a
 * 400 is returned and the controller is never reached.
 */
export function validateQuery<T>(schema: ZodType<T>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.query);

    if (!result.success) {
      invalidRequest(res, result.error.issues);
      return;
    }

    req.validatedQuery = result.data;
    next();
  };
}

/**
 * Validates `req.params` against the given Zod schema.
 *
 * The parsed value is stored on `req.validatedParams` rather than replacing
 * `req.params`. On failure a 400 is returned and the controller is never
 * reached.
 */
export function validateParams<T>(schema: ZodType<T>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.params);

    if (!result.success) {
      invalidRequest(res, result.error.issues);
      return;
    }

    req.validatedParams = result.data;
    next();
  };
}
