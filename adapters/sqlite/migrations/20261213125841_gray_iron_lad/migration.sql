ALTER TABLE `requests` ADD `publish_key` text;--> statement-breakpoint
CREATE UNIQUE INDEX `requests_publish_key` ON `requests` (`publish_key`) WHERE publish_key IS NOT NULL;