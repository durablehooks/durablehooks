CREATE TABLE `code_mails` (
	`address` text PRIMARY KEY,
	`sent_at` integer NOT NULL,
	`hour_started_at` integer NOT NULL,
	`hour_count` integer NOT NULL
);
