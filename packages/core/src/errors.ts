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

export class ConflictError extends DomainError {
  constructor(message: string) {
    super("conflict", message, 409);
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

/**
 * Thrown by a job handler to put its job back in the queue until `runAt` without using up an attempt (chaos
 * "delay webhooks"). Not a failure: no error is recorded and the attempt counter is restored.
 */
export class DeferJobError extends Error {
  readonly runAt: Date;

  constructor(runAt: Date, reason: string) {
    super(reason);
    this.name = "DeferJobError";
    this.runAt = runAt;
  }
}

/**
 * Thrown by a job handler when a downstream service asked us to come back later (HTTP 503 + Retry-After). The
 * attempt counts as failed, but the next try is not earlier than `retryAfterMs` from now, whatever the backoff says.
 * Retry-After is the provider's wall-clock instruction, so it is not multiplied by DEMO_TIME_SCALE.
 */
export class RetryLaterError extends Error {
  readonly retryAfterMs: number;

  constructor(retryAfterMs: number, message: string) {
    super(message);
    this.name = "RetryLaterError";
    if (!Number.isSafeInteger(retryAfterMs) || retryAfterMs < 0) {
      throw new RangeError(`retryAfterMs must be a non-negative integer, got ${retryAfterMs}`);
    }
    this.retryAfterMs = retryAfterMs;
  }
}
