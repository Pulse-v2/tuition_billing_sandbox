import "server-only";
import { DomainError } from "@tbs/core";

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
