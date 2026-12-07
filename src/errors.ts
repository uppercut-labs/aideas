import type { ContentfulStatusCode } from "hono/utils/http-status";

/**
 * Error codes from SPEC section 5, rule 10. Add a code here before using it, so every
 * response an agent can see stays in one list.
 */
export type ErrorCode =
  | "owner_email_missing"
  | "agent_cut_off"
  | "key_expired"
  | "unauthorized"
  | "sign_in_failed"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "invalid_field"
  | "rate_limited"
  | "internal_error";

/** The message of the 404 for an API path no route answers (the drift check looks for it). */
export const NO_SUCH_ENDPOINT = "No such endpoint.";

/** The JSON body of every error response: `{ error: { code, message } }`. */
export interface ErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    /** The request field at fault, for `invalid_field`. */
    field?: string;
  };
}

/**
 * Throw an ApiError from any route or helper; the app's error handler turns it into
 * the JSON error body with its status.
 */
export class ApiError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: ErrorCode;
  readonly field: string | undefined;

  constructor(status: ContentfulStatusCode, code: ErrorCode, message: string, field?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.field = field;
  }

  toBody(): ErrorBody {
    const body: ErrorBody = { error: { code: this.code, message: this.message } };
    if (this.field !== undefined) {
      body.error.field = this.field;
    }
    return body;
  }
}
