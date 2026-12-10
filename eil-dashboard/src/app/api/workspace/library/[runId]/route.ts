import { NextResponse } from "next/server";
import { getAuthenticatedUserFromRequest } from "@/lib/admin-auth";
import { cloudSqlLibraryRepository, LibraryActionError } from "@/lib/cloudsql/library-repository";
import { getDatabaseProvider } from "@/lib/server-env";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import { createGcsSignedReadUrl, resolveStoredObject } from "@/lib/gcs-signed-urls";
import { downloadFileName } from "@/lib/storage-path";
import { cloudSqlAnalysisJobRepository } from "@/lib/cloudsql/analysis-job-repository";
import { paperIdFromRunId } from "@/lib/paper-id";
import { validatePaperCorrection } from "@/lib/reanalysis";
import { runDataOwner } from "@/lib/shared-repositories";

export const runtime = "nodejs";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ runId: string }> }
) {
  const user = await getAuthenticatedUserFromRequest(request);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { runId } = await params;
    const body = (await request.json()) as {
      action?: "rename" | "favorite" | "move" | "trash" | "restore" | "correct";
      value?: string | boolean | null;
      folderId?: string | null;
      title?: unknown;
      year?: unknown;
    };
    const action = body.action;
    if (!action) {
      return NextResponse.json({ error: "Action is required." }, { status: 400 });
    }

    if (action === "correct") {
      // A corrected title or year is saved on the run, so analysing the
      // paper again keeps it, and applied to the stored paper at once.
      if (getDatabaseProvider() !== "cloud-sql") {
        return NextResponse.json({ error: "Corrections need the Cloud SQL workspace." }, { status: 501 });
      }
      const correction = validatePaperCorrection({ title: body.title, year: body.year });
      if (!correction.ok) {
        return NextResponse.json({ error: correction.error }, { status: 400 });
      }
      const paper = await cloudSqlAnalysisJobRepository.correctPaper(
        user.id,
        runId,
        { title: correction.title, year: correction.year },
        paperIdFromRunId(runId)
      );
      if (!paper) {
        return NextResponse.json({ error: "This paper has no saved analysis to correct." }, { status: 404 });
      }
      return NextResponse.json({ paper });
    }

    if (getDatabaseProvider() === "cloud-sql") {
      const now = new Date().toISOString();
      let patch: {
        displayName?: string;
        isFavorite?: boolean;
        folderId?: string | null;
        trashedAt?: string | null;
      } = {};

      if (action === "rename") {
        if (typeof body.value !== "string" || !body.value.trim()) {
          return NextResponse.json({ error: "New file name is required." }, { status: 400 });
        }
        patch = { displayName: body.value.trim() };
      } else if (action === "favorite") {
        patch = { isFavorite: Boolean(body.value) };
      } else if (action === "move") {
        if (!body.folderId) {
          return NextResponse.json({ error: "folderId is required." }, { status: 400 });
        }
        // Checked against the owner's folders, and the paper's rows move with it.
        const moved = await cloudSqlLibraryRepository.moveRun(user.id, runId, body.folderId);
        if (!moved) return NextResponse.json({ error: "Library file not found." }, { status: 404 });
        return NextResponse.json({ run: moved });
      } else if (action === "trash") {
        patch = { trashedAt: now };
      } else if (action === "restore") {
        patch = { trashedAt: null };
      }

      const run = await cloudSqlLibraryRepository.updateRun(user.id, runId, patch);
      if (!run) {
        return NextResponse.json({ error: "Library file not found." }, { status: 404 });
      }
      return NextResponse.json({ run });
    }

    const supabase = getSupabaseAdmin();
    const now = new Date().toISOString();
    let patch: Record<string, unknown> = { updated_at: now };

    if (action === "rename") {
      if (typeof body.value !== "string" || !body.value.trim()) {
        return NextResponse.json({ error: "New file name is required." }, { status: 400 });
      }
      patch = { ...patch, display_name: body.value.trim() };
    } else if (action === "favorite") {
      patch = { ...patch, is_favorite: Boolean(body.value) };
    } else if (action === "move") {
      if (!body.folderId) {
        return NextResponse.json({ error: "folderId is required." }, { status: 400 });
      }

      const { data: targetFolder, error: folderError } = await supabase
        .from("research_folders")
        .select("id")
        .eq("id", body.folderId)
        .eq("owner_user_id", user.id)
        .maybeSingle();

      if (folderError) {
        throw new Error(folderError.message);
      }
      if (!targetFolder) {
        return NextResponse.json(
          { error: "That folder is no longer available. Refresh and try again." },
          { status: 404 }
        );
      }
      patch = { ...patch, folder_id: body.folderId };
    } else if (action === "trash") {
      patch = { ...patch, trashed_at: now };
    } else if (action === "restore") {
      patch = { ...patch, trashed_at: null };
    }

    const { data, error } = await supabase
      .from("ingestion_runs")
      .update(patch)
      .eq("id", runId)
      .eq("owner_user_id", user.id)
      .select("*")
      .single();

    if (error || !data) {
      throw new Error(error?.message ?? "Failed to update library file.");
    }

    return NextResponse.json({ run: data });
  } catch (error) {
    if (error instanceof LibraryActionError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    const message =
      error instanceof Error ? error.message : "Failed to update library file.";
    return NextResponse.json(
      { error: message },
      { status: message === "Folder not found." ? 404 : 500 }
    );
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ runId: string }> }
) {
  const user = await getAuthenticatedUserFromRequest(request);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { runId } = await params;
    const body = (await request.json()) as { action?: "copy" | "open" | "download" };
    const action = body.action;
    if (!action) {
      return NextResponse.json({ error: "Action is required." }, { status: 400 });
    }
    // "download" signs the same link as "open", but storage sends the file as
    // an attachment. A link's download attribute is ignored for a file on
    // another site, so Download PDF used to open the PDF like Open in new tab.
    const saving = action === "download";

    if (getDatabaseProvider() === "cloud-sql") {
      if (action === "copy") {
        const run = await cloudSqlLibraryRepository.copyRun(user.id, runId);
        return NextResponse.json({ run }, { status: 201 });
      }

      // Opening reads a shared repository's paper too (shared-repositories.ts); copying above stays the reader's own.
      const run = await cloudSqlLibraryRepository.getRun(await runDataOwner(user.id, runId), runId);
      if (!run) {
        return NextResponse.json({ error: "File not found." }, { status: 404 });
      }
      const inputPayload =
        run.input_payload && typeof run.input_payload === "object" && !Array.isArray(run.input_payload)
          ? run.input_payload
          : {};
      const driveWebViewLink =
        typeof inputPayload.drive_web_view_link === "string"
          ? inputPayload.drive_web_view_link
          : null;
      if (driveWebViewLink) {
        return NextResponse.json({ url: driveWebViewLink });
      }

      const sourcePath = String(run.source_path ?? "").trim();
      if (!sourcePath) {
        throw new Error("File path is unavailable for this item.");
      }
      // The file is read from the bucket its path names when that is a known
      // upload bucket: the pilot shares production's database, and signing
      // every path against this deployment's own bucket sent a 404 for each
      // paper uploaded through the other one.
      const stored = resolveStoredObject(sourcePath);
      if (!stored) {
        throw new Error("The stored cloud object path is invalid.");
      }
      const signedUrl = await createGcsSignedReadUrl({
        objectName: stored.objectName,
        bucketName: stored.known ? stored.bucket : undefined,
        expiresMinutes: 60,
        saveAs: saving ? downloadFileName(run.display_name || run.source_filename, run.source_filename || sourcePath) : undefined,
      });
      return NextResponse.json(saving ? { url: signedUrl, attachment: true } : { url: signedUrl });
    }

    const supabase = getSupabaseAdmin();
    const { data: original, error: originalError } = await supabase
      .from("ingestion_runs")
      .select("*")
      .eq("id", runId)
      .eq("owner_user_id", user.id)
      .single();

    if (originalError || !original) {
      throw new Error(originalError?.message ?? "File not found.");
    }

    if (action === "copy") {
      const displayName =
        String((original as { display_name?: string | null }).display_name ?? "") ||
        String((original as { source_filename?: string | null }).source_filename ?? "File");

      const { data: copy, error: copyError } = await supabase
        .from("ingestion_runs")
        .insert({
          owner_user_id: user.id,
          folder_id: (original as { folder_id?: string | null }).folder_id ?? null,
          source_type: (original as { source_type?: string }).source_type ?? "upload",
          status: (original as { status?: string }).status ?? "queued",
          source_filename:
            (original as { source_filename?: string | null }).source_filename ?? null,
          display_name: `${displayName} copy`,
          source_path: (original as { source_path?: string | null }).source_path ?? null,
          source_extension:
            (original as { source_extension?: string | null }).source_extension ?? null,
          mime_type: (original as { mime_type?: string | null }).mime_type ?? null,
          file_size_bytes:
            (original as { file_size_bytes?: number | null }).file_size_bytes ?? null,
          provider: (original as { provider?: string | null }).provider ?? null,
          model: (original as { model?: string | null }).model ?? null,
          is_favorite: false,
          copied_from_run_id: runId,
          input_payload:
            (original as { input_payload?: Record<string, unknown> | null }).input_payload ??
            {},
        })
        .select("*")
        .single();

      if (copyError || !copy) {
        throw new Error(copyError?.message ?? "Failed to copy file.");
      }

      return NextResponse.json({ run: copy }, { status: 201 });
    }

    const inputPayload =
      (original as { input_payload?: Record<string, unknown> | null }).input_payload ?? {};
    const driveWebViewLink =
      typeof inputPayload.drive_web_view_link === "string"
        ? inputPayload.drive_web_view_link
        : null;

    if (driveWebViewLink) {
      return NextResponse.json({ url: driveWebViewLink });
    }

    const sourcePath = (original as { source_path?: string | null }).source_path;
    if (!sourcePath) {
      throw new Error("File path is unavailable for this item.");
    }

    const names = original as { display_name?: string | null; source_filename?: string | null };
    const { data: signed, error: signedError } = await supabase.storage
      .from("paper-uploads")
      .createSignedUrl(
        sourcePath,
        60 * 60,
        saving ? { download: downloadFileName(names.display_name || names.source_filename, names.source_filename || sourcePath) } : undefined
      );

    if (signedError || !signed?.signedUrl) {
      throw new Error(signedError?.message ?? "Failed to open file.");
    }

    return NextResponse.json(saving ? { url: signed.signedUrl, attachment: true } : { url: signed.signedUrl });
  } catch (error) {
    if (error instanceof LibraryActionError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Failed to open library file.",
      },
      { status: 500 }
    );
  }
}
