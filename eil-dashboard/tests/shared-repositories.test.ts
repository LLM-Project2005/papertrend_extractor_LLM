/*
 * A repository an admin shares with every account (2026-12-09,
 * shared-repositories.ts, cloudsql/20261209_shared_repositories.sql): the EIL
 * papers, ready for everyone to read and ask about, stored once.
 *
 * The routes run as written against PGlite under the app's own role, with
 * row-level security on (tests/support/route-harness.ts): a reader is served
 * the owner's rows, changes none of them, and nothing is copied.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { params, routeHarness } from "./support/route-harness";
import { resolveServerOnlyAsServer } from "./support/stub-bootsec-server-only";

resolveServerOnlyAsServer();

const ADMIN = "00000000-0000-4000-8000-0000000000aa";
const READER = "00000000-0000-4000-8000-0000000000bb";
const NEWCOMER = "00000000-0000-4000-8000-0000000000cc";
const ORG = "00000000-0000-4000-8000-0000000000c1";
const READER_ORG = "00000000-0000-4000-8000-0000000000c2";
const PROJECT = "00000000-0000-4000-8000-0000000000a1";
const READER_PROJECT = "00000000-0000-4000-8000-0000000000a2";
const FOLDER = "00000000-0000-4000-8000-0000000000f1";
const READER_FOLDER = "00000000-0000-4000-8000-0000000000f2";
const PAPERS = [
  { run: "11111111-1111-4111-8111-111111111111", title: "Peer feedback in L2 writing", year: "2021", body: "Peer feedback improved revision quality in writing classes." },
  { run: "22222222-2222-4222-8222-222222222222", title: "Mobile vocabulary apps", year: "2022", body: "Daily app use improved vocabulary retention over eight weeks." },
  { run: "33333333-3333-4333-8333-333333333333", title: "Teacher assessment literacy", year: "2023", body: "Rubric use varied widely between schools." },
];
const TRASHED_RUN = "44444444-4444-4444-8444-444444444444";
const READER_RUN = "55555555-5555-4555-8555-555555555555";
const DRIVE_LINK = "https://drive.google.com/file/d/eil-paper/view";

async function world(ownerRls: boolean) {
  const harness = await routeHarness();
  const { forgetSharedRepositories } = await import("../src/lib/shared-repositories");
  forgetSharedRepositories();
  // Each world numbers its tokens from 1 again: no sign-in kept from the last.
  (await import("../src/lib/auth/adapter")).clearVerifiedIdentities();
  const admin = await harness.signIn(ADMIN, { role: "admin", email: "team@papertrend.test" });
  const reader = await harness.signIn(READER);
  // Forced owner policies on the repository tables (phase3_owner_rls.sql), the
  // stricter of the two ways the database may be set up: the code filters on
  // the owner either way, and the shared repository must work under both.
  if (ownerRls) await harness.db.exec(readFileSync(new URL("../cloudsql/phase3_owner_rls.sql", import.meta.url), "utf8"));
  const { paperIdFromRunId } = await import("../src/lib/paper-id");
  await harness.db.exec(`
    INSERT INTO workspace_organizations (id, owner_user_id, name) VALUES ('${ORG}', '${ADMIN}', 'Team');
    INSERT INTO workspace_organizations (id, owner_user_id, name) VALUES ('${READER_ORG}', '${READER}', 'Personal repositories');
    INSERT INTO workspace_projects (id, organization_id, owner_user_id, name, analysis_profile, analysis_profile_version, analysis_profile_hash, analysis_profile_updated_at)
      VALUES ('${PROJECT}', '${ORG}', '${ADMIN}', 'EIL', '{}'::jsonb, 2, 'test', now()),
             ('${READER_PROJECT}', '${READER_ORG}', '${READER}', 'My thesis', '{}'::jsonb, 2, 'test', now());
    INSERT INTO research_folders (id, owner_user_id, organization_id, name, project_id) VALUES ('${FOLDER}', '${ADMIN}', '${ORG}', 'Studies', '${PROJECT}');
    INSERT INTO research_folders (id, owner_user_id, organization_id, name, project_id) VALUES ('${READER_FOLDER}', '${READER}', '${READER_ORG}', 'Mine', '${READER_PROJECT}');
  `);
  for (const paper of PAPERS) {
    const paperId = paperIdFromRunId(paper.run);
    await harness.db.query(
      `INSERT INTO ingestion_runs (id, owner_user_id, folder_id, source_type, status, source_filename, source_path, input_payload, is_favorite)
       VALUES ($1, $2, $3, 'upload', 'succeeded', 'paper.pdf', $5, $4::jsonb, true)`,
      [paper.run, ADMIN, FOLDER, JSON.stringify({ drive_web_view_link: DRIVE_LINK }), `pending/Studies/${paper.run}/paper.pdf`]
    );
    await harness.db.query(`INSERT INTO papers (id, owner_user_id, folder_id, year, title) VALUES ($1, $2, $3, $4, $5)`, [paperId, ADMIN, FOLDER, paper.year, paper.title]);
    await harness.db.query(
      `INSERT INTO paper_content (paper_id, owner_user_id, folder_id, body, ingestion_run_id) VALUES ($1, $2, $3, $4, $5)`,
      [paperId, ADMIN, FOLDER, paper.body, paper.run]
    );
  }
  await harness.db.query(
    `INSERT INTO ingestion_runs (id, owner_user_id, folder_id, source_type, status, source_filename, input_payload, trashed_at)
     VALUES ($1, $2, $3, 'upload', 'succeeded', 'trashed.pdf', $4::jsonb, now())`,
    [TRASHED_RUN, ADMIN, FOLDER, JSON.stringify({ drive_web_view_link: DRIVE_LINK })]
  );
  await harness.db.query(
    `INSERT INTO ingestion_runs (id, owner_user_id, folder_id, source_type, status, source_filename, input_payload)
     VALUES ($1, $2, $3, 'upload', 'succeeded', 'mine.pdf', '{}'::jsonb)`,
    [READER_RUN, READER, READER_FOLDER]
  );
  const json = async (response: Response) => ({ status: response.status, body: (await response.json()) as Record<string, unknown> });
  const call = async (path: string, handler: (request: Request, context?: never) => Promise<Response>, init: Parameters<typeof harness.request>[1] = {}, context?: unknown) =>
    json(await handler(harness.request(path, init), context as never));
  const share = async (shared: boolean, headers = admin) => {
    const route = await import("../src/app/api/workspace/projects/[projectId]/route");
    return call(`/api/workspace/projects/${PROJECT}`, route.PATCH as never, { method: "PATCH", headers, body: { sharedWithAll: shared } }, params({ projectId: PROJECT }));
  };
  const counts = async () => {
    const result = await harness.db.query<{ runs: number; papers: number; folders: number; projects: number }>(
      `SELECT (SELECT count(*)::int FROM ingestion_runs) AS runs, (SELECT count(*)::int FROM papers) AS papers,
              (SELECT count(*)::int FROM research_folders) AS folders, (SELECT count(*)::int FROM workspace_projects) AS projects`
    );
    return result.rows[0];
  };
  return { ...harness, admin, reader, call, share, counts, paperIdFromRunId };
}

for (const ownerRls of [false, true]) {
  const mode = ownerRls ? "owner policies forced" : "owner filters in the code";

  test(`${mode}: only an admin shares, and only their own repository`, async () => {
    const w = await world(ownerRls);
    const member = await w.signIn("00000000-0000-4000-8000-0000000000dd");
    assert.equal((await w.share(true, member)).status, 403, "a member cannot share");
    assert.equal((await w.share(true, w.reader)).status, 403);
    const otherAdmin = await w.signIn("00000000-0000-4000-8000-0000000000ee", { role: "admin" });
    assert.equal((await w.share(true, otherAdmin)).status, 404, "another admin cannot share someone else's");
    const shared = await w.share(true);
    assert.equal(shared.status, 200);
    assert.deepEqual(shared.body.project, { id: PROJECT, shared_with_all: true });
    const stored = await w.db.query<{ shared_with_all: boolean }>(`SELECT shared_with_all FROM workspace_projects WHERE id = $1`, [PROJECT]);
    assert.equal(stored.rows[0].shared_with_all, true);
  });

  test(`${mode}: before it is shared a reader sees nothing of it; after, every account lists it, read-only and without the owner's id`, async () => {
    const w = await world(ownerRls);
    const projects = await import("../src/app/api/workspace/projects/route");
    const before = await w.call("/api/workspace/projects", projects.GET as never, { headers: w.reader });
    assert.deepEqual((before.body.projects as Array<{ id: string }>).map((project) => project.id), [READER_PROJECT]);

    await w.share(true);
    const after = await w.call("/api/workspace/projects", projects.GET as never, { headers: w.reader });
    const listed = after.body.projects as Array<Record<string, unknown>>;
    assert.deepEqual(listed.map((project) => project.id).sort(), [PROJECT, READER_PROJECT].sort());
    const eil = listed.find((project) => project.id === PROJECT)!;
    assert.equal(eil.can_edit, false);
    assert.equal(eil.shared_with_all, true);
    assert.equal(eil.organization_id, READER_ORG, "listed under the reader's own organization, which the app keeps internal");
    assert.equal("owner_user_id" in eil, false, "the owner's id is not sent");
    assert.equal(listed.find((project) => project.id === READER_PROJECT)!.can_edit, true);

    // The owner sees it once, as their own and shared.
    const own = await w.call("/api/workspace/projects", projects.GET as never, { headers: w.admin });
    const ownList = own.body.projects as Array<Record<string, unknown>>;
    assert.equal(ownList.length, 1);
    assert.equal(ownList[0].can_edit, true);
    assert.equal(ownList[0].shared_with_all, true);
  });

  test(`${mode}: a brand-new account opens on the shared repository: it is given its first organization`, async () => {
    const w = await world(ownerRls);
    await w.share(true);
    const newcomer = await w.signIn(NEWCOMER);
    const projects = await import("../src/app/api/workspace/projects/route");
    const listed = await w.call("/api/workspace/projects", projects.GET as never, { headers: newcomer });
    const rows = listed.body.projects as Array<Record<string, unknown>>;
    assert.deepEqual(rows.map((project) => project.id), [PROJECT]);
    const organizations = await w.db.query<{ id: string; name: string }>(`SELECT id, name FROM workspace_organizations WHERE owner_user_id = $1`, [NEWCOMER]);
    assert.equal(organizations.rows.length, 1);
    assert.equal(organizations.rows[0].name, "Personal repositories");
    assert.equal(rows[0].organization_id, organizations.rows[0].id);
    // Asking again makes no second one.
    await w.call("/api/workspace/projects", projects.GET as never, { headers: newcomer });
    const again = await w.db.query(`SELECT 1 FROM workspace_organizations WHERE owner_user_id = $1`, [NEWCOMER]);
    assert.equal(again.rows.length, 1);
  });

  test(`${mode}: a reader reads the shared papers: folders, the Library, a PDF, the analysis and a paper link`, async () => {
    const w = await world(ownerRls);
    const folders = await import("../src/app/api/workspace/folders/route");
    const library = await import("../src/app/api/workspace/library/route");
    const run = await import("../src/app/api/workspace/library/[runId]/route");
    const analysis = await import("../src/app/api/workspace/library/[runId]/analysis/route");
    const resolve = await import("../src/app/api/workspace/library/resolve/route");

    // Not shared yet: nothing.
    const hidden = await w.call(`/api/workspace/library?projectId=${PROJECT}`, library.GET as never, { headers: w.reader });
    assert.deepEqual(hidden.body.runs, []);
    const closed = await w.call(`/api/workspace/library/${PAPERS[0].run}`, run.POST as never, { headers: w.reader, body: { action: "open" } }, params({ runId: PAPERS[0].run }));
    assert.equal(closed.status, 404);

    await w.share(true);
    const allFolders = await w.call("/api/workspace/folders", folders.GET as never, { headers: w.reader });
    const folderRows = allFolders.body.folders as Array<Record<string, unknown>>;
    assert.deepEqual(folderRows.map((folder) => folder.id).sort(), [FOLDER, READER_FOLDER].sort());
    assert.equal("owner_user_id" in folderRows.find((folder) => folder.id === FOLDER)!, false);
    const projectFolders = await w.call(`/api/workspace/folders?projectId=${PROJECT}`, folders.GET as never, { headers: w.reader });
    assert.deepEqual((projectFolders.body.folders as Array<{ id: string }>).map((folder) => folder.id), [FOLDER]);

    const listed = await w.call(`/api/workspace/library?projectId=${PROJECT}&includeTrashed=true`, library.GET as never, { headers: w.reader });
    const runs = listed.body.runs as Array<Record<string, unknown>>;
    assert.deepEqual(runs.map((row) => row.id).sort(), PAPERS.map((paper) => paper.run).sort(), "the owner's trash is not shared");
    for (const row of runs) {
      assert.equal("owner_user_id" in row, false);
      assert.equal(row.is_favorite, false, "the owner's stars are theirs");
    }
    // The reader's own list is still only theirs.
    const own = await w.call("/api/workspace/library", library.GET as never, { headers: w.reader });
    assert.deepEqual((own.body.runs as Array<{ id: string }>).map((row) => row.id), [READER_RUN]);

    const opened = await w.call(`/api/workspace/library/${PAPERS[0].run}`, run.POST as never, { headers: w.reader, body: { action: "open" } }, params({ runId: PAPERS[0].run }));
    assert.equal(opened.status, 200);
    assert.equal(opened.body.url, DRIVE_LINK);
    const trashed = await w.call(`/api/workspace/library/${TRASHED_RUN}`, run.POST as never, { headers: w.reader, body: { action: "open" } }, params({ runId: TRASHED_RUN }));
    assert.equal(trashed.status, 404, "a paper in the owner's trash is not shared");

    const read = await w.call(`/api/workspace/library/${PAPERS[1].run}/analysis`, analysis.GET as never, { headers: w.reader }, params({ runId: PAPERS[1].run }));
    assert.equal(read.status, 200);
    assert.equal((read.body.analysis as { title: string }).title, PAPERS[1].title);

    const paperId = w.paperIdFromRunId(PAPERS[2].run);
    const found = await w.call(`/api/workspace/library/resolve?paperId=${paperId}`, resolve.GET as never, { headers: w.reader });
    assert.equal(found.body.runId, PAPERS[2].run);
  });

  test(`${mode}: a reader changes nothing in it: every write is refused or finds nothing, and the rows are as they were`, async () => {
    const w = await world(ownerRls);
    await w.share(true);
    const before = await w.db.query(`SELECT id, display_name, is_favorite, trashed_at, folder_id FROM ingestion_runs ORDER BY id`);
    const projectBefore = await w.db.query(`SELECT name, description, shared_with_all FROM workspace_projects WHERE id = $1`, [PROJECT]);

    const run = await import("../src/app/api/workspace/library/[runId]/route");
    for (const body of [
      { action: "rename", value: "Mine now" },
      { action: "favorite", value: true },
      { action: "trash" },
      { action: "move", folderId: READER_FOLDER },
    ]) {
      const result = await w.call(`/api/workspace/library/${PAPERS[0].run}`, run.PATCH as never, { method: "PATCH", headers: w.reader, body }, params({ runId: PAPERS[0].run }));
      assert.ok(result.status >= 400, `${body.action} is refused (${result.status})`);
    }
    const bulk = await import("../src/app/api/workspace/library/bulk/route");
    const bulkTrash = await w.call("/api/workspace/library/bulk", bulk.POST as never, { headers: w.reader, body: { action: "trash", runIds: PAPERS.map((paper) => paper.run) } });
    assert.ok(bulkTrash.status >= 400 || bulkTrash.body.changed === 0, "bulk trash changes nothing");

    const projects = await import("../src/app/api/workspace/projects/route");
    const renamed = await w.call("/api/workspace/projects", projects.PATCH as never, { method: "PATCH", headers: w.reader, body: { projectId: PROJECT, name: "Taken" } });
    assert.equal(renamed.status, 404);
    const project = await import("../src/app/api/workspace/projects/[projectId]/route");
    const deleted = await w.call(`/api/workspace/projects/${PROJECT}`, project.DELETE as never, { method: "DELETE", headers: w.reader, body: { confirmName: "EIL" } }, params({ projectId: PROJECT }));
    assert.ok(deleted.status >= 400, `deleting is refused (${deleted.status})`);
    assert.equal((await w.share(false, w.reader)).status, 403, "a reader cannot unshare it");

    const folders = await import("../src/app/api/workspace/folders/route");
    const folder = await w.call("/api/workspace/folders", folders.POST as never, { headers: w.reader, body: { projectId: PROJECT, name: "Sneaky" } });
    assert.ok(folder.status >= 400, `a folder in it is refused (${folder.status})`);

    const reanalyze = await import("../src/app/api/workspace/library/reanalyze/route");
    const again = await w.call("/api/workspace/library/reanalyze", reanalyze.POST as never, { headers: w.reader, body: { projectId: PROJECT } });
    assert.ok(again.status >= 400 || again.body.queued === 0 || again.body.count === 0, `analysing it again is refused (${again.status})`);

    assert.deepEqual((await w.db.query(`SELECT id, display_name, is_favorite, trashed_at, folder_id FROM ingestion_runs ORDER BY id`)).rows, before.rows);
    assert.deepEqual((await w.db.query(`SELECT name, description, shared_with_all FROM workspace_projects WHERE id = $1`, [PROJECT])).rows, projectBefore.rows);
    assert.equal((await w.db.query(`SELECT 1 FROM research_folders WHERE name = 'Sneaky'`)).rows.length, 0);
  });

  test(`${mode}: Chat reads the shared papers as the owner's while the conversation stays the reader's; nothing is copied`, async () => {
    const w = await world(ownerRls);
    const { loadRepositoryContext } = await import("../src/lib/repository-chat");
    const { dataOwnerFor } = await import("../src/lib/shared-repositories");
    const scope = { projectId: PROJECT, prompt: "", knowledgeScope: { kind: "project" as const, projectId: PROJECT } };
    await assert.rejects(loadRepositoryContext({ ownerUserId: READER, ...scope }), /Project not found/, "not shared: not readable");
    assert.equal(await dataOwnerFor(READER, PROJECT), READER);

    await w.share(true);
    const before = await w.counts();
    assert.equal(await dataOwnerFor(READER, PROJECT), ADMIN);
    assert.equal(await dataOwnerFor(READER, READER_PROJECT), READER);
    assert.equal(await dataOwnerFor(ADMIN, PROJECT), ADMIN);
    const context = await loadRepositoryContext({ ownerUserId: READER, dataOwnerUserId: await dataOwnerFor(READER, PROJECT), ...scope });
    assert.deepEqual(context.papers.map((paper) => paper.title).sort(), PAPERS.map((paper) => paper.title).sort());

    // The reader's message, tagged with the shared folder, is kept, without a folder that is not theirs.
    const { getChatRepository } = await import("../src/lib/chat-repository");
    const chats = getChatRepository();
    const thread = await chats.createThread({ ownerUserId: READER, mode: "normal", title: "About EIL" });
    const message = await chats.appendMessage({ threadId: thread.id, ownerUserId: READER, folderId: FOLDER, role: "user", content: "What about peer feedback?", messageKind: "chat" });
    assert.ok(message?.id, "the message is saved");
    const stored = await w.db.query<{ owner_user_id: string; folder_id: string | null }>(`SELECT owner_user_id, folder_id FROM workspace_messages WHERE id = $1`, [message.id]);
    assert.deepEqual(stored.rows[0], { owner_user_id: READER, folder_id: null });
    // The reader's own folder is still kept on their messages.
    const mine = await chats.appendMessage({ threadId: thread.id, ownerUserId: READER, folderId: READER_FOLDER, role: "user", content: "And mine?", messageKind: "chat" });
    assert.equal((await w.db.query<{ folder_id: string }>(`SELECT folder_id FROM workspace_messages WHERE id = $1`, [mine.id])).rows[0].folder_id, READER_FOLDER);

    const after = await w.counts();
    assert.equal(after.runs, before.runs, "no paper was copied");
    assert.equal(after.papers, before.papers);
    assert.equal(after.folders, before.folders);
    assert.equal(after.projects, before.projects);
    const ownerThreads = await w.db.query(`SELECT 1 FROM workspace_threads WHERE owner_user_id = $1`, [ADMIN]);
    assert.equal(ownerThreads.rows.length, 0, "the reader's chat is not the owner's");
  });

  test(`${mode}: a reader makes their own Table on the shared papers; the owner does not see it`, async () => {
    const w = await world(ownerRls);
    const tables = await import("../src/app/api/workspace/tables/route");
    const refused = await w.call("/api/workspace/tables", tables.POST as never, { headers: w.reader, body: { projectId: PROJECT, name: "My grid" } });
    assert.equal(refused.status, 404, "not shared: no table");

    await w.share(true);
    const made = await w.call("/api/workspace/tables", tables.POST as never, { headers: w.reader, body: { projectId: PROJECT, name: "My grid" } });
    assert.equal(made.status, 201);
    const table = made.body.table as { id: string };
    const owner = await w.db.query<{ owner_user_id: string }>(`SELECT owner_user_id FROM paper_tables WHERE id = $1`, [table.id]);
    assert.equal(owner.rows[0].owner_user_id, READER);
    const { tablePapers } = await import("../src/lib/paper-table-server");
    const rows = await tablePapers(READER, PROJECT);
    assert.deepEqual(rows.rows.map((row) => row.title).sort(), PAPERS.map((paper) => paper.title).sort());
    const adminList = await w.call(`/api/workspace/tables?projectId=${PROJECT}`, tables.GET as never, { headers: w.admin });
    assert.deepEqual(adminList.body.tables, []);
    const readerList = await w.call(`/api/workspace/tables?projectId=${PROJECT}`, tables.GET as never, { headers: w.reader });
    assert.equal((readerList.body.tables as unknown[]).length, 1);
  });

  test(`${mode}: unsharing takes it away from readers at once on this server, and within the list's lifetime on others`, async () => {
    const w = await world(ownerRls);
    await w.share(true);
    const { dataOwnerFor, SHARED_LIST_TTL_MS, listSharedRepositories, forgetSharedRepositories } = await import("../src/lib/shared-repositories");
    assert.equal(await dataOwnerFor(READER, PROJECT), ADMIN);
    await w.share(false);
    assert.equal(await dataOwnerFor(READER, PROJECT), READER);
    const projects = await import("../src/app/api/workspace/projects/route");
    const listed = await w.call("/api/workspace/projects", projects.GET as never, { headers: w.reader });
    assert.deepEqual((listed.body.projects as Array<{ id: string }>).map((project) => project.id), [READER_PROJECT]);
    const library = await import("../src/app/api/workspace/library/route");
    const gone = await w.call(`/api/workspace/library?projectId=${PROJECT}`, library.GET as never, { headers: w.reader });
    assert.deepEqual(gone.body.runs, []);
    assert.ok(SHARED_LIST_TTL_MS <= 60_000, "another server instance notices within a minute");
    // The list is read once per lifetime: a second ask in it reuses the first read.
    forgetSharedRepositories();
    const now = Date.now();
    const first = listSharedRepositories(now);
    assert.equal(listSharedRepositories(now + SHARED_LIST_TTL_MS - 1), first);
    assert.notEqual(listSharedRepositories(now + SHARED_LIST_TTL_MS), first);
  });

  // Without forced owner policies the database adds no layer of its own.
  if (ownerRls) {
    test(`${mode}: row-level security: the policy shows which repositories are shared and nothing else of anyone's`, async () => {
      const w = await world(ownerRls);
      await w.share(true);
      const asReader = (sql: string) =>
        w.db.transaction(async (tx) => {
          await tx.exec("SET LOCAL ROLE papertrend_app");
          await tx.query("SELECT set_config('app.current_user_id', $1, true)", [READER]);
          return (await tx.query(sql)).rows;
        });
      assert.equal((await asReader(`SELECT id FROM workspace_projects WHERE id = '${PROJECT}'`)).length, 1, "the shared repository is visible");
      assert.equal((await asReader(`SELECT id FROM research_folders WHERE owner_user_id = '${ADMIN}'`)).length, 0, "its folders are not, outside the owner's transaction");
      assert.equal((await asReader(`SELECT id FROM ingestion_runs WHERE owner_user_id = '${ADMIN}'`)).length, 0, "nor its papers");
      // Seeing it is not changing it: the update policy is still the owner's alone.
      const updated = await w.db.transaction(async (tx) => {
        await tx.exec("SET LOCAL ROLE papertrend_app");
        await tx.query("SELECT set_config('app.current_user_id', $1, true)", [READER]);
        return (await tx.query(`UPDATE workspace_projects SET name = 'Taken' WHERE id = '${PROJECT}'`)).affectedRows;
      });
      assert.equal(updated, 0);
      await w.share(false);
      assert.equal((await asReader(`SELECT id FROM workspace_projects WHERE id = '${PROJECT}'`)).length, 0, "unshared, it is hidden again");
    });
  }
}

test("the Library, Home, the paper window and the upload dialog keep a shared repository read-only", () => {
  const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
  const library = read("src/components/admin/AdminImportClient.tsx");
  assert.match(library, /\{menuReadOnly \? null : \(<>/, "rename, copy, move and analyse again are hidden");
  assert.match(library, /if \(isReadOnlyRun\(item\.run\)\) return null;/, "no star");
  assert.match(library, /\{libraryReadOnly \? null : \(/, "no New button");
  assert.match(library, /disabled=\{showUploadModal \|\| libraryReadOnly/, "no dropping PDFs");
  const dialog = read("src/components/workspace/AnalyzeFlowModal.tsx");
  assert.match(dialog, /if \(targetProject\?\.can_edit === false && !queuedSummary\)/, "every way into Add papers meets the refusal");
  const viewer = read("src/components/workspace/PaperViewerProvider.tsx");
  assert.match(viewer, /onRename=\{readOnlyPaper \? undefined/);
  assert.match(viewer, /onCorrect=\{readOnlyPaper \? undefined/);
  const home = read("src/components/workspace/WorkspaceHomeClient.tsx");
  assert.match(home, /disabled=\{showAnalyzeModal \|\| currentProject\?\.can_edit === false\}/);
  const settings = read("src/components/workspace/WorkspaceSettingsClient.tsx");
  assert.match(settings, /\{isAdmin \? <SharingRow \/> : null\}/, "only an admin is offered sharing");
});
