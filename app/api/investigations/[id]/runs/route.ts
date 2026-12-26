import { listInvestigationRunsForWorkspace } from "@/db/runs";
import {
  errorResponse,
  handleRouteError,
  notFoundResponse,
  readJsonBody,
  unauthenticatedResponse,
  zodErrorResponse,
} from "@/lib/api";
import { authenticateRequest, rejectCrossOriginRequest } from "@/lib/auth";
import {
  runInvestigationForWorkspace,
  toInvestigationRunDto,
} from "@/lib/investigation-ai";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import { createInvestigationRunSchema, isUuid } from "@/lib/validation";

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

    const runs = await listInvestigationRunsForWorkspace(
      auth.workspaceId,
      id
    );
    if (!runs) {
      return notFoundResponse();
    }

    return Response.json({ runs: runs.map(toInvestigationRunDto) });
  } catch (error) {
    return handleRouteError("GET /api/investigations/:id/runs", error);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const csrfResponse = rejectCrossOriginRequest(request);
    if (csrfResponse) {
      return csrfResponse;
    }

    const auth = await authenticateRequest(request);
    if (!auth) {
      return unauthenticatedResponse();
    }

    const { id } = await context.params;

    if (!isUuid(id)) {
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

    const aiLimit = await checkRateLimit("ai_run", auth.workspaceId);
    if (!aiLimit.allowed) {
      return rateLimitResponse(aiLimit);
    }

    const result = await runInvestigationForWorkspace({
      workspaceId: auth.workspaceId,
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
