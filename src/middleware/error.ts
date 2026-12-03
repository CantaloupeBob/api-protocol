import type { ErrorRequestHandler, RequestHandler } from "express";
import { AppError } from "../lib/errors.js";

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(AppError.notFound("Route not found"));
};

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  let e: AppError;
  if (err instanceof AppError) e = err;
  else if (err?.type === "entity.parse.failed")
    e = new AppError(400, "invalid_json", "Malformed JSON body");
  else if (err?.type === "entity.too.large")
    e = new AppError(413, "validation_error", "Body too large");
  else {
    console.error(err);
    e = new AppError(500, "internal_error", "Internal server error");
  }

  res.status(e.status).json({
    error: { code: e.code, message: e.message, details: e.details },
  });
};
