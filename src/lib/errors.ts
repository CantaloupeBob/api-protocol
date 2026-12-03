export type ErrorCode =
  | "validation_error"
  | "invalid_json"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "rate_limited"
  | "unavailable"
  | "upstream_error"
  | "internal_error";

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }

  static validation = (m: string, details?: unknown) =>
    new AppError(400, "validation_error", m, details);
  static unauthorized = (m: string) => new AppError(401, "unauthorized", m);
  static forbidden = (m: string) => new AppError(403, "forbidden", m);
  static notFound = (m: string) => new AppError(404, "not_found", m);
  static conflict = (m: string) => new AppError(409, "conflict", m);
  static tooManyRequests = (m: string, details?: unknown) =>
    new AppError(429, "rate_limited", m, details);
  static unavailable = (m: string) => new AppError(503, "unavailable", m);
  static upstream = (m: string) => new AppError(502, "upstream_error", m);
}
