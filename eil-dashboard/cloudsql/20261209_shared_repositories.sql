-- Shared repositories (2026-12-09): a repository an admin shares with every
-- account. Everyone signed in can open it, read its papers and ask Chat about
-- it; only its owner edits it. Nothing is copied: readers are served the
-- owner's rows and the owner's stored PDFs.
--
-- shared_with_all: set by the owner, an admin, in the app (Settings,
-- Repository). The papertrend_shared_read policy lets any transaction see
-- which repositories are shared (the list is the only cross-account read the
-- app makes; a reader's papers are then read in a transaction as the owner).
--
-- Additive: one column with a false default, one partial index, one read-only
-- policy. No row changes.

BEGIN;

ALTER TABLE public.workspace_projects
  ADD COLUMN IF NOT EXISTS shared_with_all BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_workspace_projects_shared
  ON public.workspace_projects(id) WHERE shared_with_all;

DROP POLICY IF EXISTS papertrend_shared_read ON public.workspace_projects;
CREATE POLICY papertrend_shared_read ON public.workspace_projects
  FOR SELECT USING (shared_with_all);

INSERT INTO public.schema_migrations (name) VALUES ('20261209_shared_repositories.sql')
ON CONFLICT (name) DO NOTHING;

COMMIT;
