ALTER TABLE `deliveries` ADD `due_at` integer;--> statement-breakpoint
ALTER TABLE `deliveries` ADD `claimed_until` integer;--> statement-breakpoint
-- Deliveries left pending before the sweep existed are due at once.
UPDATE `deliveries` SET `due_at` = `created_at` WHERE `status` = 'pending';--> statement-breakpoint
CREATE INDEX `deliveries_pending_due_at` ON `deliveries` (`due_at`) WHERE status = 'pending';