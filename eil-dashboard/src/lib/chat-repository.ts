import type { SupabaseClient } from "@supabase/supabase-js";
import type { PoolClient } from "pg";
import {
  appendWorkspaceMessage,
  createWorkspaceThread,
  deleteWorkspaceThread,
  getWorkspaceThreadDetail,
  listWorkspaceThreads,
  normalizeChatFolderId,
  replaceDeepResearchPlan,
} from "@/lib/chat-store";
import { withCloudSqlOwnerTransaction } from "@/lib/cloudsql/client";
import { getDatabaseProvider } from "@/lib/server-env";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import type {
  ChatThreadDetail,
  DeepResearchSessionRecord,
  DeepResearchStepRecord,
  WorkspaceMessageRecord,
  WorkspaceThreadSummary,
} from "@/types/research";

interface CreateThreadInput {
  ownerUserId: string;
  mode: "normal" | "deep_research";
  title: string;
  summary?: string | null;
}

interface AppendMessageInput {
  threadId: string;
  ownerUserId: string;
  folderId?: string | null;
  role: "user" | "assistant" | "system";
  messageKind?: "chat" | "deep_research_plan" | "deep_research_report" | "status";
  content: string;
  citations?: unknown[];
  metadata?: Record<string, unknown>;
}

interface EditUserMessageInput {
  ownerUserId: string;
  threadId: string;
  messageId: string;
  content: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface ReplaceDeepResearchPlanInput {
  threadId: string;
  ownerUserId: string;
  folderId?: string | null;
  sessionId?: string | null;
  prompt: string;
  title: string;
  summary: string;
  requiresAnalysis: boolean;
  pendingRunCount: number;
  sourcePolicy?: Record<string, unknown>;
  steps: Array<{
    position: number;
    title: string;
    description: string;
    tool_name: string;
    tool_input: Record<string, unknown>;
  }>;
}

export interface ThreadPage {
  /** Only rows older than this (updated_at for threads, created_at for messages). */
  before?: string | null;
  limit?: number;
}

export interface ChatRepository {
  listThreads(ownerUserId: string, page?: ThreadPage): Promise<WorkspaceThreadSummary[]>;
  /** Threads whose title, summary or any message contains the text, with the matching messages. */
  searchThreads(ownerUserId: string, query: string, limit?: number): Promise<ChatThreadDetail[]>;
  createThread(input: CreateThreadInput): Promise<WorkspaceThreadSummary>;
  updateThread(
    ownerUserId: string,
    threadId: string,
    patch: Partial<WorkspaceThreadSummary>
  ): Promise<void>;
  deleteThread(ownerUserId: string, threadId: string): Promise<void>;
  appendMessage(input: AppendMessageInput): Promise<WorkspaceMessageRecord>;
  updateMessageMetadata(
    ownerUserId: string,
    threadId: string,
    messageId: string,
    metadata: Record<string, unknown>
  ): Promise<void>;
  editUserMessage(input: EditUserMessageInput): Promise<void>;
  replaceDeepResearchPlan(input: ReplaceDeepResearchPlanInput): Promise<DeepResearchSessionRecord>;
  updateDeepResearchSession(
    ownerUserId: string,
    sessionId: string,
    patch: Partial<DeepResearchSessionRecord>
  ): Promise<void>;
  getThreadDetail(ownerUserId: string, threadId: string, page?: ThreadPage): Promise<ChatThreadDetail>;
}

/** The text of a search as a literal ILIKE pattern: %, _ and the escape itself are matched as typed. */
function likePattern(query: string): string {
  return `%${query.replace(/[!%_]/g, (character) => `!${character}`)}%`;
}

class SupabaseChatRepository implements ChatRepository {
  constructor(private readonly client: SupabaseClient = getSupabaseAdmin()) {}

  listThreads(ownerUserId: string, page?: ThreadPage) {
    return listWorkspaceThreads(this.client, ownerUserId, page);
  }

