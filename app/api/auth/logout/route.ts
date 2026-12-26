import { handleRouteError } from "@/lib/api";
import {
  buildClearedSessionCookieHeader,
  rejectCrossOriginRequest,
  revokeSessionFromRequest,
} from "@/lib/auth";

export async function POST(request: Request) {
  try {
    const csrfResponse = rejectCrossOriginRequest(request);
    if (csrfResponse) {
      return csrfResponse;
    }

    await revokeSessionFromRequest(request);

    return new Response(null, {
      status: 204,
      headers: {
        "Set-Cookie": buildClearedSessionCookieHeader(),
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return handleRouteError("POST /api/auth/logout", error);
  }
}
