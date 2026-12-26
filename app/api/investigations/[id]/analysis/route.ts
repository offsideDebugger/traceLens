import { getInvestigationAnalysisForWorkspace } from "@/db/analysis";
import { handleRouteError, notFoundResponse } from "@/lib/api";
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

    const analysis = await getInvestigationAnalysisForWorkspace(workspaceId, id);
    if (!analysis) {
      return notFoundResponse();
    }

    return Response.json(analysis);
  } catch (error) {
    return handleRouteError("GET /api/investigations/:id/analysis", error);
  }
}