  async searchThreads(ownerUserId: string, query: string, limit = 40): Promise<ChatThreadDetail[]> {
    // PostgREST reads commas, brackets and dots in an or() filter as syntax, so
    // they are dropped from the search text rather than passed through.
    const pattern = `*${query.trim().replace(/[,().*%_!]/g, " ")}*`;
    const { data, error } = await this.client
      .from("workspace_threads")
      .select("*")
      .eq("owner_user_id", ownerUserId)
      .or(`title.ilike.${pattern},summary.ilike.${pattern}`)
      .order("updated_at", { ascending: false })
      .limit(limit);
    if (error) throw new Error(error.message);
    return ((data ?? []) as WorkspaceThreadSummary[]).map((thread) => ({ thread, messages: [] }));
  }

  createThread(input: CreateThreadInput) {
    return createWorkspaceThread(this.client, input);
  }

  async updateThread(
    ownerUserId: string,
    threadId: string,
    patch: Partial<WorkspaceThreadSummary>
  ): Promise<void> {
    const { error } = await this.client
      .from("workspace_threads")
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq("id", threadId)
      .eq("owner_user_id", ownerUserId);
    if (error) throw new Error(error.message);
  }

  deleteThread(ownerUserId: string, threadId: string) {
    return deleteWorkspaceThread(this.client, ownerUserId, threadId);
  }

  appendMessage(input: AppendMessageInput) {
    return appendWorkspaceMessage(this.client, input);
  }

  async updateMessageMetadata(ownerUserId: string, threadId: string, messageId: string, metadata: Record<string, unknown>): Promise<void> {
    const { error } = await this.client
      .from("workspace_messages")
      .update({ metadata, updated_at: new Date().toISOString() })
      .eq("id", messageId)
      .eq("thread_id", threadId)
      .eq("owner_user_id", ownerUserId);
    if (error) throw new Error(error.message);
  }

  async editUserMessage(input: EditUserMessageInput): Promise<void> {
    const { error: updateError } = await this.client
      .from("workspace_messages")
      .update({
        content: input.content,
        metadata: input.metadata,
        updated_at: new Date().toISOString(),
      })
      .eq("id", input.messageId)
      .eq("thread_id", input.threadId)
      .eq("owner_user_id", input.ownerUserId)
      .eq("role", "user");
    if (updateError) throw new Error(updateError.message);

    const { error: deleteError } = await this.client
      .from("workspace_messages")
      .delete()
      .eq("thread_id", input.threadId)
      .eq("owner_user_id", input.ownerUserId)
      .gt("created_at", input.createdAt);
    if (deleteError) throw new Error(deleteError.message);
  }

  replaceDeepResearchPlan(input: ReplaceDeepResearchPlanInput) {
    return replaceDeepResearchPlan(this.client, input);
  }

  async updateDeepResearchSession(
    ownerUserId: string,
    sessionId: string,
    patch: Partial<DeepResearchSessionRecord>
  ): Promise<void> {
    const { error } = await this.client
      .from("deep_research_sessions")
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq("id", sessionId)
      .eq("owner_user_id", ownerUserId);
    if (error) throw new Error(error.message);
  }

  getThreadDetail(ownerUserId: string, threadId: string) {
    return getWorkspaceThreadDetail(this.client, ownerUserId, threadId);
  }
}

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value;
  return new Date(0).toISOString();
}

