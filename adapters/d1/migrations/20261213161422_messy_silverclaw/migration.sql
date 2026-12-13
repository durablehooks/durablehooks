CREATE TABLE `closed_workspaces` (
	`workspace_id` text PRIMARY KEY,
	`request_id` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `pending_purges` (
	`environment_id` text PRIMARY KEY,
	`workspace_id` text NOT NULL
);
--> statement-breakpoint
CREATE TRIGGER closed_environment BEFORE INSERT ON environments
WHEN EXISTS (SELECT 1 FROM closed_workspaces WHERE workspace_id=NEW.workspace_id)
BEGIN SELECT RAISE(ABORT,'workspace closed'); END;
--> statement-breakpoint
CREATE TRIGGER closed_billing BEFORE INSERT ON workspace_plans
WHEN EXISTS (SELECT 1 FROM closed_workspaces WHERE workspace_id=NEW.workspace_id)
BEGIN SELECT RAISE(IGNORE); END;
