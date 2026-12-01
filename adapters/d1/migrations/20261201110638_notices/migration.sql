CREATE TABLE `notice_cooldowns` (
	`key` text PRIMARY KEY,
	`check_name` text NOT NULL,
	`first_at` integer NOT NULL,
	`last_at` integer NOT NULL,
	`pending` integer DEFAULT 0 NOT NULL,
	`seen_at` integer,
	`detail` text
);
--> statement-breakpoint
CREATE TABLE `notice_threads` (
	`key` text PRIMARY KEY,
	`channel` text NOT NULL,
	`ts` text NOT NULL,
	`message` text NOT NULL,
	`notes` text DEFAULT '[]' NOT NULL,
	`opened_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `notice_threads_message` ON `notice_threads` (`channel`,`ts`);--> statement-breakpoint
CREATE INDEX `notice_threads_opened_at` ON `notice_threads` (`opened_at`);