function threadRow(row: Record<string, unknown>): WorkspaceThreadSummary {
  return {
    ...(row as unknown as WorkspaceThreadSummary),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

function messageRow(row: Record<string, unknown>): WorkspaceMessageRecord {
  return {
    ...(row as unknown as WorkspaceMessageRecord),
    citations: Array.isArray(row.citations)
      ? (row.citations as WorkspaceMessageRecord["citations"])
      : [],
    metadata:
      row.metadata && typeof row.metadata === "object"
        ? (row.metadata as WorkspaceMessageRecord["metadata"])
        : {},
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

function deepResearchStepRow(row: Record<string, unknown>): DeepResearchStepRecord {
  return {
    ...(row as unknown as DeepResearchStepRecord),
    input_payload: row.input_payload && typeof row.input_payload === "object"
      ? row.input_payload as DeepResearchStepRecord["input_payload"] : {},
    output_payload: row.output_payload && typeof row.output_payload === "object"
      ? row.output_payload as DeepResearchStepRecord["output_payload"] : {},
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
  };
}

function deepResearchSessionRow(
  row: Record<string, unknown>,
  steps: DeepResearchStepRecord[] = []
): DeepResearchSessionRecord {
  return {
    ...(row as unknown as DeepResearchSessionRecord),
    requires_analysis: Boolean(row.requires_analysis),
    pending_run_count: Number(row.pending_run_count ?? 0),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    completed_at: row.completed_at ? iso(row.completed_at) : null,
    steps,
  };
}

class CloudSqlChatRepository implements ChatRepository {
  private async loadDeepResearchSession(
    client: PoolClient,
    ownerUserId: string,
    sessionId: string
  ): Promise<DeepResearchSessionRecord> {
    const session = await client.query<Record<string, unknown>>(
      `SELECT * FROM public.deep_research_sessions WHERE id=$1 AND owner_user_id=$2 LIMIT 1`,
      [sessionId, ownerUserId]
    );
    if (!session.rows[0]) throw new Error("Deep research session not found.");
    const steps = await client.query<Record<string, unknown>>(
      `SELECT * FROM public.deep_research_steps
       WHERE session_id=$1 AND owner_user_id=$2 ORDER BY position ASC`,
      [sessionId, ownerUserId]
    );
    return deepResearchSessionRow(session.rows[0], steps.rows.map(deepResearchStepRow));
  }

  listThreads(ownerUserId: string, page?: ThreadPage): Promise<WorkspaceThreadSummary[]> {
    const limit = Math.min(Math.max(page?.limit ?? 100, 1), 200);
    return withCloudSqlOwnerTransaction(ownerUserId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `
          SELECT t.*
          FROM public.workspace_threads t
          WHERE t.owner_user_id = $1
            AND ($2::timestamptz IS NULL OR t.updated_at < $2::timestamptz)
          ORDER BY t.updated_at DESC
          LIMIT $3
        `,
        [ownerUserId, page?.before ?? null, limit]
      );
      return result.rows.map(threadRow);
    });
  }

  searchThreads(ownerUserId: string, query: string, limit = 40): Promise<ChatThreadDetail[]> {
    const pattern = likePattern(query.trim());
    return withCloudSqlOwnerTransaction(ownerUserId, async (client) => {
      // Every conversation is searched, not only the ones the sidebar holds,
      // and each result carries up to three of its matching messages.
      const threads = await client.query<Record<string, unknown>>(
        `
          SELECT t.*
          FROM public.workspace_threads t
          WHERE t.owner_user_id = $1
            AND (
              t.title ILIKE $2 ESCAPE '!'
              OR t.summary ILIKE $2 ESCAPE '!'
              OR EXISTS (
                SELECT 1 FROM public.workspace_messages m
                WHERE m.thread_id = t.id AND m.owner_user_id = $1 AND m.content ILIKE $2 ESCAPE '!'
              )
            )
          ORDER BY t.updated_at DESC
          LIMIT $3
        `,
        [ownerUserId, pattern, Math.min(Math.max(limit, 1), 100)]
      );
      if (threads.rows.length === 0) return [];
      const ids = threads.rows.map((row) => String(row.id));
      const messages = await client.query<Record<string, unknown>>(
        `
          SELECT * FROM (
            SELECT m.*, row_number() OVER (PARTITION BY m.thread_id ORDER BY m.created_at DESC) AS match_rank
            FROM public.workspace_messages m
            WHERE m.owner_user_id = $1 AND m.thread_id = ANY($2::uuid[]) AND m.content ILIKE $3 ESCAPE '!'
          ) ranked
          WHERE ranked.match_rank <= 3
        `,
        [ownerUserId, ids, pattern]
      );
      const byThread = new Map<string, WorkspaceMessageRecord[]>();
      messages.rows.forEach((row) => {
        const threadId = String(row.thread_id);
        byThread.set(threadId, [...(byThread.get(threadId) ?? []), messageRow(row)]);
      });
      return threads.rows.map((row) => ({ thread: threadRow(row), messages: byThread.get(String(row.id)) ?? [] }));
    });
  }

  createThread(input: CreateThreadInput): Promise<WorkspaceThreadSummary> {
    return withCloudSqlOwnerTransaction(input.ownerUserId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `
          INSERT INTO public.workspace_threads (
            owner_user_id, folder_id, mode, title, summary, updated_at
          ) VALUES ($1, NULL, $2, $3, $4, now())
          RETURNING *
        `,
        [input.ownerUserId, input.mode, input.title, input.summary ?? null]
      );
      if (!result.rows[0]) throw new Error("Failed to create workspace thread.");
      return threadRow(result.rows[0]);
    });
  }

  updateThread(
    ownerUserId: string,
    threadId: string,
    patch: Partial<WorkspaceThreadSummary>
  ): Promise<void> {
    return withCloudSqlOwnerTransaction(ownerUserId, async (client) => {
      const result = await client.query(
        `
          UPDATE public.workspace_threads
          SET
            title = COALESCE($3, title),
            summary = CASE WHEN $4 THEN $5 ELSE summary END,
            updated_at = now()
          WHERE id = $1 AND owner_user_id = $2
        `,
        [
          threadId,
          ownerUserId,
          patch.title ?? null,
          Object.prototype.hasOwnProperty.call(patch, "summary"),
          patch.summary ?? null,
        ]
      );
      if (result.rowCount === 0) throw new Error("Chat thread not found.");
    });
  }

  deleteThread(ownerUserId: string, threadId: string): Promise<void> {
    return withCloudSqlOwnerTransaction(ownerUserId, async (client) => {
      await client.query(
        `DELETE FROM public.workspace_threads WHERE id = $1 AND owner_user_id = $2`,
        [threadId, ownerUserId]
      );
    });
  }

  appendMessage(input: AppendMessageInput): Promise<WorkspaceMessageRecord> {
    return withCloudSqlOwnerTransaction(input.ownerUserId, async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `
          INSERT INTO public.workspace_messages (
            thread_id, owner_user_id, folder_id, role, message_kind,
            content, citations, metadata, updated_at
          )
          -- A folder that is not the reader's own (one in a repository
          -- shared with everyone, shared-repositories.ts) is not kept on the
          -- message; the message is, with its scope in the metadata.
          SELECT $1, $2,
            CASE WHEN EXISTS (
              SELECT 1 FROM public.research_folders
              WHERE id = $3::uuid AND owner_user_id = $2
            ) THEN $3::uuid ELSE NULL END,
            $4, $5, $6, $7::jsonb, $8::jsonb, now()
          WHERE EXISTS (
            SELECT 1 FROM public.workspace_threads
            WHERE id = $1 AND owner_user_id = $2
          )
          RETURNING *
        `,
        [
          input.threadId,
          input.ownerUserId,
          normalizeChatFolderId(input.folderId),
          input.role,
          input.messageKind ?? "chat",
          input.content,
          JSON.stringify(input.citations ?? []),
          JSON.stringify(input.metadata ?? {}),
        ]
      );
      if (!result.rows[0]) throw new Error("Failed to append workspace message.");
      return messageRow(result.rows[0]);
    });
  }

  updateMessageMetadata(ownerUserId: string, threadId: string, messageId: string, metadata: Record<string, unknown>): Promise<void> {
    return withCloudSqlOwnerTransaction(ownerUserId, async (client) => {
      const result = await client.query(
        `UPDATE public.workspace_messages SET metadata=$4::jsonb, updated_at=now()
         WHERE id=$1 AND thread_id=$2 AND owner_user_id=$3`,
        [messageId, threadId, ownerUserId, JSON.stringify(metadata)]
      );
      if (result.rowCount === 0) throw new Error("Chat message not found.");
    });
  }

  editUserMessage(input: EditUserMessageInput): Promise<void> {
    return withCloudSqlOwnerTransaction(input.ownerUserId, async (client) => {
      const updated = await client.query(
        `
          UPDATE public.workspace_messages
          SET content = $4, metadata = $5::jsonb, updated_at = now()
          WHERE id = $1 AND thread_id = $2 AND owner_user_id = $3 AND role = 'user'
        `,
        [
          input.messageId,
          input.threadId,
          input.ownerUserId,
          input.content,
          JSON.stringify(input.metadata),
        ]
      );
      if (updated.rowCount === 0) throw new Error("Chat message not found.");
      await client.query(
        `UPDATE public.repository_chat_jobs
         SET status='canceled',completed_at=now(),updated_at=now()
         WHERE thread_id=$1 AND owner_user_id=$2 AND status IN ('queued','processing')
           AND created_at > $3::timestamptz`,
        [input.threadId, input.ownerUserId, input.createdAt]
      );
      await client.query(
        `
          DELETE FROM public.workspace_messages
          WHERE thread_id = $1 AND owner_user_id = $2 AND created_at > $3::timestamptz
        `,
        [input.threadId, input.ownerUserId, input.createdAt]
      );
    });
  }

  replaceDeepResearchPlan(input: ReplaceDeepResearchPlanInput): Promise<DeepResearchSessionRecord> {
    return withCloudSqlOwnerTransaction(input.ownerUserId, async (client) => {
      let sessionId = input.sessionId ?? null;
      if (sessionId) {
        const updated = await client.query(
          `UPDATE public.deep_research_sessions SET
             prompt=$3, plan_summary=$4, requires_analysis=$5, pending_run_count=$6,
             status='planned', final_report=NULL, last_error=NULL, updated_at=now(), completed_at=NULL
           WHERE id=$1 AND owner_user_id=$2`,
          [sessionId, input.ownerUserId, input.prompt, input.summary, input.requiresAnalysis, input.pendingRunCount]
        );
        if (updated.rowCount === 0) throw new Error("Deep research session not found.");
        await client.query(
          `DELETE FROM public.deep_research_steps WHERE session_id=$1 AND owner_user_id=$2`,
          [sessionId, input.ownerUserId]
        );
      } else {
        const created = await client.query<{ id: string }>(
          `INSERT INTO public.deep_research_sessions
             (thread_id,owner_user_id,folder_id,prompt,plan_summary,requires_analysis,pending_run_count,status,updated_at)
           SELECT $1,$2,$3,$4,$5,$6,$7,'planned',now()
           WHERE EXISTS (SELECT 1 FROM public.workspace_threads WHERE id=$1 AND owner_user_id=$2)
           RETURNING id`,
          [input.threadId, input.ownerUserId, normalizeChatFolderId(input.folderId), input.prompt, input.summary,
            input.requiresAnalysis, input.pendingRunCount]
        );
        if (!created.rows[0]) throw new Error("Failed to create deep research session.");
        sessionId = created.rows[0].id;
      }

      for (const step of input.steps) {
        await client.query(
          `INSERT INTO public.deep_research_steps
             (session_id,owner_user_id,position,title,description,tool_name,status,input_payload,output_payload,updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,'planned',$7::jsonb,'{}'::jsonb,now())`,
          [sessionId, input.ownerUserId, step.position, step.title, step.description,
            step.tool_name, JSON.stringify(step.tool_input)]
        );
      }

      await client.query(
        `DELETE FROM public.workspace_messages
         WHERE thread_id=$1 AND owner_user_id=$2
           AND message_kind IN ('deep_research_plan','deep_research_report')`,
        [input.threadId, input.ownerUserId]
      );
      await client.query(
        `INSERT INTO public.workspace_messages
           (thread_id,owner_user_id,folder_id,role,message_kind,content,citations,metadata,updated_at)
         VALUES ($1,$2,$3,'assistant','deep_research_plan',$4,'[]'::jsonb,$5::jsonb,now())`,
        [input.threadId, input.ownerUserId, normalizeChatFolderId(input.folderId), input.summary,
          JSON.stringify({ sessionId, requiresAnalysis: input.requiresAnalysis,
            pendingRunCount: input.pendingRunCount, sourcePolicy: input.sourcePolicy ?? null })]
      );
      await client.query(
        `UPDATE public.workspace_threads SET title=$3,summary=$4,updated_at=now()
         WHERE id=$1 AND owner_user_id=$2`,
        [input.threadId, input.ownerUserId, input.title, input.summary]
      );
      return this.loadDeepResearchSession(client, input.ownerUserId, sessionId);
    });
  }

  updateDeepResearchSession(
    ownerUserId: string,
    sessionId: string,
    patch: Partial<DeepResearchSessionRecord>
  ): Promise<void> {
    return withCloudSqlOwnerTransaction(ownerUserId, async (client) => {
      const result = await client.query(
        `UPDATE public.deep_research_sessions SET
           status=COALESCE($3,status),
           pending_run_count=COALESCE($4,pending_run_count),
           requires_analysis=COALESCE($5,requires_analysis),
           last_error=CASE WHEN $6 THEN $7 ELSE last_error END,
           completed_at=CASE WHEN $8 THEN $9::timestamptz ELSE completed_at END,
           updated_at=now()
         WHERE id=$1 AND owner_user_id=$2`,
        [sessionId, ownerUserId, patch.status ?? null, patch.pending_run_count ?? null,
          patch.requires_analysis ?? null, Object.prototype.hasOwnProperty.call(patch, "last_error"),
          patch.last_error ?? null, Object.prototype.hasOwnProperty.call(patch, "completed_at"),
          patch.completed_at ?? null]
      );
      if (result.rowCount === 0) throw new Error("Deep research session not found.");
    });
  }

  getThreadDetail(ownerUserId: string, threadId: string, page?: ThreadPage): Promise<ChatThreadDetail> {
    const limit = Math.min(Math.max(page?.limit ?? 200, 1), 500);
    return withCloudSqlOwnerTransaction(ownerUserId, async (client) => {
      const thread = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.workspace_threads WHERE id = $1 AND owner_user_id = $2 LIMIT 1`,
        [threadId, ownerUserId]
      );
      if (!thread.rows[0]) throw new Error("Chat thread not found.");
      // The newest page, read in reverse and put back in order. It used to be
      // the first 200 messages, so in a long conversation every new message
      // was the one left out.
      const messages = await client.query<Record<string, unknown>>(
        `
          SELECT * FROM public.workspace_messages
          WHERE thread_id = $1 AND owner_user_id = $2
            AND ($3::timestamptz IS NULL OR created_at < $3::timestamptz)
          ORDER BY created_at DESC
          LIMIT $4
        `,
        [threadId, ownerUserId, page?.before ?? null, limit + 1]
      );
      const hasEarlierMessages = messages.rows.length > limit;
      const newestPage = messages.rows.slice(0, limit).reverse();
      const sessions = await client.query<Record<string, unknown>>(
        `SELECT * FROM public.deep_research_sessions
         WHERE thread_id=$1 AND owner_user_id=$2 ORDER BY created_at DESC LIMIT 1`,
        [threadId, ownerUserId]
      );
      const deepResearchSession = sessions.rows[0]
        ? await this.loadDeepResearchSession(client, ownerUserId, String(sessions.rows[0].id))
        : null;
      return {
        thread: threadRow(thread.rows[0]),
        messages: newestPage.map(messageRow),
        hasEarlierMessages,
        deepResearchSession,
      };
    });
  }
}

export function getChatRepository(): ChatRepository {
  return getDatabaseProvider() === "cloud-sql"
    ? new CloudSqlChatRepository()
    : new SupabaseChatRepository();
}
