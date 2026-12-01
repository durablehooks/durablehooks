ALTER TABLE `notice_cooldowns` ADD `pending` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `notice_cooldowns` ADD `seen_at` integer;--> statement-breakpoint
ALTER TABLE `notice_cooldowns` ADD `detail` text;