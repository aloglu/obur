-- An admin marks the entries they copied off the server (Server → Backups → Copy list; 2026-12-13 review). Only
-- copied_at may change, and only by an active admin; app_delete_account still alone adds entries.
GRANT UPDATE (copied_at) ON account_deletions TO obur_app;
--> statement-breakpoint
CREATE POLICY account_deletions_update_admin ON account_deletions FOR UPDATE TO obur_app
	USING (app_current_user_is_admin()) WITH CHECK (app_current_user_is_admin());
