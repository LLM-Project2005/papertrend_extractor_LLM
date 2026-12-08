import { NextResponse } from "next/server";
import { getAuthenticatedUserFromRequest } from "@/lib/admin-auth";
import { getWorkspaceRepository } from "@/lib/workspace-repository";
import { listSharedRepositories, sharedRepositoryForReader } from "@/lib/shared-repositories";
import { createGeneralAnalysisProfile, sanitizeProjectAnalysisProfile } from "@/lib/project-analysis-profile";
import { getDatabaseProvider, projectAnalysisProfilesEnabled } from "@/lib/server-env";
import type { ProjectAnalysisProfile } from "@/types/workspace";

export const runtime = "nodejs";

/**
 * Repositories other accounts share with everyone (shared-repositories.ts),
 * listed with the reader's own. Organizations are internal, so a shared
 * repository is listed under the reader's first one; an account with none yet
 * gets its first, so a brand-new account opens on the shared papers.
 */
async function sharedForReader(viewerId: string, organizationId: string | null) {
  let shared;
  try {
    shared = (await listSharedRepositories()).filter((repository) => repository.ownerUserId !== viewerId);
  } catch (error) {
    // The reader's own repositories still load.
    console.error("[repository] shared list failed", { message: error instanceof Error ? error.message : String(error) });
    return [];
  }
  if (shared.length === 0) return [];
  const repository = getWorkspaceRepository();
  const home =
    (await repository.listOrganizations(viewerId))[0] ??
    (await repository.ensureOrganization(viewerId, "Personal repositories", "personal"));
  if (organizationId && organizationId !== home.id) return [];
  return shared.map((item) => sharedRepositoryForReader(item, home.id));
}

export async function GET(request: Request) {
  const user = await getAuthenticatedUserFromRequest(request);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const organizationId = searchParams.get("organizationId");

    const own = await getWorkspaceRepository().listProjects(user.id, organizationId);
    const projects = [
      ...own.map((project) => ({ ...project, can_edit: true })),
      ...(await sharedForReader(user.id, organizationId)),
    ];
    return NextResponse.json({ projects });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to load projects.",
      },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  const user = await getAuthenticatedUserFromRequest(request);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = (await request.json()) as {
      organizationId?: string;
      name?: string;
      description?: string | null;
      analysisProfile?: unknown;
    };

    if (!body.organizationId?.trim()) {
      return NextResponse.json(
        { error: "organizationId is required." },
        { status: 400 }
      );
    }
    if (!body.name?.trim()) {
      return NextResponse.json({ error: "Project name is required." }, { status: 400 });
    }

    const profilesEnabled = projectAnalysisProfilesEnabled() && getDatabaseProvider() === "cloud-sql";
    let analysisProfile = createGeneralAnalysisProfile();
    if (profilesEnabled && body.analysisProfile !== undefined) {
      try {
        analysisProfile = sanitizeProjectAnalysisProfile(body.analysisProfile);
      } catch (validationError) {
        return NextResponse.json(
          { error: validationError instanceof Error ? validationError.message : "Invalid analysis profile." },
          { status: 400 }
        );
      }
    }
    const project = await getWorkspaceRepository().createProject(
      user.id,
      body.organizationId.trim(),
      body.name,
      body.description ?? null,
      analysisProfile
    );

    return NextResponse.json({ project }, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to create project.",
      },
      { status: 500 }
    );
  }
}

export async function PATCH(request: Request) {
  const user = await getAuthenticatedUserFromRequest(request);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = (await request.json()) as {
      projectId?: string;
      name?: string;
      description?: string | null;
      analysisProfile?: unknown;
    };

    if (!body.projectId?.trim()) {
      return NextResponse.json({ error: "projectId is required." }, { status: 400 });
    }
    if (!body.name?.trim()) {
      return NextResponse.json({ error: "Project name is required." }, { status: 400 });
    }

    const patch: { name: string; description?: string | null } = {
      name: body.name.trim(),
    };
    if (body.description !== undefined) {
      if (body.description !== null && typeof body.description !== "string") {
        return NextResponse.json({ error: "A description must be text." }, { status: 400 });
      }
      const description = body.description?.trim() ?? "";
      if (description.length > 1000) {
        return NextResponse.json({ error: "Keep the description under 1,000 characters." }, { status: 400 });
      }
      patch.description = description || null;
    }
    const profilesEnabled = projectAnalysisProfilesEnabled() && getDatabaseProvider() === "cloud-sql";
    let analysisProfile: ProjectAnalysisProfile | undefined;
    if (profilesEnabled && body.analysisProfile !== undefined) {
      try {
        analysisProfile = sanitizeProjectAnalysisProfile(body.analysisProfile);
      } catch (validationError) {
        return NextResponse.json(
          { error: validationError instanceof Error ? validationError.message : "Invalid analysis profile." },
          { status: 400 }
        );
      }
    }

    const project = await getWorkspaceRepository().updateProject(
      user.id,
      body.projectId.trim(),
      { ...patch, ...(analysisProfile ? { analysisProfile } : {}) }
    );
    if (!project) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }

    return NextResponse.json({ project });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to rename project.",
      },
      { status: 500 }
    );
  }
}
