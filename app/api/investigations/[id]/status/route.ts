import { getInvestigationViewForWorkspace } from "@/db/investigations";
import { handleRouteError, notFoundResponse } from "@/lib/api";
import { toInvestigationStatusDto } from "@/lib/investigation-dto";
import { isUuid } from "@/lib/validation";
import { getCurrentWorkspaceId } from "@/lib/workspace";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;

    if (!isUuid(id)) {
      return notFoundResponse();
    }

    const workspaceId = await getCurrentWorkspaceId();
    if (!workspaceId) {
      return notFoundResponse();
    }

    const investigation = await getInvestigationViewForWorkspace(
      workspaceId,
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
