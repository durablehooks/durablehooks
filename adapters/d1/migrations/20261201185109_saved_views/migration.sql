CREATE TABLE `saved_views` (
	`id` text PRIMARY KEY,
	`environment_id` text NOT NULL,
	`owner` text NOT NULL,
	`name` text NOT NULL,
	`screen` text NOT NULL,
	`search` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `saved_views_owner` ON `saved_views` (`environment_id`,`owner`,`id`);