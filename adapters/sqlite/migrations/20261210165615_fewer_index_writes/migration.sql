DROP INDEX IF EXISTS `deliveries_status_id`;--> statement-breakpoint
DROP INDEX IF EXISTS `deliveries_status_request_id`;--> statement-breakpoint
DROP INDEX IF EXISTS `usage_hours_unsent`;--> statement-breakpoint
DROP INDEX IF EXISTS `usage_hours_waiting`;--> statement-breakpoint
CREATE INDEX `deliveries_failed_id` ON `deliveries` (`id`) WHERE status = 'failed';--> statement-breakpoint
CREATE INDEX `deliveries_failed_request_id` ON `deliveries` (`request_id`) WHERE status = 'failed';