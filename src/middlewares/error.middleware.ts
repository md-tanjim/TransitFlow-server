import type { NextFunction, Request, Response } from "express";

/**
 * Known body-parser error `type` values (body-parser 2.x / Express 5).
 * We key off the explicit `type` discriminator only — never off arbitrary
 * `status`/`statusCode` fields an unrelated error might carry.
 */
const PARSE_ERROR = "entity.parse.failed";
const TOO_LARGE_ERROR = "entity.too.large";

/** Conservative allowlist for a safe, bounded metadata token. */
const SAFE_TOKEN = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;

interface SafeErrorMetadata {
  name: string;
  code?: number | string;
}

function sanitizeName(name: unknown): string {
  return typeof name === "string" && SAFE_TOKEN.test(name) ? name : "Error";
}

function sanitizeCode(code: unknown): number | string | undefined {
  if (typeof code === "number" && Number.isFinite(code)) {
    return code;
  }
  if (typeof code === "string" && SAFE_TOKEN.test(code)) {
    return code;
  }
  return undefined;
}

/**
 * Extracts only controlled metadata from an error.
 *
 * The error message and stack are intentionally never included — they are
 * untrusted and may contain Authorization headers, connection strings, or other
 * credentials. Only a sanitized name and an optional numeric/safe-string code
 * are returned.
 */
function describeError(err: unknown): SafeErrorMetadata {
  if (!(err instanceof Error)) {
    return { name: "UnknownError" };
  }

  const metadata: SafeErrorMetadata = { name: sanitizeName(err.name) };
  const code = sanitizeCode((err as { code?: unknown }).code);
  if (code !== undefined) {
    metadata.code = code;
  }
  return metadata;
}

function getBodyParserStatus(err: unknown): 400 | 413 | null {
  if (typeof err !== "object" || err === null) {
    return null;
  }

  const type = (err as { type?: unknown }).type;
  if (type === PARSE_ERROR) return 400;
  if (type === TOO_LARGE_ERROR) return 413;
  return null;
}

/**
 * Centralized Express error handler.
 *
 * - Known body-parser client errors -> 400 (malformed JSON) / 413 (too large).
 * - Everything else -> generic 500 (logged as safe metadata only; message and
 *   stack are never logged or returned).
 * - If headers were already sent, delegate to Express.
 */
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(err);
    return;
  }

  const clientStatus = getBodyParserStatus(err);

  if (clientStatus === 400) {
    res.status(400).json({
      success: false,
      message: "Malformed JSON in request body",
    });
    return;
  }

  if (clientStatus === 413) {
    res.status(413).json({
      success: false,
      message: "Request body too large",
    });
    return;
  }

  // Structured logging of controlled metadata only: no message, no stack.
  console.error("Unhandled API error", describeError(err));

  res.status(500).json({
    success: false,
    message: "Internal server error",
  });
}
