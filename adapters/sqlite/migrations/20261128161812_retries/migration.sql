ALTER TABLE `attempts` ADD `url` text;--> statement-breakpoint
ALTER TABLE `deliveries` ADD `ready_at` integer;--> statement-breakpoint
ALTER TABLE `deliveries` ADD `retries` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `delivery_stats` ADD `retried` integer DEFAULT 0 NOT NULL;