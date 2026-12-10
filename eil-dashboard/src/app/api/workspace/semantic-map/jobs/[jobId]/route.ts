import { NextResponse } from "next/server";
import { getAuthenticatedUserFromRequest } from "@/lib/admin-auth";
import { getSemanticMapJob } from "@/lib/semantic-map-repository";
import { dataOwnerFor } from "@/lib/shared-repositories";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ jobId: string }> }) {
  const user = await getAuthenticatedUserFromRequest(request);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    // A shared repository's map is built as its owner's; the reader names the repository (shared-repositories.ts).
    const projectId = new URL(request.url).searchParams.get("projectId");
    const ownerId = projectId ? await dataOwnerFor(user.id, projectId) : user.id;
    const found = await getSemanticMapJob(ownerId, (await context.params).jobId);
    const map = found && (!projectId || found.projectId === projectId) ? found : null;
    if (!map) return NextResponse.json({ error: "Map job not found." }, { status: 404 });
    return NextResponse.json({ map });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Failed to load map job." }, { status: 500 });
  }
}
