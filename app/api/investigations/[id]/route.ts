import {
  deleteInvestigationForWorkspace,
  getInvestigationViewForWorkspace,
  updateInvestigationNameForWorkspace,
} from "@/db/investigations";
import {
  handleRouteError,
  notFoundResponse,
  readJsonBody,
  unauthenticatedResponse,
  zodErrorResponse,
} from "@/lib/api";
import { authenticateRequest, rejectCrossOriginRequest } from "@/lib/auth";
import { toInvestigationDto } from "@/lib/investigation-dto";
import { deleteUploadedFilesBestEffort } from "@/lib/storage";
import { createInvestigationSchema, isUuid } from "@/lib/validation";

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

    return Response.json(toInvestigationDto(investigation));
  } catch (error) {
    return handleRouteError("GET /api/investigations/:id", error);
  }
}

export async function PATCH(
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

    const workspaceId = auth.workspaceId;
    const body = await readJsonBody(request);
    if (!body.ok) {
      return body.response;
    }

    const parsed = createInvestigationSchema.safeParse(body.data);
    if (!parsed.success) {
      return zodErrorResponse(parsed.error);
    }

    const updated = await updateInvestigationNameForWorkspace(
      workspaceId,
      id,
      parsed.data.name
    );

    if (!updated) {
      return notFoundResponse();
    }

    const investigation = await getInvestigationViewForWorkspace(
      workspaceId,
      id
    );
    if (!investigation) {
      return notFoundResponse();
    }

    return Response.json(toInvestigationDto(investigation));
  } catch (error) {
    return handleRouteError("PATCH /api/investigations/:id", error);
  }
}

export async function DELETE(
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

    const result = await deleteInvestigationForWorkspace(
      auth.workspaceId,
      id
    );
    if (!result.deleted) {
      return notFoundResponse();
    }

    // Files are removed after the durable delete commits. A failed unlink is
    // logged and retried by the worker's reconciliation file sweep.
    await deleteUploadedFilesBestEffort(
      result.storageKeys,
      "investigation deleted"
    );

    return new Response(null, { status: 204 });
  } catch (error) {
    return handleRouteError("DELETE /api/investigations/:id", error);
  }
}
