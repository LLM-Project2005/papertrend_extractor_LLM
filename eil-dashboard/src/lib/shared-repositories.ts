/*
 * Shared repositories (2026-12-09, cloudsql/20261209_shared_repositories.sql).
 *
 * An admin can share one of their repositories with every account: the EIL
 * papers, ready for everyone to read and ask about. Nothing is copied. A
 * reader's request for a shared repository reads the owner's rows, in a
 * transaction as the owner (the database keeps each transaction to one
 * owner's rows), so the papers, their stored PDFs and every cache built from
 * them exist once.
 *
 * Who reads and who owns stay apart:
 * - the data owner (this module's answer) is whose papers are read;
 * - the reader keeps their own chats, tables, usage and spend limits.
 * Every write path still filters by the signed-in user's own id, so a reader
 * can change nothing in a shared repository; only its owner edits it.
 */
import { withCloudSqlOwnerTransaction, withCloudSqlServiceTransaction } from "@/lib/cloudsql/client";
import { getDatabaseProvider } from "@/lib/server-env";
import type { WorkspaceProjectRow } from "@/types/database";

export interface SharedRepository {
  id: string;
  ownerUserId: string;
  organizationId: string;
  row: WorkspaceProjectRow;
}

/** How long a server instance trusts its list; sharing or unsharing reaches every instance within this. */
export const SHARED_LIST_TTL_MS = 30_000;

let cached: { at: number; list: Promise<SharedRepository[]> } | null = null;

async function readSharedRepositories(): Promise<SharedRepository[]> {
  if (getDatabaseProvider() !== "cloud-sql") return [];
  const result = await withCloudSqlServiceTransaction((client) =>
    client.query<WorkspaceProjectRow & { owner_user_id: string; shared_with_all: boolean }>(
      `SELECT * FROM public.workspace_projects WHERE shared_with_all ORDER BY name ASC, id ASC`
    )
  );
  return result.rows.map((row) => ({
    id: row.id,
    ownerUserId: row.owner_user_id,
    organizationId: row.organization_id,
    row,
  }));
}

/** Every repository shared with all accounts. Read at most once per SHARED_LIST_TTL_MS per instance. */
export function listSharedRepositories(now = Date.now()): Promise<SharedRepository[]> {
  if (cached && now - cached.at < SHARED_LIST_TTL_MS) return cached.list;
  const list = readSharedRepositories().catch((error) => {
    // A failed read is not "nothing is shared": the next call tries again.
    if (cached?.list === list) cached = null;
    throw error;
  });
  cached = { at: now, list };
  return list;
}

/** After this instance shares or unshares a repository. */
export function forgetSharedRepositories(): void {
  cached = null;
}

export interface RepositoryAccess {
  /** Whose rows hold this repository's papers. */
  dataOwnerId: string;
  /** Shared with every account. */
  shared: boolean;
  /** The reader may change it: they own it. */
  canEdit: boolean;
}

/**
 * Whose papers a request for this repository reads. Anything but a shared
 * repository of someone else reads the reader's own rows, exactly as before;
 * a repository that is neither theirs nor shared then finds nothing.
 */
export async function resolveRepositoryAccess(viewerId: string, projectId?: string | null): Promise<RepositoryAccess> {
  const own: RepositoryAccess = { dataOwnerId: viewerId, shared: false, canEdit: true };
  if (!projectId) return own;
  const shared = (await listSharedRepositories()).find((repository) => repository.id === projectId);
  if (!shared) return own;
  if (shared.ownerUserId === viewerId) return { ...own, shared: true };
  return { dataOwnerId: shared.ownerUserId, shared: true, canEdit: false };
}

/** The data owner alone, for routes that only read. */
export async function dataOwnerFor(viewerId: string, projectId?: string | null): Promise<string> {
  return (await resolveRepositoryAccess(viewerId, projectId)).dataOwnerId;
}

/**
 * For a request that names only a paper's run (open a PDF, read its
 * analysis): the reader's own run first, then a run in a shared repository.
 * A trashed run of a shared repository is not shared.
 */
export async function runDataOwner(viewerId: string, runId: string): Promise<string> {
  if (getDatabaseProvider() !== "cloud-sql" || !runId) return viewerId;
  const own = await withCloudSqlOwnerTransaction(viewerId, (client) =>
    client.query(`SELECT 1 FROM public.ingestion_runs WHERE id::text = $1 AND owner_user_id = $2 LIMIT 1`, [runId, viewerId])
  );
  if (own.rows.length > 0) return viewerId;
  for (const repository of await listSharedRepositories()) {
    if (repository.ownerUserId === viewerId) continue;
    const found = await withCloudSqlOwnerTransaction(repository.ownerUserId, (client) =>
      client.query(
        `SELECT 1
         FROM public.ingestion_runs ir
         JOIN public.research_folders rf ON rf.id = ir.folder_id AND rf.owner_user_id = ir.owner_user_id
         WHERE ir.id::text = $1 AND ir.owner_user_id = $2 AND rf.project_id = $3 AND ir.trashed_at IS NULL
         LIMIT 1`,
        [runId, repository.ownerUserId, repository.id]
      )
    );
    if (found.rows.length > 0) return repository.ownerUserId;
  }
  return viewerId;
}

/** The fields a reader is shown of a shared repository they do not own: not the owner's id. */
export function sharedRepositoryForReader(
  repository: SharedRepository,
  organizationId: string
): WorkspaceProjectRow & { shared_with_all: true; can_edit: false } {
  const { owner_user_id: _owner, ...row } = repository.row;
  void _owner;
  return { ...row, organization_id: organizationId, shared_with_all: true, can_edit: false };
}

/** A paper of a shared repository, as a reader sees it: not the owner's id, and never a favourite of theirs. */
export function sharedRunForReader<T extends { owner_user_id?: unknown; is_favorite?: unknown }>(run: T): Omit<T, "owner_user_id"> {
  const { owner_user_id: _owner, ...rest } = run;
  void _owner;
  return "is_favorite" in rest ? { ...rest, is_favorite: false } : rest;
}
