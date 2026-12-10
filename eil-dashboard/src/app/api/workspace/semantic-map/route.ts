import { NextResponse } from "next/server";
import { dataOwnerFor, resolveRepositoryAccess } from "@/lib/shared-repositories";
import { z } from "zod";
import { getAuthenticatedUserFromRequest } from "@/lib/admin-auth";
import { getDatabaseProvider } from "@/lib/server-env";
import {
  createSemanticMapJob,
  failSemanticMap,
  getSemanticMap,
  loadSemanticMapCoverage,
  loadSemanticPaperDocuments,
  semanticSourceHash,
} from "@/lib/semantic-map-repository";
import { enqueueSemanticMapJob } from "@/lib/semantic-map-jobs";
import { processSemanticMapJob } from "@/lib/semantic-map-service";
import { getPublicRequestOrigin } from "@/lib/public-request-origin";
import { GuardError } from "@/lib/security-guards";

export const runtime = "nodejs";
export const maxDuration = 300;

const GenerateSchema = z.object({ projectId: z.string().uuid(), force: z.boolean().optional() });

function enabled(): boolean {
  return process.env.SEMANTIC_MAP_ENABLED === "true";
}

/**
 * Someone else's repository is "not found" whichever way it is asked for; a
 * spend refusal keeps its own words; anything else is logged, and the browser
 * is not shown a database error.
 */
function failure(error: unknown, action: "load" | "generate") {
  const message = error instanceof Error ? error.message : "";
  if (message === "Repository not found.") return NextResponse.json({ error: message }, { status: 404 });
  if (error instanceof GuardError) return NextResponse.json({ error: error.message }, { status: error.status });
  console.error("semantic_map_route_failed", { action, message: message.slice(0, 200) || "unknown_error" });
  return NextResponse.json(
    { error: action === "load" ? "The semantic map could not be loaded right now." : "The semantic map could not be generated right now." },
    { status: 500 }
  );
}

export async function GET(request: Request) {
  const user = await getAuthenticatedUserFromRequest(request);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!enabled()) return NextResponse.json({ error: "Semantic Map is not enabled." }, { status: 404 });
  if (getDatabaseProvider() !== "cloud-sql") {
    return NextResponse.json({ error: "Semantic Map requires Cloud SQL." }, { status: 503 });
  }
  const projectId = new URL(request.url).searchParams.get("projectId") ?? "";
  if (!z.string().uuid().safeParse(projectId).success) {
    return NextResponse.json({ error: "A valid repository ID is required." }, { status: 400 });
  }
  try {
    // A shared repository's map is its owner's, one for every reader (shared-repositories.ts).
    const ownerId = await dataOwnerFor(user.id, projectId);
    const [map, coverage] = await Promise.all([
      getSemanticMap(ownerId, projectId),
      loadSemanticMapCoverage(ownerId, projectId),
    ]);
    return NextResponse.json({ map, eligiblePapers: coverage.eligiblePapers, coverage });
  } catch (error) {
    return failure(error, "load");
  }
}

export async function POST(request: Request) {
  const user = await getAuthenticatedUserFromRequest(request);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!enabled()) return NextResponse.json({ error: "Semantic Map is not enabled." }, { status: 404 });
  if (getDatabaseProvider() !== "cloud-sql") {
    return NextResponse.json({ error: "Semantic Map requires Cloud SQL." }, { status: 503 });
  }
  const parsed = GenerateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "A valid repository ID is required." }, { status: 400 });
  try {
    // A reader of a shared repository can have its missing or out-of-date map
    // built, as the owner's and for everyone; only the owner rebuilds a
    // current one (shared-repositories.ts).
    const access = await resolveRepositoryAccess(user.id, parsed.data.projectId);
    const ownerId = access.dataOwnerId;
    const force = access.canEdit && Boolean(parsed.data.force);
    const papers = await loadSemanticPaperDocuments(ownerId, parsed.data.projectId);
    if (papers.length === 0) {
      return NextResponse.json({ error: "Analyze at least one paper before generating a semantic map." }, { status: 409 });
    }
    const sourceHash = semanticSourceHash(papers);
    const existing = await getSemanticMap(ownerId, parsed.data.projectId);
    if (!force && existing?.status === "succeeded" && !existing.stale) {
      return NextResponse.json({ map: existing, reused: true });
    }
    const mapId = await createSemanticMapJob(ownerId, parsed.data.projectId, sourceHash, papers.length);
    if (process.env.SEMANTIC_MAP_INLINE_JOBS === "true") {
      await processSemanticMapJob(ownerId, mapId);
      return NextResponse.json({ mapId, queued: false }, { status: 201 });
    }
    const callbackBaseUrl = getPublicRequestOrigin(request);
    const queued = await enqueueSemanticMapJob(mapId, ownerId, callbackBaseUrl);
    if (!queued) {
      await failSemanticMap(ownerId, mapId, new Error("Cloud Tasks could not enqueue semantic map generation."));
      return NextResponse.json({ error: "Map generation could not be queued. Try again shortly.", mapId }, { status: 503 });
    }
    return NextResponse.json({ mapId, queued: true }, { status: 202 });
  } catch (error) {
    return failure(error, "generate");
  }
}
