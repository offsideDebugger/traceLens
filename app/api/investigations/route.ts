import {
  createInvestigation,
  listInvestigationViewsForWorkspace,
} from "@/db/investigations";
import {
  handleRouteError,
  readJsonBody,
  zodErrorResponse,
} from "@/lib/api";
import { toInvestigationDto } from "@/lib/investigation-dto";
import { createInvestigationSchema } from "@/lib/validation";
import { getOrCreateWorkspaceId } from "@/lib/workspace";

export async function GET() {
  try {
    const workspaceId = await getOrCreateWorkspaceId();
    const investigationViews =
      await listInvestigationViewsForWorkspace(workspaceId);

    return Response.json({
      investigations: investigationViews.map(toInvestigationDto),
    });
  } catch (error) {
    return handleRouteError("GET /api/investigations", error);
  }
}

export async function POST(request: Request) {
  try {
    const body = await readJsonBody(request);
    if (!body.ok) {
      return body.response;
    }

    const parsed = createInvestigationSchema.safeParse(body.data);
    if (!parsed.success) {
      return zodErrorResponse(parsed.error);
    }

    const workspaceId = await getOrCreateWorkspaceId();
    const investigation = await createInvestigation(
      workspaceId,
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
