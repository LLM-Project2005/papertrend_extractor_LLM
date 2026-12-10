import { NextResponse } from "next/server";
import { getAuthenticatedUserFromRequest } from "@/lib/admin-auth";
import { cloudSqlLibraryRepository } from "@/lib/cloudsql/library-repository";
import { getDatabaseProvider } from "@/lib/server-env";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { resolveRepositoryAccess, sharedRunForReader } from "@/lib/shared-repositories";

export const runtime = "nodejs";

function parseBoundedInt(value: string | null, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(Math.max(parsed, min), max);
}

export async function GET(request: Request) {
  const user = await getAuthenticatedUserFromRequest(request);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const projectId = searchParams.get("projectId");
    const includeTrashed = searchParams.get("includeTrashed") === "true";
    const logMode = searchParams.get("view") === "logs";
    const limit = parseBoundedInt(searchParams.get("limit"), logMode ? 100 : 200, 1, 500);
    const page = parseBoundedInt(searchParams.get("page"), 1, 1, 10_000);
    const from = (page - 1) * limit;
    const to = from + limit - 1;

    if (getDatabaseProvider() === "cloud-sql") {
      // A repository shared with everyone lists its owner's papers, without
      // the owner's trash or id (shared-repositories.ts).
      const access = await resolveRepositoryAccess(user.id, projectId);
      const listed = await cloudSqlLibraryRepository.listRuns(access.dataOwnerId, {
        projectId,
        includeTrashed: includeTrashed && access.canEdit,
        logsOnly: logMode,
        limit,
        offset: from,
      });
      const runs = access.canEdit ? listed : listed.map(sharedRunForReader);

      return NextResponse.json({
        runs,
        pagination: {
          page,
          limit,
          hasMore: runs.length === limit,
        },
      });
    }

    const supabase = getSupabaseAdmin();
    let folderIds: string[] = [];
    if (projectId) {
      const { data: folders, error: foldersError } = await supabase
        .from("research_folders")
        .select("id")
        .eq("owner_user_id", user.id)
        .eq("project_id", projectId);

      if (foldersError) {
        throw new Error(foldersError.message);
      }

      folderIds = (folders ?? [])
        .map((row) => String((row as { id?: string | null }).id ?? ""))
        .filter(Boolean);
    }

    let query = supabase
      .from("ingestion_runs")
      .select("*")
      .eq("owner_user_id", user.id)
      .order("updated_at", { ascending: false })
      .range(from, to);

    if (folderIds.length > 0) {
      query = query.in("folder_id", folderIds);
    } else if (projectId) {
      return NextResponse.json({ runs: [] });
    }

    if (!includeTrashed) {
      query = query.is("trashed_at", null);
    }

    if (logMode) {
      query = query.in("status", ["succeeded", "failed"]);
    }

    const { data, error } = await query;
    if (error) {
      throw new Error(error.message);
    }

    return NextResponse.json({
      runs: data ?? [],
      pagination: {
        page,
        limit,
        hasMore: (data?.length ?? 0) === limit,
      },
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to load library files.",
      },
      { status: 500 }
    );
  }
}
