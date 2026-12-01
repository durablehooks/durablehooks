CREATE TABLE `client_counts` (
	`key` text PRIMARY KEY,
	`window_started_at` integer NOT NULL,
	`count` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `invitation_mails` (
	`address` text PRIMARY KEY,
	`sent_at` integer NOT NULL,
	`hour_started_at` integer NOT NULL,
	`hour_count` integer NOT NULL
);
