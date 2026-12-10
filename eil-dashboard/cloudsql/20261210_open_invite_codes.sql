-- Open invite codes (2026-12-10): a code for a closed group may be used by any
-- number of its members. The app's own form still makes codes of 1 to 50
-- uses (invite-codes.ts); this only lets the database hold a larger one, made
-- by the team in Cloud SQL Studio. A use is still counted and a code can still
-- be revoked or expire.
--
-- No row changes.

BEGIN;

ALTER TABLE public.invite_codes DROP CONSTRAINT IF EXISTS invite_codes_max_uses_check;
ALTER TABLE public.invite_codes
  ADD CONSTRAINT invite_codes_max_uses_check CHECK (max_uses BETWEEN 1 AND 1000000);

INSERT INTO public.schema_migrations (name) VALUES ('20261210_open_invite_codes.sql')
ON CONFLICT (name) DO NOTHING;

COMMIT;
