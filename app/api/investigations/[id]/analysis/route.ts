import { getInvestigationAnalysisForWorkspace } from "@/db/analysis";
import {
  handleRouteError,
  notFoundResponse,
  unauthenticatedResponse,
} from "@/lib/api";
import { authenticateRequest } from "@/lib/auth";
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

    const analysis = await getInvestigationAnalysisForWorkspace(
      auth.workspaceId,
      id
    );
    if (!analysis) {
      return notFoundResponse();
    }

    return Response.json(analysis);
  } catch (error) {
    return handleRouteError("GET /api/investigations/:id/analysis", error);
  }
}
