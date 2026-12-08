import { NextResponse } from "next/server";
import { resolveRepositoryAccess } from "@/lib/shared-repositories";
import {
  getAuthenticatedUserFromRequest,
  RequestAuthTimeoutError,
} from "@/lib/admin-auth";
import { loadDashboardDataServer } from "@/lib/dashboard-data-server";
import { dashboardPayloadForBrowser } from "@/lib/dashboard-payload";
import type { DashboardDataMode } from "@/types/database";

export const runtime = "nodejs";
export const maxDuration = 30;

class DashboardDataTimeoutError extends Error {
  constructor(message = "Live dashboard data timed out while loading.") {
    super(message);
    this.name = "DashboardDataTimeoutError";
  }
}

async function withRouteTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;

  try {
    return await Promise.race([
      work,
      new Promise<T>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          reject(new DashboardDataTimeoutError());
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
  }
}

/**
 * "mock" is not accepted. It was a first-version debugging switch that served
 * eleven years of invented topics to a signed-in reader who happened to pick
 * "Preview" from a dropdown - numbers indistinguishable from their own.
 */
function normalizeMode(value: string | null): DashboardDataMode {
  return value === "live" ? "live" : "auto";
}

function parseFolderIds(searchParams: URLSearchParams): string[] | null {
  const repeated = searchParams.getAll("folderIds").flatMap((value) =>
    value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  );
  if (repeated.length > 0) {
    return [...new Set(repeated)];
  }

  const legacyFolderId = searchParams.get("folderId");
  if (legacyFolderId && legacyFolderId !== "all") {
    return [legacyFolderId];
  }

  return null;
}

export async function GET(request: Request) {
  try {
    const user = await getAuthenticatedUserFromRequest(request, {
      timeoutMs: 8000,
      throwOnTimeout: true,
    });
    // Without a session the loader falls back to invented preview figures,
    // which the dashboard would show as the reader's own; refuse instead.
    if (!user) {
      return NextResponse.json({ error: "Sign in to see your dashboard." }, { status: 401 });
    }
    const { searchParams } = new URL(request.url);
    const folderIds = parseFolderIds(searchParams);
    const projectId = searchParams.get("projectId");
    const mode = normalizeMode(searchParams.get("mode"));

    // A shared repository's dashboard is its owner's, cached once for every
    // reader; only the owner can ask for it to be built afresh (shared-repositories.ts).
    const access = await resolveRepositoryAccess(user.id, projectId && projectId !== "all" ? projectId : null);
    const data = await withRouteTimeout(
      loadDashboardDataServer(
        access.dataOwnerId,
        folderIds,
        projectId && projectId !== "all" ? projectId : null,
        mode,
        { fresh: access.canEdit && searchParams.get("fresh") === "1" }
      ),
      20000
    );

    return NextResponse.json({ data: dashboardPayloadForBrowser(data) });
  } catch (error) {
    if (error instanceof RequestAuthTimeoutError) {
      return NextResponse.json(
        {
          error:
            "Authentication timed out while checking your session. Try again.",
        },
        { status: 504 }
      );
    }

    if (error instanceof DashboardDataTimeoutError) {
      return NextResponse.json(
        {
          error:
            "Dashboard data loading timed out before the live project analytics could be assembled.",
        },
        { status: 504 }
      );
    }

    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to load dashboard data.",
      },
      { status: 500 }
    );
  }
}
