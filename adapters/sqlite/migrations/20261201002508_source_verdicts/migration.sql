ALTER TABLE `request_stats` ADD `verified` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `request_stats` ADD `failed` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `request_stats` ADD `held` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `usage_hours` ADD `requests_rejected` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `requests_failed_verification_source` ON `requests` (`source`,`id`) WHERE verification = 'failed';