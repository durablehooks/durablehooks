ALTER TABLE `usage_hours` ADD `sent_at` integer;--> statement-breakpoint
CREATE INDEX `usage_hours_waiting` ON `usage_hours` (`sent_at`) WHERE version > settled_version AND version <= sent_version;--> statement-breakpoint
-- An hour already sent was sent no later than the last report, which is
-- all the object kept before each hour kept its own time. Taking that as
-- its time sends it again no later than it would have been.
UPDATE `usage_hours` SET `sent_at` = coalesce((SELECT `last_sent_at` FROM `usage_flush` WHERE `id` = 1), 0)
	WHERE `sent_version` > 0;
