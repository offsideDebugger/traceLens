import {
  errorResponse,
  handleRouteError,
  notFoundResponse,
  readJsonBody,
  zodErrorResponse,
} from "@/lib/api";
import { runInvestigationForWorkspace } from "@/lib/investigation-ai";
import {
  createInvestigationRunSchema,
  isUuid,
} from "@/lib/validation";
import { getCurrentWorkspaceId } from "@/lib/workspace";

export async function POST(
  request: Request,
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

    const body = await readJsonBody(request);
    if (!body.ok) {
      return body.response;
    }

    const parsed = createInvestigationRunSchema.safeParse(body.data);
    if (!parsed.success) {
      return zodErrorResponse(parsed.error);
    }

    const result = await runInvestigationForWorkspace({
      workspaceId,
      investigationId: id,
      question: parsed.data.question,
    });

    if (!result) {
      return notFoundResponse();
    }

    if (!result.ok) {
      return errorResponse(result.status, result.code, result.message, {
        runId: result.runId,
      });
    }

    return Response.json(
      { run: result.run, evidence: result.evidence },
      { status: 201 }
    );
  } catch (error) {
    return handleRouteError("POST /api/investigations/:id/runs", error);
  }
}
