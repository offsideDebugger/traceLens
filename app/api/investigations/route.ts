import {
  createInvestigation,
  listInvestigationViewsForWorkspace,
} from "@/db/investigations";
import {
  handleRouteError,
  readJsonBody,
  unauthenticatedResponse,
  zodErrorResponse,
} from "@/lib/api";
import { authenticateRequest, rejectCrossOriginRequest } from "@/lib/auth";
import { toInvestigationDto } from "@/lib/investigation-dto";
import { createInvestigationSchema } from "@/lib/validation";

export async function GET(request: Request) {
  try {
    const auth = await authenticateRequest(request);
    if (!auth) {
      return unauthenticatedResponse();
    }

    const investigationViews = await listInvestigationViewsForWorkspace(
      auth.workspaceId
    );

    return Response.json({
      investigations: investigationViews.map(toInvestigationDto),
    });
  } catch (error) {
    return handleRouteError("GET /api/investigations", error);
  }
}

export async function POST(request: Request) {
  try {
    const csrfResponse = rejectCrossOriginRequest(request);
    if (csrfResponse) {
      return csrfResponse;
    }

    const auth = await authenticateRequest(request);
    if (!auth) {
      return unauthenticatedResponse();
    }

    const body = await readJsonBody(request);
    if (!body.ok) {
      return body.response;
    }

    const parsed = createInvestigationSchema.safeParse(body.data);
    if (!parsed.success) {
      return zodErrorResponse(parsed.error);
    }

    const investigation = await createInvestigation(
      auth.workspaceId,
      parsed.data.name
    );

    return Response.json(
      toInvestigationDto({
        investigation,
        activeUpload: null,
        latestUpload: null,
      }),
      { status: 201 }
    );
  } catch (error) {
    return handleRouteError("POST /api/investigations", error);
  }
}
