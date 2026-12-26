import type { z } from "zod";
import { formatZodIssues } from "@/lib/validation";

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: string[] | Record<string, unknown>;
  };
}

export function errorResponse(
  status: number,
  code: string,
  message: string,
  details?: string[] | Record<string, unknown>,
  headers?: Record<string, string>
): Response {
  const body: ApiErrorBody = {
    error: {
      code,
      message,
      ...(details ? { details } : {}),
    },
  };

  return Response.json(body, { status, headers });
}

export function zodErrorResponse(error: z.ZodError): Response {
  return errorResponse(
    400,
    "VALIDATION_ERROR",
    "Invalid request data",
    formatZodIssues(error)
  );
}

export function notFoundResponse(
  message = "Investigation not found"
): Response {
  return errorResponse(404, "NOT_FOUND", message);
}

export function unauthenticatedResponse(
  message = "Authentication required"
): Response {
  return errorResponse(401, "UNAUTHENTICATED", message);
}

export function handleRouteError(context: string, error: unknown): Response {
  // Internal details stay on the server; clients only receive a safe message.
  console.error(`[api] ${context} failed:`, error);
  return errorResponse(
    500,
    "INTERNAL_ERROR",
    "An unexpected error occurred. Please try again."
  );
}

export async function readJsonBody(
  request: Request
): Promise<
  { ok: true; data: unknown } | { ok: false; response: Response }
> {
  try {
    return { ok: true, data: await request.json() };
  } catch {
    return {
      ok: false,
      response: errorResponse(
        400,
        "INVALID_JSON",
        "Request body must be valid JSON"
      ),
    };
  }
}
