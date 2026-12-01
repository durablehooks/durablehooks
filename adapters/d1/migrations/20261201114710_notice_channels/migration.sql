CREATE TABLE `notice_channels` (
	`key` text PRIMARY KEY,
	`growth_id` text NOT NULL,
	`growth_name` text NOT NULL,
	`alerts_id` text,
	`alerts_name` text,
	`chosen_at` integer NOT NULL,
	`chosen_by` text NOT NULL
);
