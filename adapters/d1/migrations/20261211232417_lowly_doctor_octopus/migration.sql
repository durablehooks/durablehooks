CREATE TABLE `billing_receipts` (
	`id` text PRIMARY KEY,
	`workspace_id` text NOT NULL,
	`received` integer NOT NULL,
	`done` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE `workspace_plans` ADD `revision` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `workspace_plans` ADD `details` text;--> statement-breakpoint
ALTER TABLE `workspace_plans` ADD `pending` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `workspace_plans` ADD `checked` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `workspace_plans` ADD `lease` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `billing_receipts_pending` ON `billing_receipts` (`done`,`received`);