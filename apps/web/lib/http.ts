import "server-only";
import { DomainError, ValidationError } from "@tbs/core";
import type { z } from "zod";

/** Map errors to JSON responses: typed domain errors keep their status; anything else is a logged 500. */
export function errorResponse(error: unknown): Response {
  if (error instanceof DomainError) {
    return Response.json(
      { error: error.code, message: error.message },
      { status: error.httpStatus },
    );
  }
  console.error(error);
  return Response.json(
    { error: "internal_error", message: "Something went wrong" },
    { status: 500 },
  );
}

/**
 * Parse a JSON request body with `schema` (CLAUDE.md rule 7). JSON only: a cross-site HTML form cannot send
 * application/json without a CORS preflight, so this also blocks form-based CSRF.
 */
export async function parseJsonBody<S extends z.ZodType>(
  request: Request,
  schema: S,
): Promise<z.infer<S>> {
  if (!request.headers.get("content-type")?.includes("application/json")) {
    throw new ValidationError("Content-Type must be application/json");
  }
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    throw new ValidationError(
      parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
    );
  }
  return parsed.data;
}
