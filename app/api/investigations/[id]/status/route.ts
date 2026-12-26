import { getInvestigationViewForWorkspace } from "@/db/investigations";
import {
  handleRouteError,
  notFoundResponse,
  unauthenticatedResponse,
} from "@/lib/api";
import { authenticateRequest } from "@/lib/auth";
import { toInvestigationStatusDto } from "@/lib/investigation-dto";
import { isUuid } from "@/lib/validation";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await authenticateRequest(request);
    if (!auth) {
      return unauthenticatedResponse();
    }

    const { id } = await context.params;

    if (!isUuid(id)) {
      return notFoundResponse();
    }

    const investigation = await getInvestigationViewForWorkspace(
      auth.workspaceId,
      id
    );
    if (!investigation) {
      return notFoundResponse();
    }

    return Response.json(toInvestigationStatusDto(investigation));
  } catch (error) {
    return handleRouteError("GET /api/investigations/:id/status", error);
  }
}
