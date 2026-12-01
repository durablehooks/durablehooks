CREATE TABLE `notice_cooldowns` (
	`key` text PRIMARY KEY,
	`check_name` text NOT NULL,
	`first_at` integer NOT NULL,
	`last_at` integer NOT NULL
);
