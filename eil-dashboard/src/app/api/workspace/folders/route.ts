import { NextResponse } from "next/server";
import { getAuthenticatedUserFromRequest } from "@/lib/admin-auth";
import { getWorkspaceRepository } from "@/lib/workspace-repository";
import { listSharedRepositories, resolveRepositoryAccess } from "@/lib/shared-repositories";

export const runtime = "nodejs";

/** A shared repository's folder, as a reader sees it: not the owner's id. */
function withoutOwner<T extends { owner_user_id?: unknown }>(folder: T): Omit<T, "owner_user_id"> {
  const { owner_user_id: _owner, ...rest } = folder;
  void _owner;
  return rest;
}

export async function GET(request: Request) {
  const user = await getAuthenticatedUserFromRequest(request);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const projectId = searchParams.get("projectId");
    const repository = getWorkspaceRepository();
    if (projectId) {
      const access = await resolveRepositoryAccess(user.id, projectId);
      const folders = await repository.listFolders(access.dataOwnerId, projectId);
      return NextResponse.json({ folders: access.canEdit ? folders : folders.map(withoutOwner) });
    }
    // Every folder the reader can open: their own, and those of the
    // repositories shared with everyone (shared-repositories.ts).
    const own = await repository.listFolders(user.id, null);
    const shared = await listSharedRepositories().catch(() => []);
    const sharedFolders = await Promise.all(
      shared
        .filter((item) => item.ownerUserId !== user.id)
        .map(async (item) => (await repository.listFolders(item.ownerUserId, item.id)).map(withoutOwner))
    );
    return NextResponse.json({ folders: [...own, ...sharedFolders.flat()] });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to load workspace folders.",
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
    const body = (await request.json()) as { name?: string; projectId?: string };
    if (!body.name?.trim()) {
      return NextResponse.json({ error: "Folder name is required." }, { status: 400 });
    }
    if (!body.projectId?.trim()) {
      return NextResponse.json({ error: "projectId is required." }, { status: 400 });
    }

    const folder = await getWorkspaceRepository().ensureFolder(
      user.id,
      body.projectId.trim(),
      body.name
    );
    return NextResponse.json({ folder }, { status: 201 });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to create workspace folder.",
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
    const body = (await request.json()) as { folderId?: string; name?: string };
    if (!body.folderId?.trim()) {
      return NextResponse.json({ error: "folderId is required." }, { status: 400 });
    }
    if (!body.name?.trim()) {
      return NextResponse.json({ error: "Folder name is required." }, { status: 400 });
    }

    const folder = await getWorkspaceRepository().updateFolder(
      user.id,
      body.folderId.trim(),
      body.name.trim()
    );
    if (!folder) {
      return NextResponse.json({ error: "Folder not found." }, { status: 404 });
    }

    return NextResponse.json({ folder });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to rename folder.",
      },
      { status: 500 }
    );
  }
}
