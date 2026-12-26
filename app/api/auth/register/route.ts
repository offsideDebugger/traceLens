import { createUserWithWorkspace } from "@/db/auth";
import {
  errorResponse,
  handleRouteError,
  readJsonBody,
  zodErrorResponse,
} from "@/lib/api";
import {
  buildSessionCookieHeader,
  getLoginRateLimitSubject,
  issueSessionForUser,
  rejectCrossOriginRequest,
} from "@/lib/auth";
import { hashPassword } from "@/lib/password";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import { registerSchema } from "@/lib/validation";

export async function POST(request: Request) {
  try {
    const csrfResponse = rejectCrossOriginRequest(request);
    if (csrfResponse) {
      return csrfResponse;
    }

    const body = await readJsonBody(request);
    if (!body.ok) {
      return body.response;
    }

    const parsed = registerSchema.safeParse(body.data);
    if (!parsed.success) {
      return zodErrorResponse(parsed.error);
    }

    const { email, password } = parsed.data;

    const registerLimit = await checkRateLimit(
      "login",
      getLoginRateLimitSubject(email)
    );
    if (!registerLimit.allowed) {
      return rateLimitResponse(registerLimit);
    }

    const passwordHash = await hashPassword(password);
    const created = await createUserWithWorkspace(email, passwordHash);
    if (!created) {
      return errorResponse(
        409,
        "EMAIL_TAKEN",
        "An account with this email already exists"
      );
    }

    const session = await issueSessionForUser(created.user.id);

    return Response.json(
      {
        user: {
          id: created.user.id,
          email: created.user.email,
        },
      },
      {
        status: 201,
        headers: {
          "Set-Cookie": buildSessionCookieHeader(session.token),
          "Cache-Control": "no-store",
        },
      }
    );
  } catch (error) {
    return handleRouteError("POST /api/auth/register", error);
  }
}
