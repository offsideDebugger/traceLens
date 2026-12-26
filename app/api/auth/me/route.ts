import { handleRouteError, unauthenticatedResponse } from "@/lib/api";
import { authenticateRequest } from "@/lib/auth";
import { connection } from "next/server";

export async function GET(request: Request) {
  await connection();
  try {
    const auth = await authenticateRequest(request);
    if (!auth) {
      return unauthenticatedResponse();
    }

    return Response.json(
      {
        user: {
          id: auth.userId,
          email: auth.email,
        },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return handleRouteError("GET /api/auth/me", error);
  }
}
