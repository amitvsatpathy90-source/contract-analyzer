CREATE TABLE "audit_log" (
	"id" uuid PRIMARY KEY NOT NULL,
	"firm_id" uuid DEFAULT nullif(current_setting('app.firm_id', true), '')::uuid NOT NULL,
	"user_id" text NOT NULL,
	"action" text NOT NULL,
	"target_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "matter_members" (
	"matter_id" uuid NOT NULL,
	"firm_id" uuid DEFAULT nullif(current_setting('app.firm_id', true), '')::uuid NOT NULL,
	"user_id" text NOT NULL,
	CONSTRAINT "matter_members_matter_id_user_id_pk" PRIMARY KEY("matter_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "matters" (
	"id" uuid PRIMARY KEY NOT NULL,
	"firm_id" uuid DEFAULT nullif(current_setting('app.firm_id', true), '')::uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "firm_id" uuid DEFAULT nullif(current_setting('app.firm_id', true), '')::uuid;
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "matter_id" uuid;
--> statement-breakpoint
ALTER TABLE "pending_object_deletions" ADD COLUMN "firm_id" uuid DEFAULT nullif(current_setting('app.firm_id', true), '')::uuid;
--> statement-breakpoint
CREATE UNIQUE INDEX "matters_firm_id_uq" ON "matters" USING btree ("firm_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "firm_memberships_firm_user_uq" ON "firm_memberships" USING btree ("firm_id","user_id");
--> statement-breakpoint
-- Existing rows move to one "Unassigned" matter; only firm admins can see it.
DO $$
DECLARE firm uuid; matter uuid := gen_random_uuid();
BEGIN
  IF EXISTS (SELECT 1 FROM documents) OR EXISTS (SELECT 1 FROM pending_object_deletions) THEN
    IF (SELECT count(*) FROM firms) <> 1 THEN
      RAISE EXCEPTION 'Existing data needs exactly one firm before migrating (run firm:bootstrap).';
    END IF;
    SELECT id INTO firm FROM firms;
    INSERT INTO matters (id, firm_id, name) VALUES (matter, firm, 'Unassigned');
    UPDATE documents SET firm_id = firm, matter_id = matter;
    UPDATE pending_object_deletions SET firm_id = firm;
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "documents" ALTER COLUMN "firm_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "documents" ALTER COLUMN "matter_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "pending_object_deletions" ALTER COLUMN "firm_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "matter_members" ADD CONSTRAINT "matter_members_matter_fk" FOREIGN KEY ("firm_id","matter_id") REFERENCES "public"."matters"("firm_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "matter_members" ADD CONSTRAINT "matter_members_member_fk" FOREIGN KEY ("firm_id","user_id") REFERENCES "public"."firm_memberships"("firm_id","user_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "matters" ADD CONSTRAINT "matters_firm_id_firms_id_fk" FOREIGN KEY ("firm_id") REFERENCES "public"."firms"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "audit_log_firm_created_idx" ON "audit_log" USING btree ("firm_id","created_at");
--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_matter_fk" FOREIGN KEY ("firm_id","matter_id") REFERENCES "public"."matters"("firm_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "documents_matter_idx" ON "documents" USING btree ("matter_id");
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ca_app') THEN CREATE ROLE ca_app NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ca_system') THEN CREATE ROLE ca_system NOLOGIN; END IF;
END $$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO ca_app, ca_system;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON auth_users, auth_sessions, auth_accounts, auth_verifications, auth_two_factors, auth_rate_limits TO ca_app;
--> statement-breakpoint
GRANT SELECT ON firms TO ca_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON firm_memberships TO ca_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON firm_invites TO ca_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON matters, audit_log TO ca_app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON matter_members, pending_object_deletions TO ca_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON documents, document_chunks, messages TO ca_app;
--> statement-breakpoint
GRANT SELECT (id, status, updated_at), UPDATE (status, failure_reason, updated_at) ON documents TO ca_system;
--> statement-breakpoint
GRANT SELECT, UPDATE, DELETE ON pending_object_deletions TO ca_system;
--> statement-breakpoint
ALTER TABLE matters ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE matters FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE matter_members ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE matter_members FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE documents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE documents FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE document_chunks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE document_chunks FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE messages FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE pending_object_deletions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE pending_object_deletions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY app_read ON matters FOR SELECT TO ca_app USING (firm_id = nullif(current_setting('app.firm_id', true), '')::uuid AND (nullif(current_setting('app.role', true), '') = 'firm_admin' OR EXISTS (
  SELECT 1 FROM matter_members m WHERE m.matter_id = matters.id AND m.user_id = nullif(current_setting('app.user_id', true), ''))));
--> statement-breakpoint
CREATE POLICY app_insert ON matters FOR INSERT TO ca_app WITH CHECK (firm_id = nullif(current_setting('app.firm_id', true), '')::uuid AND nullif(current_setting('app.role', true), '') = 'firm_admin');
--> statement-breakpoint
CREATE POLICY app_read ON matter_members FOR SELECT TO ca_app USING (firm_id = nullif(current_setting('app.firm_id', true), '')::uuid AND (nullif(current_setting('app.role', true), '') = 'firm_admin' OR user_id = nullif(current_setting('app.user_id', true), '')));
--> statement-breakpoint
CREATE POLICY app_insert ON matter_members FOR INSERT TO ca_app WITH CHECK (firm_id = nullif(current_setting('app.firm_id', true), '')::uuid AND nullif(current_setting('app.role', true), '') = 'firm_admin');
--> statement-breakpoint
CREATE POLICY app_delete ON matter_members FOR DELETE TO ca_app USING (firm_id = nullif(current_setting('app.firm_id', true), '')::uuid AND nullif(current_setting('app.role', true), '') = 'firm_admin');
--> statement-breakpoint
CREATE POLICY app_read ON documents FOR SELECT TO ca_app USING (firm_id = nullif(current_setting('app.firm_id', true), '')::uuid AND matter_id IN (SELECT id FROM matters));
--> statement-breakpoint
CREATE POLICY app_insert ON documents FOR INSERT TO ca_app WITH CHECK (firm_id = nullif(current_setting('app.firm_id', true), '')::uuid AND nullif(current_setting('app.role', true), '') IN ('firm_admin','lawyer','staff') AND matter_id IN (SELECT id FROM matters));
--> statement-breakpoint
CREATE POLICY app_update ON documents FOR UPDATE TO ca_app USING (firm_id = nullif(current_setting('app.firm_id', true), '')::uuid AND nullif(current_setting('app.role', true), '') IN ('firm_admin','lawyer','staff') AND matter_id IN (SELECT id FROM matters));
--> statement-breakpoint
CREATE POLICY app_delete ON documents FOR DELETE TO ca_app USING (firm_id = nullif(current_setting('app.firm_id', true), '')::uuid AND nullif(current_setting('app.role', true), '') IN ('firm_admin','lawyer','staff') AND matter_id IN (SELECT id FROM matters));
--> statement-breakpoint
CREATE POLICY app_read ON document_chunks FOR SELECT TO ca_app USING (EXISTS (SELECT 1 FROM documents d WHERE d.id = document_id));
--> statement-breakpoint
CREATE POLICY app_insert ON document_chunks FOR INSERT TO ca_app WITH CHECK (nullif(current_setting('app.role', true), '') IN ('firm_admin','lawyer','staff') AND EXISTS (SELECT 1 FROM documents d WHERE d.id = document_id));
--> statement-breakpoint
CREATE POLICY app_delete ON document_chunks FOR DELETE TO ca_app USING (nullif(current_setting('app.role', true), '') IN ('firm_admin','lawyer','staff') AND EXISTS (SELECT 1 FROM documents d WHERE d.id = document_id));
--> statement-breakpoint
-- Every referenced document must be visible and belong to one matter.
CREATE POLICY app_all ON messages TO ca_app USING (nullif(current_setting('app.role', true), '') IN ('firm_admin','lawyer','staff') AND cardinality(document_ids) > 0 AND (
  SELECT count(*) = cardinality(document_ids) AND count(DISTINCT d.matter_id) = 1 FROM documents d WHERE d.id = ANY (document_ids)));
--> statement-breakpoint
CREATE POLICY app_read ON pending_object_deletions FOR SELECT TO ca_app USING (firm_id = nullif(current_setting('app.firm_id', true), '')::uuid);
--> statement-breakpoint
CREATE POLICY app_insert ON pending_object_deletions FOR INSERT TO ca_app WITH CHECK (firm_id = nullif(current_setting('app.firm_id', true), '')::uuid AND nullif(current_setting('app.role', true), '') IN ('firm_admin','lawyer','staff'));
--> statement-breakpoint
CREATE POLICY app_read ON audit_log FOR SELECT TO ca_app USING (firm_id = nullif(current_setting('app.firm_id', true), '')::uuid AND nullif(current_setting('app.role', true), '') = 'firm_admin');
--> statement-breakpoint
CREATE POLICY app_insert ON audit_log FOR INSERT TO ca_app WITH CHECK (firm_id = nullif(current_setting('app.firm_id', true), '')::uuid AND user_id = nullif(current_setting('app.user_id', true), ''));
--> statement-breakpoint
CREATE POLICY system_read ON documents FOR SELECT TO ca_system USING (status IN ('PROCESSING','FAILED'));
--> statement-breakpoint
CREATE POLICY system_update ON documents FOR UPDATE TO ca_system USING (status = 'PROCESSING') WITH CHECK (status = 'FAILED');
--> statement-breakpoint
CREATE POLICY system_all ON pending_object_deletions TO ca_system USING (true);
