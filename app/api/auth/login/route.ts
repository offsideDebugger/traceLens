import { findUserByEmail } from "@/db/auth";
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
import { DUMMY_PASSWORD_HASH, verifyPassword } from "@/lib/password";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import { loginSchema } from "@/lib/validation";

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

    const parsed = loginSchema.safeParse(body.data);
    if (!parsed.success) {
      return zodErrorResponse(parsed.error);
    }

    const { email, password } = parsed.data;

    const loginLimit = await checkRateLimit(
      "login",
      getLoginRateLimitSubject(email)
    );
    if (!loginLimit.allowed) {
      return rateLimitResponse(loginLimit);
    }

    const user = await findUserByEmail(email);
    const passwordValid = await verifyPassword(
      user?.passwordHash ?? DUMMY_PASSWORD_HASH,
      password
    );

    if (!user || !passwordValid) {
      return errorResponse(
        401,
        "INVALID_CREDENTIALS",
        "Invalid email or password"
      );
    }

    const session = await issueSessionForUser(user.id);

    return Response.json(
      {
        user: {
          id: user.id,
          email: user.email,
        },
      },
      {
        status: 200,
        headers: {
          "Set-Cookie": buildSessionCookieHeader(session.token),
          "Cache-Control": "no-store",
        },
      }
    );
  } catch (error) {
    return handleRouteError("POST /api/auth/login", error);
  }
}
