ALTER TABLE `usage_hours` ADD `verified_receipts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `usage_hours` ADD `verified_dispatches` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `usage_hours` ADD `verified_recoveries` integer DEFAULT 0 NOT NULL;