/**
 * Typed domain errors. Route handlers map `httpStatus` to the response code; everything else is a 500.
 */
export class DomainError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 400) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export class ValidationError extends DomainError {
  constructor(message: string) {
    super("validation_failed", message, 400);
  }
}

export class UnauthorizedError extends DomainError {
  constructor(message = "Sign in required") {
    super("unauthorized", message, 401);
  }
}

export class ForbiddenError extends DomainError {
  constructor(message = "You do not have access to this resource") {
    super("forbidden", message, 403);
  }
}

export class NotFoundError extends DomainError {
  constructor(message = "Not found") {
    super("not_found", message, 404);
  }
}

export class UnbalancedEntryError extends DomainError {
  constructor(message: string) {
    super("unbalanced_entry", message, 422);
  }
}

/**
 * Thrown by a job handler when retrying cannot help (bad input, missing record). The queue marks the job
 * `failed` immediately instead of scheduling a retry.
 */
export class PermanentJobError extends DomainError {
  constructor(message: string) {
    super("permanent_job_failure", message, 422);
  }
}
