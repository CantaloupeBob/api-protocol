import type { z } from "zod";
import { AppError } from "../lib/errors.js";

/** Parses `data`; failures become a 400 naming the first bad field, with all issues in `details`. */
export function parse<T extends z.ZodType>(schema: T, data: unknown): z.output<T> {
  const result = schema.safeParse(data);
  if (result.success) return result.data;

  const issues = result.error.issues.map((i) => ({
    path: i.path.join("."),
    message: i.message,
  }));
  const [first] = issues;
  throw AppError.validation(
    first?.path ? `${first.path}: ${first.message}` : (first?.message ?? "Invalid request"),
    issues,
  );
}
