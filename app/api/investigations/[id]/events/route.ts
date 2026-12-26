import { getInvestigationLogEventsForWorkspace } from "@/db/log-events";
import {
  handleRouteError,
  notFoundResponse,
  zodErrorResponse,
} from "@/lib/api";
import { listLogEventsQuerySchema, isUuid } from "@/lib/validation";
import { getCurrentWorkspaceId } from "@/lib/workspace";

export async function GET(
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

    const url = new URL(request.url);
    const rawQuery: Record<string, string> = {};
    // Pass every provided parameter to the strict schema so unknown query
    // keys are rejected instead of silently ignored.
    for (const key of new Set(url.searchParams.keys())) {
      const values = url.searchParams.getAll(key);
      rawQuery[key] =
        key === "level" ? values.join(",") : values[values.length - 1] ?? "";
    }

    const parsed = listLogEventsQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      return zodErrorResponse(parsed.error);
    }

    const page = await getInvestigationLogEventsForWorkspace(
      workspaceId,
      id,
      {
        page: parsed.data.page,
        pageSize: parsed.data.pageSize,
        sort: parsed.data.sort,
        levels: parsed.data.level,
        search: parsed.data.search ?? null,
        from: parsed.data.from ?? null,
        to: parsed.data.to ?? null,
      }
    );
    if (!page) {
      return notFoundResponse();
    }

    return Response.json(page);
  } catch (error) {
    return handleRouteError("GET /api/investigations/:id/events", error);
  }
}
