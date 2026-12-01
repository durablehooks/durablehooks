ALTER TABLE `requests` ADD `verification` text;--> statement-breakpoint
ALTER TABLE `requests` ADD `verification_mode` text;--> statement-breakpoint
ALTER TABLE `requests` ADD `verification_reason` text;--> statement-breakpoint
ALTER TABLE `requests` ADD `verification_detail` text;--> statement-breakpoint
ALTER TABLE `requests` ADD `test` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `requests_failed_verification` ON `requests` (`id`) WHERE verification = 'failed';